import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { InjectDataSource } from '@nestjs/typeorm'
import { AppTechCacheCleanupTaskRunnerService } from '@walnut-server/cache'
import {
  resolveAuthCleanupConfig,
  WalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { WalnutAdminConstAppCronTaskNames } from '@walnut-server/const/app/task'
import { runInWalnutSystemTransaction, WalnutPGConnectionName } from '@walnut-server/db'
import { extractPgReturningRows } from '@walnut-server/utils/pg-query-result'
import { DataSource } from 'typeorm'

/** 单批删除量（计划 §4.2：批 5000） */
const AUTH_LOG_PURGE_BATCH_SIZE = 5000
/** 单次 tick 的最大批数（5000 * 20 = 10 万行） */
const AUTH_LOG_PURGE_MAX_BATCHES = 20

/**
 * `sys_log_auth` 保留期清理（R3-B2）。
 *
 * - 判据：`authenticated_at < now() - AUTH_LOG_RETENTION_DAYS`（默认 180 天，env 最小 30）；
 * - **必须走 `runInWalnutSystemTransaction`**：`sys_log_auth` 在数据权限注册表里，cron
 *   没有请求用户；池级 manager 的 DELETE 会被 RLS 过滤成 0 行（静默不删）；
 * - 批处理：`DELETE ... WHERE id IN (SELECT ... LIMIT N FOR UPDATE SKIP LOCKED)`，
 *   每批一个 system 事务，避免长事务；
 * - dry-run 只 count 不删；每日 04:30。
 */
@Injectable()
export class SysLogAuthPurgeService {
  private readonly logger = new Logger(SysLogAuthPurgeService.name)

  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
    private readonly cleanupRunner: AppTechCacheCleanupTaskRunnerService,
  ) {}

  @Cron('0 30 4 * * *', {
    name: WalnutAdminConstAppCronTaskNames.AUTH_PURGE_LOGS,
    waitForCompletion: true,
  })
  async purgeAuthLogs(): Promise<number | null> {
    const config = resolveAuthCleanupConfig()

    const result = await this.cleanupRunner.run({
      job: WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS,
      lockTtlSeconds: 600,
      dryRun: config.dryRun,
      task: async () => this.doPurgeAuthLogs(config.logRetentionDays, config.dryRun),
    })

    if (result === null || result.failed) {
      return null
    }

    return result.lastDeleted
  }

  private async doPurgeAuthLogs(retentionDays: number, dryRun: boolean): Promise<number> {
    if (dryRun) {
      const rows: Array<{ count: number }> = await runInWalnutSystemTransaction(
        this.dataSource,
        async (manager) =>
          manager.query<Array<{ count: number }>>(
            `SELECT count(*)::int AS count
               FROM sys_log_auth
              WHERE authenticated_at < now() - make_interval(days => $1::int)`,
            [retentionDays],
          ),
      )

      const toDelete = rows[0]?.count ?? 0
      this.logger.log(
        `[CleanupTaskLog] purgeAuthLogs dry-run: would delete ${toDelete} rows older than ${retentionDays}d`,
      )
      return toDelete
    }

    let total = 0

    for (let batch = 0; batch < AUTH_LOG_PURGE_MAX_BATCHES; batch += 1) {
      const rawResult: unknown = await runInWalnutSystemTransaction(
        this.dataSource,
        async (manager) =>
          manager.query<unknown>(
            `DELETE FROM sys_log_auth
              WHERE id IN (
                SELECT id
                  FROM sys_log_auth
                 WHERE authenticated_at < now() - make_interval(days => $1::int)
                 ORDER BY authenticated_at
                 LIMIT $2::int
                 FOR UPDATE SKIP LOCKED
              )
              RETURNING id`,
            [retentionDays, AUTH_LOG_PURGE_BATCH_SIZE],
          ),
      )

      const deleted = extractPgReturningRows<{ id: string }>(rawResult).length
      total += deleted

      if (deleted < AUTH_LOG_PURGE_BATCH_SIZE) {
        break
      }
    }

    if (total > 0) {
      this.logger.log(
        `[CleanupTaskLog] purged sys_log_auth rows older than ${retentionDays}d: ${total}`,
      )
    }

    return total
  }
}
