import type { IPolicyRuntimeResolver } from '../policy-runtime'
import { describe, expect, it, vi } from 'vitest'
import {
  AUTH_CLEANUP_METRIC_KEY_PREFIX,
  buildAuthCleanupMetricKey,
  createEmptyAuthCleanupMetricRecord,
  parseAuthCleanupMetricRecord,
  resolveAuthCleanupConfig,
  resolveAuthCleanupConfigWithPolicy,
  WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS,
  WalnutAdminConstAppCleanupJob,
} from '../cleanup'

/**
 * R3-B2 清理配置与指标记录的纯函数契约：
 * - 保留窗口默认值 / 下限 / 上限；越界 / 非法回落默认（不读任何 env）；
 * - Policy Center 决策：enforce 应用候选，observe 不生效（would_apply），失败回落默认；
 * - 记录键固定 `AUTH:CLEANUP:<job>`；记录解析对脏 JSON / 字段类型 / 负数保守回退。
 */
describe('resolveAuthCleanupConfig', () => {
  it('默认值：RT 7 天 / 日志 180 天 / 孤儿 1 小时 / 非 dry-run', () => {
    const config = resolveAuthCleanupConfig()

    expect(config).toEqual({
      rtRetentionDays: 7,
      logRetentionDays: 180,
      orphanMinAgeMs: 60 * 60 * 1000,
      dryRun: false,
    })
    expect(WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.dryRun).toBe(false)
    expect(resolveAuthCleanupConfig(null)).toEqual(config)
    expect(resolveAuthCleanupConfig({})).toEqual(config)
  })

  it('接受策略提供的合法覆盖值（含 dryRun 布尔）', () => {
    const config = resolveAuthCleanupConfig({
      rtRetentionDays: 14,
      logRetentionDays: 365,
      orphanMinAgeMs: 120_000,
      dryRun: true,
    })

    expect(config).toEqual({
      rtRetentionDays: 14,
      logRetentionDays: 365,
      orphanMinAgeMs: 120_000,
      dryRun: true,
    })
  })

  it('低于下限 / 高于上限 / 非整数 / 非法类型回落默认（不静默放宽）', () => {
    for (const bad of [0, -1, 3651, 1.5, Number.NaN, '14' as unknown as number]) {
      expect(resolveAuthCleanupConfig({ rtRetentionDays: bad }).rtRetentionDays, String(bad)).toBe(
        7,
      )
    }
    for (const bad of [29, -5, 3651, 10.2, '180' as unknown as number]) {
      expect(
        resolveAuthCleanupConfig({ logRetentionDays: bad }).logRetentionDays,
        String(bad),
      ).toBe(180)
    }
    for (const bad of [59_999, 0, 604_800_001, 1.1, '60000' as unknown as number]) {
      expect(resolveAuthCleanupConfig({ orphanMinAgeMs: bad }).orphanMinAgeMs, String(bad)).toBe(
        60 * 60 * 1000,
      )
    }
    expect(resolveAuthCleanupConfig({ dryRun: 'true' as unknown as boolean }).dryRun).toBe(false)
  })
})

describe('resolveAuthCleanupConfigWithPolicy（Policy Center auth.cleanup.retention）', () => {
  const baselineDefaults = resolveAuthCleanupConfig()

  function runtimeReturning(resolution: unknown): IPolicyRuntimeResolver {
    return {
      resolveRuntimePolicy: vi.fn(async () => resolution),
    } as unknown as IPolicyRuntimeResolver
  }

  it('未注入运行时：回落代码默认（fail-closed）', async () => {
    const { config, decision } = await resolveAuthCleanupConfigWithPolicy()
    expect(config).toEqual(baselineDefaults)
    expect(decision.decision).toBe('default')
    expect(decision.value).toEqual(baselineDefaults)
  })

  it('enforce：应用候选值', async () => {
    const runtime = runtimeReturning({
      key: 'auth.cleanup.retention',
      value: { rtRetentionDays: 30, logRetentionDays: 400, orphanMinAgeMs: 120_000, dryRun: true },
      candidate: {
        rtRetentionDays: 30,
        logRetentionDays: 400,
        orphanMinAgeMs: 120_000,
        dryRun: true,
      },
      mode: 'enforce',
      configuredMode: 'enforce',
      expired: false,
      source: 'policy-center',
      version: 2,
      readFailed: false,
      decision: 'applied',
      reason: 'enforce_applied',
      changed: true,
      note: null,
    })
    const { config, decision } = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(decision.decision).toBe('applied')
    expect(config).toEqual({
      rtRetentionDays: 30,
      logRetentionDays: 400,
      orphanMinAgeMs: 120_000,
      dryRun: true,
    })
  })

  it('observe：候选值不生效，使用默认值（would_apply 由运行时记录）', async () => {
    const runtime = runtimeReturning({
      key: 'auth.cleanup.retention',
      value: { ...baselineDefaults },
      candidate: { rtRetentionDays: 1, logRetentionDays: 30, orphanMinAgeMs: 60_000, dryRun: true },
      mode: 'observe',
      configuredMode: 'observe',
      expired: false,
      source: 'policy-center',
      version: 2,
      readFailed: false,
      decision: 'would_apply',
      reason: 'observe_would_apply',
      changed: true,
      note: null,
    })
    const { config, decision } = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(decision.decision).toBe('would_apply')
    expect(config).toEqual(baselineDefaults)
  })

  it('读取失败 / 越界候选：回落默认值', async () => {
    const runtime = runtimeReturning({
      key: 'auth.cleanup.retention',
      value: { ...baselineDefaults },
      candidate: null,
      mode: 'enforce',
      configuredMode: 'enforce',
      expired: false,
      source: 'read-failed',
      version: 0,
      readFailed: true,
      decision: 'fallback',
      reason: 'read_failed_fallback',
      changed: false,
      note: null,
    })
    const { config, decision } = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(decision.decision).toBe('fallback')
    expect(config).toEqual(baselineDefaults)

    const bad = resolveAuthCleanupConfig({
      rtRetentionDays: 0,
      logRetentionDays: 0,
      orphanMinAgeMs: 0,
    })
    expect(bad).toEqual(baselineDefaults)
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
