import type { IWalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'
import type {
  ISessionMaintenanceApplyResult,
  ISessionMaintenanceFailedSessionKey,
  ISessionMaintenanceFilter,
  ISessionMaintenanceRawRow,
  ISessionMaintenanceReport,
  ISessionMaintenanceRow,
  ISessionMaintenanceStats,
  SessionMaintenanceAnomalyReason,
} from './session-maintenance.dto'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { isWalnutAdminClientType, isWalnutAdminRealm } from '@walnut/contract'
import {
  WalnutAdminAuthAuditEvent as AuthAuditEvent,
  AuthAuditService,
} from '../audit/auth-audit.service'
import { AuthSessionService } from '../session/session.service'
import { SessionMaintenanceBasicRepository } from './session-maintenance.basic.repository'

/** 审计事件里的机器原因（与 `sys_log_operate` 的 operation 不同层，只进 [AuthAudit]） */
const CLEANUP_REASON = 'legacy-cross-realm-cleanup'

/** 单条会话键删除的有限重试预算（Redis 抖动不应立即放弃；重试仍失败后交给下次幂等重跑） */
export const SESSION_KEY_DELETE_MAX_ATTEMPTS = 3
export const SESSION_KEY_DELETE_RETRY_DELAY_MS = 10

/**
 * 存量跨端 / 跨域会话维护：
 * - preview：只读预览（CLI 默认 dry-run），不写；
 * - apply：单事务撤销 RT 行，随后删 Redis 会话键（失败只 warn），撤销不可逆；
 * - getStats：活跃会话基线（现役行总数 + 按端 / 域分组）。
 */
@Injectable()
export class SessionMaintenanceService {
  private readonly logger = new Logger(SessionMaintenanceService.name)

  constructor(
    private readonly repository: SessionMaintenanceBasicRepository,
    // 显式 @Inject：构造参数是 Pick<...> 类型，SWC 元数据拿不到可注入 token
    @Inject(AuthSessionService)
    private readonly authSessionService: Pick<AuthSessionService, 'revokeSession'>,
    @Inject(AuthAuditService)
    private readonly authAuditService: Pick<AuthAuditService, 'emit'>,
  ) {}

  /** 清理目标（host / port / database / role，不含密码） */
  async getTargetInfo() {
    return this.repository.getTargetInfo()
  }

  /** 只读预览：分类 + 汇总，不写任何数据 */
  async preview(filter: ISessionMaintenanceFilter): Promise<ISessionMaintenanceReport> {
    return buildReport(await this.repository.listLegacy(filter))
  }

  /**
   * 撤销目标行 + 删会话键 + 审计；重复调用幂等（第二次撤不到现役行）。
   * Redis 删除失败时先做有限重试；仍失败的行进入报告，下次 apply 会按
   * `revoke_reason=forceQuitOnline` 重试历史撤销行的会话键（幂等重跑，不重复审计）。
   */
  async apply(filter: ISessionMaintenanceFilter): Promise<ISessionMaintenanceApplyResult> {
    const revokedRows = await this.repository.revokeLegacy(filter)
    const report = buildReport(revokedRows)
    const revokedIds = new Set(revokedRows.map((row) => row.id))
    const retryRows = await this.listRetryRows(filter, revokedIds)

    let sessionKeysRevoked = 0
    let sessionKeysRetried = 0
    let sessionKeyDeleteFailures = 0
    const failedSessionKeys: ISessionMaintenanceFailedSessionKey[] = []

    const cleanupRows = [
      ...revokedRows.map((row) => ({ row, retried: false })),
      ...retryRows.map((row) => ({ row, retried: true })),
    ]

    for (const { row, retried } of cleanupRows) {
      if (row.sessionId === null || row.sessionId === '') {
        continue
      }

      const outcome = await this.revokeSessionKeyWithRetry(row)
      if (outcome.ok) {
        if (retried) {
          sessionKeysRetried += 1
        } else {
          sessionKeysRevoked += 1
        }
        continue
      }

      sessionKeyDeleteFailures += 1
      failedSessionKeys.push({
        userId: row.userId,
        deviceId: row.deviceId,
        sessionId: row.sessionId,
      })
      this.logger.warn(
        `Failed to revoke auth session key during legacy cleanup after ` +
          `${SESSION_KEY_DELETE_MAX_ATTEMPTS} attempts: user=${row.userId}, ` +
          `device=${row.deviceId}, error=${errorMessageOf(outcome.error)}`,
      )
    }

    this.emitAuditEvents(report.rows)

    this.logger.log(
      `[SessionMaintenance] apply revoked=${report.total} ` +
        `sessionKeysRevoked=${sessionKeysRevoked} sessionKeysRetried=${sessionKeysRetried} ` +
        `failures=${sessionKeyDeleteFailures}`,
    )
    // 固定前缀的结构化指标行（与 [AuthMetrics] active_sessions 同口径，采集器可按前缀检索）
    this.logger.log(
      `[AuthMetrics] legacy_session_key_cleanup ${JSON.stringify({
        revoked: report.total,
        sessionKeysRevoked,
        sessionKeysRetried,
        failures: sessionKeyDeleteFailures,
      })}`,
    )

    return {
      ...report,
      revoked: revokedRows.length,
      sessionKeysRevoked,
      sessionKeysRetried,
      sessionKeyDeleteFailures,
      failedSessionKeys,
    }
  }

  /** 已撤销（forceQuitOnline）行的幂等重跑读腿；读失败只 warn，不撤销已完成的 PG 清理结果 */
  private async listRetryRows(
    filter: ISessionMaintenanceFilter,
    revokedIds: ReadonlySet<string>,
  ): Promise<ISessionMaintenanceRawRow[]> {
    try {
      const rows = await this.repository.listRevokedForSessionKeyRetry(filter)
      return rows.filter(
        (row) => !revokedIds.has(row.id) && row.sessionId !== null && row.sessionId !== '',
      )
    } catch (error) {
      this.logger.warn(
        `Failed to load previously revoked legacy rows for session-key retry: ${errorMessageOf(error)}`,
      )
      return []
    }
  }

  /** 单行会话键删除：有界重试（指数退避基线 10ms），返回最后一次错误供日志记录 */
  private async revokeSessionKeyWithRetry(
    row: ISessionMaintenanceRawRow,
  ): Promise<{ ok: true } | { ok: false; error: unknown }> {
    const sessionId = row.sessionId
    if (sessionId === null || sessionId === '') {
      return { ok: true }
    }

    let lastError: unknown
    for (let attempt = 1; attempt <= SESSION_KEY_DELETE_MAX_ATTEMPTS; attempt += 1) {
      try {
        await this.authSessionService.revokeSession(row.userId, row.deviceId, sessionId)
        return { ok: true }
      } catch (error) {
        lastError = error
        if (attempt < SESSION_KEY_DELETE_MAX_ATTEMPTS) {
          await sleep(SESSION_KEY_DELETE_RETRY_DELAY_MS * attempt)
        }
      }
    }

    return { ok: false, error: lastError }
  }

  /** 活跃会话基线（现役行 SQL 计数）；日志行前缀固定，便于采集器按指标检索 */
  async getStats(): Promise<ISessionMaintenanceStats> {
    const stats = await this.repository.getActiveStats()

    this.logger.log(
      `[AuthMetrics] active_sessions ${JSON.stringify({
        total: stats.total,
        byClientType: stats.byClientType,
        byRealm: stats.byRealm,
      })}`,
    )

    return stats
  }

  /** 每个受影响用户一条 `security_policy` 事件（actor=运维 CLI，target=userId） */
  private emitAuditEvents(rows: ISessionMaintenanceRow[]): void {
    const byUser = new Map<string, ISessionMaintenanceRow[]>()

    for (const row of rows) {
      const group = byUser.get(row.userId) ?? []
      group.push(row)
      byUser.set(row.userId, group)
    }

    for (const [userId, userRows] of byUser) {
      const first = userRows[0]
      if (first === undefined) continue

      const reasons = [...new Set(userRows.flatMap((row) => row.reasons))]
      const clientTypes = [...new Set(userRows.map((row) => row.clientType))]
      const clientType = clientTypes.length === 1 ? clientTypes[0] : undefined

      this.authAuditService.emit({
        type: AuthAuditEvent.SECURITY_POLICY,
        outcome: 'success',
        userId,
        realm: isWalnutAdminRealm(first.realm) ? first.realm : null,
        clientType:
          clientType !== undefined && isWalnutAdminClientType(clientType) ? clientType : null,
        deviceId: first.deviceId,
        reason: CLEANUP_REASON,
        meta: {
          operation: 'legacy-session-cleanup',
          revoked: userRows.length,
          reasons,
          clientTypes,
        },
      } satisfies IWalnutAdminAuthAuditEvent)
    }
  }
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 行级分类（K7a）：realm 权威是账号 `user.realm`，不再从 client_type 推导。
 * 只保留两个判据：未知端类型、行 realm 与用户 realm 不一致。
 */
function classifyRow(row: ISessionMaintenanceRawRow): SessionMaintenanceAnomalyReason[] {
  const reasons: SessionMaintenanceAnomalyReason[] = []

  if (!isWalnutAdminClientType(row.clientType)) {
    reasons.push('unknown_client_type')
  }

  if (row.realm !== row.userRealm) {
    reasons.push('user_realm_mismatch')
  }

  return reasons
}

function buildReport(rows: ISessionMaintenanceRawRow[]): ISessionMaintenanceReport {
  const report: ISessionMaintenanceReport = {
    total: 0,
    byClientType: {},
    byRealm: {},
    byReason: {},
    userIds: [],
    deviceIds: [],
    rows: [],
  }
  const userIds = new Set<string>()
  const deviceIds = new Set<string>()

  for (const row of rows) {
    const reasons = classifyRow(row)

    report.total += 1
    report.byClientType[row.clientType] = (report.byClientType[row.clientType] ?? 0) + 1
    report.byRealm[row.realm] = (report.byRealm[row.realm] ?? 0) + 1
    for (const reason of reasons) {
      report.byReason[reason] = (report.byReason[reason] ?? 0) + 1
    }
    userIds.add(row.userId)
    deviceIds.add(row.deviceId)

    // 白名单字段：上游即使把 jti / encrypted_token 混进行对象，也不会进报告 / CLI 输出
    report.rows.push({
      id: row.id,
      userId: row.userId,
      deviceId: row.deviceId,
      clientType: row.clientType,
      realm: row.realm,
      userRealm: row.userRealm,
      sessionId: row.sessionId,
      expiredAt: row.expiredAt,
      createdAt: row.createdAt,
      reasons,
    })
  }

  report.userIds = [...userIds]
  report.deviceIds = [...deviceIds]

  return report
}
