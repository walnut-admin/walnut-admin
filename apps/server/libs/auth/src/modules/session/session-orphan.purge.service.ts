import type { IWalnutAdminAuthCleanupConfig } from '@walnut-server/const/app/cleanup'
import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { InjectDataSource } from '@nestjs/typeorm'
import {
  AppTechCacheCleanupTaskRunnerService,
  AppTechCacheService,
  AppTechRedisService,
  stripWalnutAdminCacheKey,
} from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import {
  resolveAuthCleanupConfigWithPolicy,
  WalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { WalnutAdminConstAppCronTaskNames } from '@walnut-server/const/app/task'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { DataSource } from 'typeorm'

/** 单批 RT 存在性查询的 sid 数（避免 ANY 参数过多） */
const SESSION_EXISTS_BATCH_SIZE = 500
/** 单批 Redis UNLINK 的键数 */
const SESSION_DELETE_BATCH_SIZE = 500

interface IOrphanSessionCandidate {
  /** 完整 Redis 键（含缓存前缀） */
  cacheKey: string
  /** 逻辑键中的 sid（32 位小写 hex） */
  sessionId: string
  /** RT 表的 session_id 是 uuid；32 位 hex 需要补连字符才能按 uuid 比较 */
  sessionUuid: string
}

interface ISessionCacheValue {
  createdAt?: number
}

/**
 * Redis 孤儿会话清扫（R3-B2）：键 `AUTH:SESSIONS:<user>:<device>:<sid>` 无对应 RT 行、
 * 且 createdAt 早于 1 小时才删；createdAt 缺失 / 键形不符保守跳过。
 * 先读完年龄 + RT 存在性再统一删除（查询失败不会误删）；dry-run 只计数。
 */
@Injectable()
export class AuthOrphanSessionPurgeService {
  private readonly logger = new Logger(AuthOrphanSessionPurgeService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    private readonly redis: AppTechRedisService,
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
    private readonly cleanupRunner: AppTechCacheCleanupTaskRunnerService,
    @Optional()
    @Inject(WALNUT_ADMIN_POLICY_RUNTIME)
    private readonly policyRuntime?: IPolicyRuntimeResolver,
  ) {}

  /**
   * @returns 删除（dry-run 时为「将删除」）的孤儿会话键数；`null` = 未拿到锁 / 失败。
   */
  @Cron('0 10 4 * * *', {
    name: WalnutAdminConstAppCronTaskNames.AUTH_PURGE_ORPHAN_SESSIONS,
    waitForCompletion: true,
  })
  async purgeOrphanAuthSessions(): Promise<number | null> {
    const { config } = await resolveAuthCleanupConfigWithPolicy(this.policyRuntime)

    const result = await this.cleanupRunner.run({
      job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS,
      lockTtlSeconds: 600,
      dryRun: config.dryRun,
      task: async () => this.doPurgeOrphanSessions(config),
    })

    if (result === null || result.failed) {
      return null
    }

    return result.lastDeleted
  }

  /** 纯任务体：先读全量候选与存在性，再删除（dry-run 只返回将删数量） */
  private async doPurgeOrphanSessions(config: IWalnutAdminAuthCleanupConfig): Promise<number> {
    const keys = await this.cacheService.keysByPattern(
      `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:*`,
    )

    const cutoff = Date.now() - config.orphanMinAgeMs
    const candidates: IOrphanSessionCandidate[] = []
    let skippedUnknownAge = 0
    let skippedMalformedKey = 0

    for (const cacheKey of keys) {
      const logicalKey = stripWalnutAdminCacheKey(cacheKey)
      const parsed = parseSessionCacheKey(logicalKey)

      if (parsed === null) {
        skippedMalformedKey += 1
        continue
      }

      const session = await this.cacheService.get<ISessionCacheValue>(cacheKey)
      const createdAt = session?.createdAt

      // 年龄不可证明（旧格式 / 值损坏）→ 不删，避免误删刚建立但还没写入 createdAt 的会话
      if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) {
        skippedUnknownAge += 1
        continue
      }

      if (createdAt >= cutoff) {
        continue
      }

      candidates.push({ cacheKey, ...parsed })
    }

    const orphanCandidates = await this.filterWithoutRefreshToken(candidates)

    // 日志里只放计数，不放 userId / sessionId（与标签基数约束同口径）
    this.logger.log(
      `[CleanupTaskLog] orphan session sweep scanned=${keys.length} candidates=${orphanCandidates.length} ` +
        `skippedUnknownAge=${skippedUnknownAge} skippedMalformedKey=${skippedMalformedKey} ` +
        `dryRun=${config.dryRun}`,
    )

    if (config.dryRun || orphanCandidates.length === 0) {
      return orphanCandidates.length
    }

    let deleted = 0
    for (let index = 0; index < orphanCandidates.length; index += SESSION_DELETE_BATCH_SIZE) {
      const batch = orphanCandidates
        .slice(index, index + SESSION_DELETE_BATCH_SIZE)
        .map((candidate) => candidate.cacheKey)

      deleted += await this.redis.getClient().unlink(batch)
    }

    this.logger.log(`[CleanupTaskLog] orphan sessions deleted: ${deleted}`)
    return deleted
  }

  /**
   * 按 `session_id` 批量查 RT 行；返回「没有任何 RT 行」的候选。
   * 一行 RT 存在（无论 revoked 与否）就不算孤儿：撤销行的会话键由撤销链路负责删除，
   * 这里只处理「连行都没有」的残留键。
   */
  private async filterWithoutRefreshToken(
    candidates: IOrphanSessionCandidate[],
  ): Promise<IOrphanSessionCandidate[]> {
    if (candidates.length === 0) {
      return []
    }

    const existing = new Set<string>()

    for (let index = 0; index < candidates.length; index += SESSION_EXISTS_BATCH_SIZE) {
      const batch = candidates.slice(index, index + SESSION_EXISTS_BATCH_SIZE)
      const rows: Array<{ session_id: string }> = await this.dataSource.query(
        'SELECT session_id::text AS session_id FROM auth_refresh_token WHERE session_id = ANY($1::uuid[])',
        [batch.map((candidate) => candidate.sessionUuid)],
      )

      for (const row of rows) {
        existing.add(normalizeSessionId(row.session_id))
      }
    }

    return candidates.filter((candidate) => !existing.has(candidate.sessionId))
  }
}

