import type { IWalnutAdminPolicyCenterEffectiveItem } from '@walnut/contract'
import { Logger } from '@nestjs/common'
import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { describe, expect, it, vi } from 'vitest'
import { PolicyCenterRuntimeCache } from '../policy-center-runtime.cache'
import { PolicyCenterRuntimeService } from '../policy-center-runtime.service'

/**
 * Policy Center 运行期 observe / enforce 语义（owner 决策）：
 * - observe 只预览候选值：返回值恒为 fail-closed 基准值，绝不生效；
 * - would_apply / would_deny 记录进指标（策略键 / 版本 / 模式 / 决策 / 原因，受控标签）；
 * - enforce 应用候选值；
 * - 过期 observe 回落 enforce 并应用候选值；
 * - 读取失败 / 非法 / 安全族误入均回落基准值（fail-closed，无 fail-open）。
 */

const KEY = 'auth.risk.thresholds'
const BASELINE = { failedLoginThreshold: 5, riskLevelHigh: 0.6 }

function effectiveItem(
  patch: Partial<IWalnutAdminPolicyCenterEffectiveItem> = {},
): IWalnutAdminPolicyCenterEffectiveItem {
  return {
    key: KEY,
    scope: {},
    value: { failedLoginThreshold: 3, riskLevelHigh: 0.5 },
    source: 'policy-center',
    version: 4,
    readFailed: false,
    updatedAt: '2026-12-16T00:00:00.000Z',
    valueHash: null,
    mode: 'observe',
    configuredMode: 'observe',
    modeExpiresAt: '2026-12-17T00:00:00.000Z',
    modeExpired: false,
    note: null,
    ...patch,
  }
}

function createRuntime(
  options: { items?: IWalnutAdminPolicyCenterEffectiveItem[]; throws?: boolean } = {},
) {
  const getEffective = vi.fn(async () => {
    if (options.throws === true) throw new Error('pg down')
    return {
      catalogVersion: '1.1.0',
      catalogHash: 'hash',
      readFailed: false,
      items: options.items ?? [effectiveItem()],
    }
  })
  const metricsService = new MetricsService()
  const authMetrics = new AuthMetricsService(metricsService)
  const runtimeCache = new PolicyCenterRuntimeCache()
  const runtime = new PolicyCenterRuntimeService(
    { getEffective } as never,
    authMetrics,
    runtimeCache,
  )
  return { runtime, runtimeCache, getEffective, metricsService, authMetrics }
}

async function metricValues(metricsService: MetricsService, name: string) {
  const metric = metricsService.getRegistry().getSingleMetric(name)
  const data = (await metric?.get()) as
    | { values: Array<{ labels: Record<string, string>; value: number }> }
    | undefined
  return data?.values ?? []
}

