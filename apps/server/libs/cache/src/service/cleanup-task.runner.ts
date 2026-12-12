import type {
  IAuthCleanupMetricRecord,
  IWalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { Injectable, Logger } from '@nestjs/common'
import {
  AUTH_CLEANUP_METRIC_TTL_SECONDS,
  buildAuthCleanupMetricKey,
  createEmptyAuthCleanupMetricRecord,
  parseAuthCleanupMetricRecord,
} from '@walnut-server/const/app/cleanup'
import { AppTechRedisService } from '../redis/redis.service'
import { AppTechCacheCronLockService } from './cache.cron-lock'

/**
 * Auth 清理任务运行器（R3-B2）：锁 + dry-run + 指标记录 + 失败计数。
 * `useLock=true` 时锁被占 → 返回 null 且不写指标；`useLock=false` 供已有外层锁的任务复用。
 * 任务失败不抛出，由 `failed` + 连续失败计数 + `[CleanupTaskLog]` 暴露。
 * 指标是裸键 `AUTH:CLEANUP:<job>`（TTL 30 天），worker 写、api scrape 读。
 */

export interface IAuthCleanupRunOptions {
  job: IWalnutAdminConstAppCleanupJob
  /** 任务体返回删除 / 处理 / 发现的行数 */
  task: () => Promise<number>
  dryRun: boolean
  /** 默认 true；已有外层锁的调用方传 false，避免同任务二次抢锁被自己挡住 */
  useLock?: boolean
  /** 锁 TTL（秒），必须大于任务最长耗时；`useLock=false` 时忽略 */
  lockTtlSeconds?: number
}

export interface IAuthCleanupRunResult extends IAuthCleanupMetricRecord {
  job: IWalnutAdminConstAppCleanupJob
  /** true = 任务体抛错（已记录，不向 cron 抛） */
  failed: boolean
}

@Injectable()
export class AppTechCacheCleanupTaskRunnerService {
  private readonly logger = new Logger(AppTechCacheCleanupTaskRunnerService.name)

  constructor(
    private readonly cronLock: AppTechCacheCronLockService,
    private readonly redis: AppTechRedisService,
  ) {}

  /**
   * 执行一次清理任务。
   * @returns `null` = 外层锁被另一实例持有、本次 tick 未执行（任务体没跑、指标没写）；
   *          否则返回本次记录（失败也返回，`failed: true`）。
   */
  async run(options: IAuthCleanupRunOptions): Promise<IAuthCleanupRunResult | null> {
    if (options.useLock === false) {
      return this.execute(options)
    }

    const result = await this.cronLock.runExclusive(
      options.job,
      options.lockTtlSeconds ?? 600,
      async () => this.execute(options),
    )

    // runExclusive 的 undefined = 未拿到锁（明确跳过）；不伪装成 0 行
    return result ?? null
  }

  /** 纯执行体：计时、调用任务、成功 / 失败写记录；永不抛错 */
  private async execute(options: IAuthCleanupRunOptions): Promise<IAuthCleanupRunResult> {
    const startedAt = Date.now()

    try {
      const deleted = await options.task()
      const durationMs = Date.now() - startedAt

      const record: IAuthCleanupMetricRecord = {
        lastRunAt: startedAt,
        lastSuccessAt: Date.now(),
        lastDeleted: deleted,
        lastDurationMs: durationMs,
        consecutiveFailures: 0,
        dryRun: options.dryRun,
      }

      await this.writeRecord(options.job, record)

      this.logger.log(
        `[CleanupTaskLog] job=${options.job} deleted=${deleted} durationMs=${durationMs} dryRun=${options.dryRun}`,
      )

      return { ...record, job: options.job, failed: false }
    } catch (error) {
      const durationMs = Date.now() - startedAt
      const previous = await this.readRecord(options.job)

      // 失败时保留「最近一次成功」的删除数与成功时刻：`last_deleted` 表达的是
      // 最近一次成功处理量，连续失败由 consecutive_failures 单独表达。
      const record: IAuthCleanupMetricRecord = {
        lastRunAt: startedAt,
        lastSuccessAt: previous?.lastSuccessAt ?? null,
        lastDeleted: previous?.lastDeleted ?? 0,
        lastDurationMs: durationMs,
        consecutiveFailures: (previous?.consecutiveFailures ?? 0) + 1,
        dryRun: options.dryRun,
      }

      await this.writeRecord(options.job, record)

      this.logger.error(
        `[CleanupTaskLog] job=${options.job} failed durationMs=${durationMs} ` +
          `consecutiveFailures=${record.consecutiveFailures}: ` +
          `${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      )

      return { ...record, job: options.job, failed: true }
    }
  }

  private async readRecord(job: string): Promise<IAuthCleanupMetricRecord | null> {
    try {
      const raw = await this.redis.getClient().get(buildAuthCleanupMetricKey(job))
      return parseAuthCleanupMetricRecord(raw)
    } catch (error) {
      this.logger.warn(
        `[CleanupTaskLog] job=${job} read metric record failed, treat as no previous record: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      )
      return null
    }
  }

  private async writeRecord(job: string, record: IAuthCleanupMetricRecord): Promise<void> {
    try {
      await this.redis.getClient().set(buildAuthCleanupMetricKey(job), JSON.stringify(record), {
        EX: AUTH_CLEANUP_METRIC_TTL_SECONDS,
      })
    } catch (error) {
      // 记录失败不能把已完成的删除回滚，也不能让 crontab 误判任务失败；
      // 但必须可见：指标会滞后到下一次写入成功。
      this.logger.warn(
        `[CleanupTaskLog] job=${job} write metric record failed: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /** 空记录（测试 / 诊断：从未跑过时的形态） */
  static emptyRecord(): IAuthCleanupMetricRecord {
    return createEmptyAuthCleanupMetricRecord()
  }
}
