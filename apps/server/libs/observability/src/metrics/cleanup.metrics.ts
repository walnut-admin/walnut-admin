import type { IAuthCleanupMetricRecord } from '@walnut-server/const/app/cleanup'
import type { AuthMetricsService } from './auth.metrics'
import {
  AUTH_CLEANUP_JOB_LIST,
  buildAuthCleanupMetricKey,
  parseAuthCleanupMetricRecord,
} from '@walnut-server/const/app/cleanup'

/**
 * 清理指标的「Redis → Prometheus」桥（R3-B2 §4.4）。
 *
 * 清理任务可能跑在 worker（`WORKER_STANDALONE=true`，没有 HTTP 指标端点），因此任务
 * 只把结果写成 `AUTH:CLEANUP:<job>`（JSON，TTL 30 天）；api 的 `/internal/metrics`
 * 在每次 scrape 前读回这些键并 set 对应 Gauge。
 *
 * 失败语义：单个键的读取 / 解析失败只跳过该任务，不影响其他指标与其他任务；
 * 记录缺失时保留启动时预置的 0 值（不把「从未跑过」伪装成「刚成功」）。
 */

/** 只依赖 `GET` 的最小 Redis 读接口（`AppTechRedisService.getClient()` 结构兼容） */
export interface IAuthCleanupMetricRecordSource {
  get: (key: string) => Promise<string | null>
}

export async function collectAuthCleanupMetrics(
  source: IAuthCleanupMetricRecordSource,
  metrics: Pick<AuthMetricsService, 'setCleanupState'>,
  jobs: readonly string[] = AUTH_CLEANUP_JOB_LIST,
): Promise<void> {
  for (const job of jobs) {
    try {
      const raw = await source.get(buildAuthCleanupMetricKey(job))
      const record = parseAuthCleanupMetricRecord(raw)
      if (record !== null) {
        metrics.setCleanupState(job, record)
      }
    } catch {
      // 读 Redis / set Gauge 失败都不影响其他任务与其他指标；
      // 下一次 scrape 会重试，旧值最多滞后一个抓取周期。
    }
  }
}

/** 单任务读取（测试 / 诊断用；行为与 collector 的单键分支一致） */
export async function readAuthCleanupMetricRecord(
  source: IAuthCleanupMetricRecordSource,
  job: string,
): Promise<IAuthCleanupMetricRecord | null> {
  try {
    return parseAuthCleanupMetricRecord(await source.get(buildAuthCleanupMetricKey(job)))
  } catch {
    return null
  }
}
