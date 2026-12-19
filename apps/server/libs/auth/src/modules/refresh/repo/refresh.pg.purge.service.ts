import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { InjectDataSource } from '@nestjs/typeorm'
import {
  AppTechCacheCleanupTaskRunnerService,
  AppTechCacheCronLockService,
} from '@walnut-server/cache'
import {
  resolveAuthCleanupConfigWithPolicy,
  WalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { WalnutAdminConstAppCronTaskNames } from '@walnut-server/const/app/task'

import { WalnutPGConnectionName } from '@walnut-server/db'
import { extractPgReturningRows } from '@walnut-server/utils/pg-query-result'
import { DataSource } from 'typeorm'

/** 单批删除量：避免长事务与一次 DELETE 锁太多行 */
const PURGE_BATCH_SIZE = 5000
/** 单次 tick 的最大批数（5k * 20 = 10 万行），剩下的交给下一 tick */
const PURGE_MAX_BATCHES = 20

/**
 * PG 版过期 refresh token 物理清理（R3-B2 保留窗口）。
 *
 * 判据为 `expired_at < now() - rtRetentionDays`（Policy Center auth.cleanup.retention，
 * 默认 7 天），给「过期撤销 + 监控更新」留出至少一个 2 小时周期；批处理 + `SKIP LOCKED`，
 * 判据只用 DB now()。observe 期间使用代码默认值，不应用候选窗口。
 * 该任务不适用 dry-run（计划 §4.2：只改谓词）；指标仍写 `AUTH:CLEANUP:*`。
 */
@Injectable()
export class AuthRefreshTokenPgPurgeService {
  private readonly logger = new Logger(AuthRefreshTokenPgPurgeService.name)

  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
    // 既有外层锁（W2-A）：保留原锁键名 `purgeExpiredRefreshTokens`，滚动升级期间
    // 新旧实例仍互斥
    private readonly cronLock: AppTechCacheCronLockService,
    private readonly cleanupRunner: AppTechCacheCleanupTaskRunnerService,
    @Optional()
    @Inject(WALNUT_ADMIN_POLICY_RUNTIME)
    private readonly policyRuntime?: IPolicyRuntimeResolver,
  ) {}

  /**
   * @description 删除 `expired_at < now() - retention` 的 RT 行（批处理）
   * 任务体**整体**在 `runExclusive` 回调里 —— 拿不到锁时不会执行任何删除。
   * @returns 删除行数；`null` = 本次 tick 未拿到锁 / 任务失败，与「没有过期行（返回 0）」区分。
   */
  @Cron(CronExpression.EVERY_HOUR, {
    name: WalnutAdminConstAppCronTaskNames.AUTH_DELETE_REFRESH_PG_PURGE,
    waitForCompletion: true,
  })
  async purgeExpiredRefreshTokens(): Promise<number | null> {
    const result = await this.cronLock.runExclusive(
      WalnutAdminConstAppCleanupJob.PURGE_EXPIRED_RT,
      300,
      async () =>
        this.cleanupRunner.run({
          job: WalnutAdminConstAppCleanupJob.PURGE_EXPIRED_RT,
          dryRun: false,
          useLock: false,
          task: async () => this.doPurgeExpiredRefreshTokens(),
        }),
    )

    // runExclusive 的 undefined = 未拿到锁；runner 的 failed = 任务体抛错（已记录）
    if (result === undefined || result === null || result.failed) {
      return null
    }

    return result.lastDeleted
  }

  /** 纯任务体（无锁）：只在 @Cron 入口的持锁回调里执行 */
  private async doPurgeExpiredRefreshTokens(): Promise<number> {
    const { config } = await resolveAuthCleanupConfigWithPolicy(this.policyRuntime)
    const { rtRetentionDays } = config

    let total = 0

    for (let batch = 0; batch < PURGE_MAX_BATCHES; batch += 1) {
      // 批内 + 批间都用 DB now()：多副本应用时钟偏差不影响判据
      const rawResult: unknown = await this.dataSource.query(
        `DELETE FROM auth_refresh_token
          WHERE id IN (
            SELECT id
              FROM auth_refresh_token
             WHERE expired_at < now() - make_interval(days => $1::int)
             ORDER BY expired_at
             LIMIT $2::int
             FOR UPDATE SKIP LOCKED
          )
          RETURNING id`,
        [rtRetentionDays, PURGE_BATCH_SIZE],
      )

      const deleted = extractPgReturningRows<{ id: string }>(rawResult).length
      total += deleted

      if (deleted < PURGE_BATCH_SIZE) {
        break
      }
    }

    if (total > 0) {
      this.logger.log(
        `[CleanupTaskLog] purged expired refresh tokens older than ${rtRetentionDays}d: ${total}`,
      )
    }

    return total
  }
}