describe('policyCenterRuntimeService：observe 不生效 + 决策指标/日志', () => {
  it('observe：返回基准值（候选值不应用），并记录 would_apply 与受控指标/日志', async () => {
    const { runtime, metricsService } = createRuntime()
    const logSpy = vi.spyOn(Logger.prototype, 'log')

    const decision = await runtime.resolveRuntimePolicy(KEY, { baseline: BASELINE })

    // 候选值 { threshold: 3 } 未生效
    expect(decision.value).toEqual(BASELINE)
    expect(decision.candidate).toEqual({ failedLoginThreshold: 3, riskLevelHigh: 0.5 })
    expect(decision.mode).toBe('observe')
    expect(decision.decision).toBe('would_apply')
    expect(decision.reason).toBe('observe_would_apply')
    expect(decision.changed).toBe(true)

    const values = await metricValues(metricsService, AUTH_METRIC_NAMES.policyRuntimeDecisions)
    expect(values).toEqual([
      {
        labels: {
          policy_key: KEY,
          version: '4',
          mode: 'observe',
          decision: 'would_apply',
          reason: 'observe_would_apply',
        },
        value: 1,
      },
    ])

    const line = logSpy.mock.calls.map((call) => String(call[0])).join('\n')
    expect(line).toContain(`key=${KEY} version=4 mode=observe decision=would_apply`)
    expect(line).not.toContain('failedLoginThreshold')
    logSpy.mockRestore()
  })

  it('observe + wouldDeny 谓词：记录 would_deny（候选收紧阈值）但仍返回基准值', async () => {
    const { runtime, metricsService } = createRuntime()
    const decision = await runtime.resolveRuntimePolicy(KEY, {
      baseline: BASELINE,
      wouldDeny: (candidate, baseline) =>
        candidate.failedLoginThreshold < baseline.failedLoginThreshold,
    })

    expect(decision.value).toEqual(BASELINE)
    expect(decision.decision).toBe('would_deny')
    expect(decision.reason).toBe('observe_would_deny')
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.policyRuntimeDecisions)).toEqual([
      expect.objectContaining({
        labels: expect.objectContaining({ decision: 'would_deny', mode: 'observe' }),
        value: 1,
      }),
    ])
  })

  it('enforce：应用候选值（决策 applied）', async () => {
    const { runtime } = createRuntime({
      items: [
        effectiveItem({
          mode: 'enforce',
          configuredMode: 'enforce',
          modeExpiresAt: null,
        }),
      ],
    })
    const decision = await runtime.resolveRuntimePolicy(KEY, { baseline: BASELINE })

    expect(decision.value).toEqual({ failedLoginThreshold: 3, riskLevelHigh: 0.5 })
    expect(decision.mode).toBe('enforce')
    expect(decision.decision).toBe('applied')
    expect(decision.reason).toBe('enforce_applied')
  })

  it('过期 observe 回落 enforce 并应用候选值（modeExpired=true）', async () => {
    const { runtime } = createRuntime({
      items: [
        effectiveItem({
          mode: 'enforce',
          configuredMode: 'observe',
          modeExpired: true,
          modeExpiresAt: '2026-12-15T00:00:00.000Z',
        }),
      ],
    })
    const decision = await runtime.resolveRuntimePolicy(KEY, { baseline: BASELINE })

    expect(decision.value).toEqual({ failedLoginThreshold: 3, riskLevelHigh: 0.5 })
    expect(decision.configuredMode).toBe('observe')
    expect(decision.expired).toBe(true)
    expect(decision.decision).toBe('applied')
    expect(decision.reason).toBe('enforce_after_expired_observe')
  })

  it('读取失败 / 非法存储值：回落基准值（fail-closed fallback）', async () => {
    const failed = createRuntime({ throws: true })
    const fallback = await failed.runtime.resolveRuntimePolicy(KEY, { baseline: BASELINE })
    expect(fallback.value).toEqual(BASELINE)
    expect(fallback.decision).toBe('fallback')
    expect(fallback.reason).toBe('read_failed_fallback')
    expect(fallback.readFailed).toBe(true)

    const invalid = createRuntime({
      items: [effectiveItem({ source: 'invalid', value: null, mode: 'enforce' })],
    })
    const invalidDecision = await invalid.runtime.resolveRuntimePolicy(KEY, { baseline: BASELINE })
    expect(invalidDecision.value).toEqual(BASELINE)
    expect(invalidDecision.decision).toBe('fallback')
    expect(invalidDecision.reason).toBe('invalid_fallback')
  })

  it('安全族（非运行时预览白名单）绝不经本门面应用：恒返回基准值', async () => {
    const securityKey = 'app.auth.email'
    const { runtime, getEffective, metricsService } = createRuntime({
      items: [
        effectiveItem({
          key: securityKey,
          value: { authEnable: 1, sendEnable: 1 },
          mode: 'enforce',
          configuredMode: 'enforce',
        }),
      ],
    })
    const baseline = { authEnable: 0, sendEnable: 0 }
    const decision = await runtime.resolveRuntimePolicy(securityKey, { baseline })

    expect(decision.value).toEqual(baseline)
    expect(decision.decision).toBe('fallback')
    expect(decision.reason).toBe('key_not_preview_eligible')
    expect(getEffective).not.toHaveBeenCalled()
    // 非法策略键在指标里归一为 unknown（有界基数）
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.policyRuntimeDecisions)).toEqual([
      expect.objectContaining({
        labels: expect.objectContaining({
          policy_key: 'unknown',
          decision: 'fallback',
          reason: 'key_not_preview_eligible',
        }),
      }),
    ])
  })

  it('决策日志按签名去重（重复读取不刷日志，但指标每次累加）', async () => {
    const { runtime, runtimeCache, metricsService } = createRuntime()
    const logSpy = vi.spyOn(Logger.prototype, 'log')

    await runtime.resolveRuntimePolicy(KEY, { baseline: BASELINE })
    runtimeCache.clear()
    await runtime.resolveRuntimePolicy(KEY, { baseline: BASELINE })

    expect(logSpy).toHaveBeenCalledTimes(1)
    const values = await metricValues(metricsService, AUTH_METRIC_NAMES.policyRuntimeDecisions)
    expect(values[0]?.value).toBe(2)
    logSpy.mockRestore()
  })
})
