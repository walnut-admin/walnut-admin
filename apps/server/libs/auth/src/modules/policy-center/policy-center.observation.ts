import type {
  IPolicyRuntimeDecision,
  IPolicyRuntimeResolver,
} from '@walnut-server/const/app/policy-runtime'
import { Inject, Injectable, Optional } from '@nestjs/common'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'

/**
 * `auth.observation.thresholds` 的读取 / 观察窗口评估 facade。
 *
 * 现状：仓内没有自动「观察期结束 → 晋升 enforce」的写路径（不引入
 * 自动改写策略模式，避免隐式安全语义变更）；本服务是只读评估面，供诊断 / 指标 /
 * runbook / simulate 使用。observe 模式下候选阈值只做预览，不改变当前生效阈值。
 * // LINK: apps/docs/src/zh-CN/content/plans/auth-config-policy-center-migration-plan.md
 */

export interface IAuthObservationThresholds {
  windowDays: number
  expiryWarningDays: number
  minSamples: number
  allowDenyRate: number
}

export const AUTH_OBSERVATION_THRESHOLD_DEFAULTS: Readonly<IAuthObservationThresholds> = {
  windowDays: 30,
  expiryWarningDays: 7,
  minSamples: 100,
  allowDenyRate: 0,
}

/** fail-closed 基准：与 descriptor failClosedValue 对齐（minSamples=0 不阻断人工判断） */
const OBSERVATION_FALLBACK: Readonly<IAuthObservationThresholds> = {
  windowDays: 30,
  expiryWarningDays: 7,
  minSamples: 0,
  allowDenyRate: 0,
}

function boundedInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback
  if (value < min || value > max) return fallback
  return value
}

function boundedRate(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  if (value < 0 || value > 1) return fallback
  return value
}

export function normalizeObservationThresholds(
  input: Partial<IAuthObservationThresholds> | null | undefined,
  fallback: IAuthObservationThresholds = AUTH_OBSERVATION_THRESHOLD_DEFAULTS,
): IAuthObservationThresholds {
  return {
    windowDays: boundedInt(input?.windowDays, 1, 365, fallback.windowDays),
    expiryWarningDays: boundedInt(input?.expiryWarningDays, 1, 90, fallback.expiryWarningDays),
    minSamples: boundedInt(input?.minSamples, 0, 1_000_000, fallback.minSamples),
    allowDenyRate: boundedRate(input?.allowDenyRate, fallback.allowDenyRate),
  }
}

export interface IObservationWindowInput {
  /** 观察期开始（ISO 或 Date） */
  startedAt: string | Date
  /** 计划到期（ISO 或 Date）；缺省 = startedAt + windowDays */
  expiresAt?: string | Date | null
  /** 评估时刻（默认 now；接受 Date / ISO 字符串） */
  now?: Date | string
  /** 已收集的观察样本数 */
  samples: number
  /** 观察期真实拒绝率（0..1） */
  denyRate: number
}

export type IObservationWindowReason =
  | 'eligible'
  | 'window_not_elapsed'
  | 'insufficient_samples'
  | 'deny_rate_exceeded'
  | 'invalid_input'

