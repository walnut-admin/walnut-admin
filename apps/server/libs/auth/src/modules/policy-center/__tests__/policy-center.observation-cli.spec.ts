import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import { describe, expect, it, vi } from 'vitest'
import { PolicyCenterObservationService } from '../policy-center.observation'
import {
  evaluateObservationReport,
  formatObservationReport,
  formatObservationReportJson,
  observationInputOf,
  parseObservationReportArgv,
  serializeObservationReport,
} from '../policy-center.observation-cli'

const STARTED = '2026-11-01T00:00:00.000Z'
const THRESHOLDS = { windowDays: 30, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 }

function thresholdsResolution(overrides: Record<string, unknown> = {}) {
  return {
    decision: {
      key: 'auth.observation.thresholds',
      value: THRESHOLDS,
      candidate: null,
      mode: 'enforce',
      configuredMode: 'enforce',
      expired: false,
      source: 'default',
      version: 0,
      readFailed: false,
      decision: 'default',
      reason: 'no_candidate_default',
      changed: false,
      note: null,
      ...overrides,
    },
    thresholds: THRESHOLDS,
  } as never
}

describe('observation report CLI：参数解析（只读评估器）', () => {
  it('解析完整参数并归一 ISO 时间', () => {
    const options = parseObservationReportArgv([
      '--started-at',
      STARTED,
      '--expires-at',
      '2026-12-01T00:00:00Z',
      '--samples',
      '250',
      '--deny-rate',
      '0.02',
      '--json',
    ])

    expect(options).toMatchObject({
      help: false,
      json: true,
      startedAt: STARTED,
      expiresAt: '2026-12-01T00:00:00.000Z',
      samples: 250,
      denyRate: 0.02,
    })
    expect(observationInputOf(options)).toMatchObject({
      startedAt: STARTED,
      samples: 250,
      denyRate: 0.02,
    })
  })

  it('--help 不要求必填项', () => {
    expect(parseObservationReportArgv(['--help']).help).toBe(true)
  })

  it.each([
    [['--samples', '10', '--deny-rate', '0.1'], '--started-at'],
    [['--started-at', STARTED, '--deny-rate', '0.1'], '--samples'],
    [['--started-at', STARTED, '--samples', '10'], '--deny-rate'],
    [['--started-at', 'not-a-date', '--samples', '10', '--deny-rate', '0.1'], 'ISO'],
    [['--started-at', STARTED, '--samples', '-1', '--deny-rate', '0.1'], '非负整数'],
    [['--started-at', STARTED, '--samples', '1.5', '--deny-rate', '0.1'], '非负整数'],
    [['--started-at', STARTED, '--samples', '10', '--deny-rate', '2'], '0..1'],
    [['--started-at', STARTED, '--samples', '10', '--deny-rate', 'abc'], '0..1'],
    [['--bogus'], '不认识的参数'],
  ])('非法参数 %j → 抛错提到 %s', (argv, message) => {
    expect(() => parseObservationReportArgv(argv)).toThrow(message)
  })
})

describe('observation report CLI：只读报告输出（不自动晋升）', () => {
  it('窗口未到期 / 样本不足 → promotionEligible=false 且列原因；JSON 显式 readOnly / autoPromotion=false', () => {
    const options = parseObservationReportArgv([
      '--started-at',
      STARTED,
      '--now',
      '2026-11-10T00:00:00Z',
      '--samples',
      '10',
      '--deny-rate',
      '0',
    ])
    const result = evaluateObservationReport(observationInputOf(options), thresholdsResolution())

    expect(result.evaluation.promotionEligible).toBe(false)
    expect(result.evaluation.reasons).toEqual(['window_not_elapsed', 'insufficient_samples'])

    const human = formatObservationReport(result)
    expect(human).toContain('[AuthObservation] readOnly=true autoPromotion=false')
    expect(human).toContain('promotionEligible=false')
    expect(human).toContain('window_not_elapsed,insufficient_samples')
    expect(human).toContain('不自动晋升 enforce')

    const json = JSON.parse(formatObservationReportJson(result)) as Record<string, unknown>
    expect(json).toMatchObject({
      readOnly: true,
      autoPromotion: false,
      policyKey: 'auth.observation.thresholds',
      evaluation: expect.objectContaining({ promotionEligible: false }),
    })
    expect(serializeObservationReport(result)).toMatchObject({
      readOnly: true,
      autoPromotion: false,
    })
  })

  it('到期 + 样本足 + 拒绝率达标 → promotionEligible=true，但输出仍声明不自动晋升', () => {
    const options = parseObservationReportArgv([
      '--started-at',
      STARTED,
      '--now',
      '2026-12-05T00:00:00Z',
      '--samples',
      '500',
      '--deny-rate',
      '0',
    ])
    const result = evaluateObservationReport(observationInputOf(options), thresholdsResolution())

    expect(result.evaluation).toMatchObject({
      promotionEligible: true,
      reasons: ['eligible'],
      windowElapsed: true,
    })
    expect(formatObservationReport(result)).toContain('promotionEligible=true')
    expect(formatObservationReport(result)).toContain('不自动晋升 enforce')
  })

  it('使用 PolicyCenterObservationService 解析当前生效阈值（observe 候选不生效）', async () => {
    const runtime = {
      resolveRuntimePolicy: vi.fn(async (_key: string, options: { baseline: unknown }) => ({
        key: 'auth.observation.thresholds',
        value: options.baseline,
        candidate: { windowDays: 7, expiryWarningDays: 1, minSamples: 1, allowDenyRate: 0.5 },
        mode: 'observe',
        configuredMode: 'observe',
        expired: false,
        source: 'policy-center',
        version: 2,
        readFailed: false,
        decision: 'would_deny',
        reason: 'observe_would_deny',
        changed: false,
        note: null,
      })),
    } as unknown as IPolicyRuntimeResolver
    const service = new PolicyCenterObservationService(runtime)

    const resolution = await service.resolveThresholds()
    const result = evaluateObservationReport(
      {
        startedAt: STARTED,
        now: '2026-12-05T00:00:00Z',
        samples: 500,
        denyRate: 0,
      },
      resolution,
    )

    expect(result.evaluation.thresholds).toEqual(THRESHOLDS)
    expect(result.resolution.decision).toMatchObject({
      mode: 'observe',
      decision: 'would_deny',
      reason: 'observe_would_deny',
    })
    expect(result.evaluation.promotionEligible).toBe(true)
  })
})
