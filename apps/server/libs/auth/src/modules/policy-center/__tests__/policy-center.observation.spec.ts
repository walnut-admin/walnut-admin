import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import { describe, expect, it, vi } from 'vitest'
import {
  AUTH_OBSERVATION_THRESHOLD_DEFAULTS,
  evaluateObservationWindow,
  normalizeObservationThresholds,
  PolicyCenterObservationService,
} from '../policy-center.observation'

/**
 * auth.observation.thresholds 只读评估 facade：
 * - 观察窗口 / 到期提醒 / 晋升所需最小样本与拒绝率；
 * - Policy Center observe 候选不生效；enforce 应用；失败回落默认；
 * - 不写库、不自动晋升（只给 readiness 判定）。
 */
const NOW = new Date('2026-12-16T00:00:00.000Z')

describe('evaluateObservationWindow（纯函数）', () => {
  it('windowElapsed + 样本足够 + 拒绝率未超限 ⇒ promotionEligible', () => {
    const result = evaluateObservationWindow(
      {
        startedAt: '2026-11-01T00:00:00.000Z',
        now: NOW,
        samples: 120,
        denyRate: 0,
      },
      AUTH_OBSERVATION_THRESHOLD_DEFAULTS,
    )
    expect(result.windowElapsed).toBe(true)
    expect(result.expired).toBe(true)
    expect(result.promotionEligible).toBe(true)
    expect(result.reasons).toEqual(['eligible'])
  })

  it('窗口未到 / 样本不足 / 拒绝率超限分别给出原因', () => {
    const notElapsed = evaluateObservationWindow(
      {
        startedAt: '2026-11-20T00:00:00.000Z',
        now: NOW,
        samples: 10,
        denyRate: 0.5,
      },
      { windowDays: 30, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0.01 },
    )
    expect(notElapsed.promotionEligible).toBe(false)
    expect(notElapsed.expiresSoon).toBe(true)
    expect(notElapsed.reasons).toEqual(
      expect.arrayContaining(['window_not_elapsed', 'insufficient_samples', 'deny_rate_exceeded']),
    )
  })

  it('非法日期 / 负样本 / 越界拒绝率判 invalid_input，不通过', () => {
    const result = evaluateObservationWindow(
      { startedAt: 'not-a-date', samples: -1, denyRate: 2 },
      AUTH_OBSERVATION_THRESHOLD_DEFAULTS,
    )
    expect(result.promotionEligible).toBe(false)
    expect(result.reasons).toEqual(['invalid_input'])
  })

  it('阈值归一：越界 / 非整数回落默认，拒绝率限制在 0..1', () => {
    expect(
      normalizeObservationThresholds({
        windowDays: 0,
        expiryWarningDays: 999,
        minSamples: -1,
        allowDenyRate: 2,
      }),
    ).toEqual(AUTH_OBSERVATION_THRESHOLD_DEFAULTS)
    expect(
      normalizeObservationThresholds({
        windowDays: 14,
        expiryWarningDays: 3,
        minSamples: 50,
        allowDenyRate: 0.05,
      }),
    ).toEqual({ windowDays: 14, expiryWarningDays: 3, minSamples: 50, allowDenyRate: 0.05 })
  })
})

describe('policyCenterObservationService', () => {
  function runtimeReturning(decisionValue: unknown, mode: 'enforce' | 'observe') {
    const resolveRuntimePolicy = vi.fn(async (_key: string, options: { baseline: unknown }) => ({
      key: 'auth.observation.thresholds',
      value: mode === 'enforce' ? decisionValue : options.baseline,
      candidate: decisionValue,
      mode,
      configuredMode: mode,
      expired: false,
      source: 'policy-center',
      version: 1,
      readFailed: false,
      decision: mode === 'enforce' ? 'applied' : 'would_apply',
      reason: mode === 'enforce' ? 'enforce_applied' : 'observe_would_apply',
      changed: true,
      note: null,
    }))
    return { resolveRuntimePolicy } as unknown as IPolicyRuntimeResolver & {
      resolveRuntimePolicy: typeof resolveRuntimePolicy
    }
  }

  it('未注入运行时：使用默认阈值并可评估观察窗口', async () => {
    const service = new PolicyCenterObservationService()
    const resolution = await service.resolveThresholds()
    expect(resolution.thresholds).toEqual(AUTH_OBSERVATION_THRESHOLD_DEFAULTS)
    expect(resolution.decision.decision).toBe('default')

    const { expected } = await service.evaluate({
      startedAt: '2026-11-01T00:00:00.000Z',
      now: NOW,
      samples: 100,
      denyRate: 0,
    })
    expect(expected.promotionEligible).toBe(true)
  })

  it('enforce：应用候选观察阈值', async () => {
    const runtime = runtimeReturning(
      { windowDays: 14, expiryWarningDays: 3, minSamples: 20, allowDenyRate: 0.05 },
      'enforce',
    )
    const service = new PolicyCenterObservationService(runtime)
    const resolution = await service.resolveThresholds()
    expect(resolution.thresholds).toEqual({
      windowDays: 14,
      expiryWarningDays: 3,
      minSamples: 20,
      allowDenyRate: 0.05,
    })
    const { expected } = await service.evaluate({
      startedAt: '2026-12-01T00:00:00.000Z',
      now: NOW,
      samples: 25,
      denyRate: 0.01,
    })
    expect(expected.promotionEligible).toBe(true)
  })

  it('enforce 部分阈值对象：缺失字段用 descriptor 默认值补齐（minSamples 不是 0）', async () => {
    const runtime = runtimeReturning({ windowDays: 14 }, 'enforce')
    const service = new PolicyCenterObservationService(runtime)
    const resolution = await service.resolveThresholds()
    expect(resolution.thresholds).toEqual({
      windowDays: 14,
      expiryWarningDays: 7,
      minSamples: 100,
      allowDenyRate: 0,
    })
  })

  it('observe：候选阈值不生效（仍用默认 30/7/100/0），决策传到运行时记录', async () => {
    const runtime = runtimeReturning(
      { windowDays: 1, expiryWarningDays: 1, minSamples: 0, allowDenyRate: 1 },
      'observe',
    )
    const service = new PolicyCenterObservationService(runtime)
    const resolution = await service.resolveThresholds()

    expect(resolution.thresholds).toEqual(AUTH_OBSERVATION_THRESHOLD_DEFAULTS)
    expect(resolution.decision.mode).toBe('observe')
    expect(runtime.resolveRuntimePolicy).toHaveBeenCalledWith(
      'auth.observation.thresholds',
      expect.objectContaining({ baseline: AUTH_OBSERVATION_THRESHOLD_DEFAULTS }),
    )
    // 候选放宽（更易晋升）时 observe 仍使用基准阈值：样本 0 不通过
    const { expected } = await service.evaluate({
      startedAt: '2026-11-01T00:00:00.000Z',
      now: NOW,
      samples: 0,
      denyRate: 0,
    })
    expect(expected.promotionEligible).toBe(false)
    expect(expected.reasons).toContain('insufficient_samples')
  })
})
