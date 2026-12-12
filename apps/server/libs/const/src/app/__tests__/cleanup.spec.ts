import { describe, expect, it } from 'vitest'
import {
  AUTH_CLEANUP_METRIC_KEY_PREFIX,
  buildAuthCleanupMetricKey,
  createEmptyAuthCleanupMetricRecord,
  parseAuthCleanupMetricRecord,
  resolveAuthCleanupConfig,
  WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS,
  WalnutAdminConstAppCleanupJob,
} from '../cleanup'

/**
 * R3-B2 清理配置与指标记录的纯函数契约：
 * - 保留窗口默认值 / 下限；脏值回默认；dry-run 布尔解析；
 * - 记录键固定 `AUTH:CLEANUP:<job>`；
 * - 记录解析对脏 JSON / 字段类型 / 负数保守回退。
 */
describe('resolveAuthCleanupConfig', () => {
  it('默认值：RT 7 天 / 日志 180 天 / 孤儿 1 小时 / 非 dry-run', () => {
    const config = resolveAuthCleanupConfig({})

    expect(config).toEqual({
      rtRetentionDays: 7,
      logRetentionDays: 180,
      orphanMinAgeMs: 60 * 60 * 1000,
      dryRun: false,
    })
    expect(WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.dryRun).toBe(false)
  })

  it('环境值覆盖 + 大小写不敏感布尔', () => {
    const config = resolveAuthCleanupConfig({
      AUTH_RT_RETENTION_DAYS: '14',
      AUTH_LOG_RETENTION_DAYS: '365',
      AUTH_CLEANUP_DRY_RUN: 'TRUE',
    })

    expect(config.rtRetentionDays).toBe(14)
    expect(config.logRetentionDays).toBe(365)
    expect(config.dryRun).toBe(true)
  })

  it('低于下限 / 非法值回落默认（RT >=1，日志 >=30）', () => {
    expect(
      resolveAuthCleanupConfig({ AUTH_RT_RETENTION_DAYS: '0', AUTH_LOG_RETENTION_DAYS: '29' }),
    ).toMatchObject({ rtRetentionDays: 7, logRetentionDays: 180 })

    expect(
      resolveAuthCleanupConfig({ AUTH_RT_RETENTION_DAYS: 'abc', AUTH_LOG_RETENTION_DAYS: '-5' }),
    ).toMatchObject({ rtRetentionDays: 7, logRetentionDays: 180 })

    expect(resolveAuthCleanupConfig({ AUTH_CLEANUP_DRY_RUN: 'maybe' }).dryRun).toBe(false)
  })
})

describe('清理指标记录', () => {
  it('键固定 AUTH:CLEANUP:<job>（裸键，不加缓存前缀）', () => {
    expect(buildAuthCleanupMetricKey(WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS)).toBe(
      `${AUTH_CLEANUP_METRIC_KEY_PREFIX}purgeAuthLogs`,
    )
  })

  it('合法 JSON 解析为记录；空 / 脏 JSON / 非对象返回 null', () => {
    expect(parseAuthCleanupMetricRecord(null)).toBeNull()
    expect(parseAuthCleanupMetricRecord('')).toBeNull()
    expect(parseAuthCleanupMetricRecord('not-json')).toBeNull()
    expect(parseAuthCleanupMetricRecord('[]')).toBeNull()

    const parsed = parseAuthCleanupMetricRecord(
      JSON.stringify({
        lastRunAt: 1000,
        lastSuccessAt: 900,
        lastDeleted: 12,
        lastDurationMs: 500,
        consecutiveFailures: 2,
        dryRun: true,
      }),
    )

    expect(parsed).toEqual({
      lastRunAt: 1000,
      lastSuccessAt: 900,
      lastDeleted: 12,
      lastDurationMs: 500,
      consecutiveFailures: 2,
      dryRun: true,
    })
  })

  it('字段类型不对 / 负数回落空记录（不把脏值带进 Gauge）', () => {
    const parsed = parseAuthCleanupMetricRecord(
      JSON.stringify({
        lastRunAt: 'x',
        lastSuccessAt: null,
        lastDeleted: -1,
        lastDurationMs: Number.NaN,
        consecutiveFailures: '3',
        dryRun: 'yes',
      }),
    )

    expect(parsed).toEqual(createEmptyAuthCleanupMetricRecord())
  })
})
