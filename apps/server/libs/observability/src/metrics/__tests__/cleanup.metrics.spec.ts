import type { IAuthCleanupMetricRecord } from '@walnut-server/const/app/cleanup'
import {
  buildAuthCleanupMetricKey,
  WalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { describe, expect, it, vi } from 'vitest'
import { AuthMetricsService } from '../auth.metrics'
import { collectAuthCleanupMetrics, readAuthCleanupMetricRecord } from '../cleanup.metrics'
import { AUTH_METRIC_NAMES } from '../metrics.const'
import { MetricsService } from '../metrics.service'

function record(overrides: Partial<IAuthCleanupMetricRecord> = {}): IAuthCleanupMetricRecord {
  return {
    lastRunAt: 1_000,
    lastSuccessAt: 900,
    lastDeleted: 4,
    lastDurationMs: 100,
    consecutiveFailures: 0,
    dryRun: false,
    ...overrides,
  }
}

describe('collectAuthCleanupMetrics', () => {
  it('按任务读 Redis 记录并 set Gauge；缺失的键保留启动预置 0', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    const source = {
      get: async (key: string) =>
        key === buildAuthCleanupMetricKey(WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS)
          ? JSON.stringify(record())
          : null,
    }

    await collectAuthCleanupMetrics(source, auth)

    const values = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.cleanupLastDeleted)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }

    expect(values.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { cleanup_job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS },
          value: 4,
        }),
        expect.objectContaining({
          labels: { cleanup_job: WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS },
          value: 0,
        }),
      ]),
    )
  })

  it('单个任务读取 / 解析失败不影响其他任务与其他指标', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    const source = {
      get: vi.fn(async (key: string) => {
        if (key.endsWith(WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS)) {
          throw new Error('redis blip')
        }
        return JSON.stringify(record({ lastDeleted: 9, dryRun: true }))
      }),
    }

    await expect(collectAuthCleanupMetrics(source, auth)).resolves.toBeUndefined()

    const values = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.cleanupLastDeleted)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }

    expect(values.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { cleanup_job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS },
          value: 9,
        }),
        // 读失败的 job 保持预置 0，而不是上一次的值或缺失 series
        expect.objectContaining({
          labels: { cleanup_job: WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS },
          value: 0,
        }),
      ]),
    )
  })

  it('readAuthCleanupMetricRecord：缺失 / 脏 JSON 返回 null', async () => {
    await expect(
      readAuthCleanupMetricRecord({ get: async () => null }, 'purgeAuthLogs'),
    ).resolves.toBeNull()
    await expect(
      readAuthCleanupMetricRecord({ get: async () => '{bad' }, 'purgeAuthLogs'),
    ).resolves.toBeNull()
  })
})