export interface IObservationWindowEvaluation {
  thresholds: IAuthObservationThresholds
  startedAt: string | null
  effectiveExpiresAt: string | null
  now: string
  windowElapsed: boolean
  expiresSoon: boolean
  expired: boolean
  samples: number
  denyRate: number
  promotionEligible: boolean
  reasons: IObservationWindowReason[]
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * 纯函数：评估一个观察窗口是否满足「到期 / 样本量 / 拒绝率」晋升前提。
 * 只读计算，不写库、不改模式；非法日期 / 负样本 / 越界拒绝率一律判不通过。
 */
export function evaluateObservationWindow(
  input: IObservationWindowInput,
  thresholds: IAuthObservationThresholds = AUTH_OBSERVATION_THRESHOLD_DEFAULTS,
): IObservationWindowEvaluation {
  const normalized = normalizeObservationThresholds(thresholds)
  const now = toDate(input.now) ?? new Date()
  const startedAt = toDate(input.startedAt)
  const explicitExpiresAt = toDate(input.expiresAt)
  const samples =
    typeof input.samples === 'number' && Number.isFinite(input.samples) && input.samples >= 0
      ? Math.trunc(input.samples)
      : -1
  const denyRate =
    typeof input.denyRate === 'number' &&
    Number.isFinite(input.denyRate) &&
    input.denyRate >= 0 &&
    input.denyRate <= 1
      ? input.denyRate
      : Number.NaN

  if (startedAt === null || samples < 0 || Number.isNaN(denyRate)) {
    return {
      thresholds: normalized,
      startedAt: startedAt?.toISOString() ?? null,
      effectiveExpiresAt: explicitExpiresAt?.toISOString() ?? null,
      now: now.toISOString(),
      windowElapsed: false,
      expiresSoon: false,
      expired: false,
      samples: samples < 0 ? 0 : samples,
      denyRate: Number.isNaN(denyRate) ? 0 : denyRate,
      promotionEligible: false,
      reasons: ['invalid_input'],
    }
  }

  const effectiveExpiresAt =
    explicitExpiresAt ?? new Date(startedAt.getTime() + normalized.windowDays * 86_400_000)
  const windowElapsed = now.getTime() >= effectiveExpiresAt.getTime()
  const remainingMs = effectiveExpiresAt.getTime() - now.getTime()
  const expiresSoon = !windowElapsed && remainingMs <= normalized.expiryWarningDays * 86_400_000
  const expired = remainingMs <= 0

  const reasons: IObservationWindowReason[] = []
  if (!windowElapsed) reasons.push('window_not_elapsed')
  if (samples < normalized.minSamples) reasons.push('insufficient_samples')
  if (denyRate > normalized.allowDenyRate) reasons.push('deny_rate_exceeded')

  return {
    thresholds: normalized,
    startedAt: startedAt.toISOString(),
    effectiveExpiresAt: effectiveExpiresAt.toISOString(),
    now: now.toISOString(),
    windowElapsed,
    expiresSoon,
    expired,
    samples,
    denyRate,
    promotionEligible: reasons.length === 0,
    reasons: reasons.length === 0 ? ['eligible'] : reasons,
  }
}

export interface IObservationThresholdsResolution {
  decision: IPolicyRuntimeDecision<IAuthObservationThresholds>
  thresholds: IAuthObservationThresholds
}

@Injectable()
export class PolicyCenterObservationService {
  constructor(
    @Optional()
    @Inject(WALNUT_ADMIN_POLICY_RUNTIME)
    private readonly policyRuntime?: IPolicyRuntimeResolver,
  ) {}

  /** 读取当前生效观察阈值（observe 候选不生效；失败回落代码默认） */
  async resolveThresholds(): Promise<IObservationThresholdsResolution> {
    if (this.policyRuntime === undefined) {
      const decision: IPolicyRuntimeDecision<IAuthObservationThresholds> = {
        key: 'auth.observation.thresholds',
        value: AUTH_OBSERVATION_THRESHOLD_DEFAULTS,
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
      }
      return { decision, thresholds: AUTH_OBSERVATION_THRESHOLD_DEFAULTS }
    }

    const decision = await this.policyRuntime.resolveRuntimePolicy<IAuthObservationThresholds>(
      'auth.observation.thresholds',
      {
        baseline: AUTH_OBSERVATION_THRESHOLD_DEFAULTS,
        // 候选阈值收紧晋升门槛（样本更多 / 拒绝率更严 / 窗口更长）视为 would_deny 预览
        // 收紧晋升门槛 = 需要更多样本 / 更低拒绝率 / 更长观察窗口
        wouldDeny: (candidate, baseline) =>
          candidate.minSamples > baseline.minSamples ||
          candidate.allowDenyRate < baseline.allowDenyRate ||
          candidate.windowDays > baseline.windowDays,
      },
    )
    return {
      decision,
      thresholds: normalizeObservationThresholds(
        decision.value,
        decision.decision === 'applied'
          ? OBSERVATION_FALLBACK
          : AUTH_OBSERVATION_THRESHOLD_DEFAULTS,
      ),
    }
  }

  /** 评估一个观察窗口（只读） */
  async evaluate(input: IObservationWindowInput): Promise<{
    expected: IObservationWindowEvaluation
    resolution: IObservationThresholdsResolution
  }> {
    const resolution = await this.resolveThresholds()
    return {
      resolution,
      expected: evaluateObservationWindow(input, resolution.thresholds),
    }
  }
}