/**
 * 解析逻辑键 `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`。
 * 形态不符（旧键 / 手工键）返回 null；sid 必须是 32 位小写 hex（会话键的规范形态）。
 */
function parseSessionCacheKey(
  logicalKey: string,
): { sessionId: string; sessionUuid: string } | null {
  const parts = logicalKey.split(':')

  if (
    parts.length !== 5 ||
    parts[0] !== 'AUTH' ||
    parts[1] !== 'SESSIONS' ||
    parts[2] === '' ||
    parts[3] === '' ||
    parts[4] === ''
  ) {
    return null
  }

  const sessionId = normalizeSessionId(parts[4] ?? '')
  const sessionUuid = sessionIdToUuid(sessionId)

  if (sessionUuid === null) {
    return null
  }

  return { sessionId, sessionUuid }
}

/** 会话键 / RT 行的 sid 统一为无连字符小写（`AuthSessionService.getCacheKey` 同口径） */
function normalizeSessionId(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

/** 32 位 hex → uuid 字符串；其它形态返回 null（不把它当 sid 去查/删） */
function sessionIdToUuid(sessionId: string): string | null {
  if (!/^[0-9a-f]{32}$/.test(sessionId)) {
    return null
  }

  return `${sessionId.slice(0, 8)}-${sessionId.slice(8, 12)}-${sessionId.slice(12, 16)}-${sessionId.slice(16, 20)}-${sessionId.slice(20, 32)}`
}
