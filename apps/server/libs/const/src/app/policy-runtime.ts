/**
 * Policy Center 运行时消费端口与纯决策 helper。
 * 低层 lib 不能反向 import auth，因此把窄接口 + 注入 token 放在最低层 const。
 * 安全语义：只允许非安全运行期调参族 observe；observe 绝不应用候选值（只记
 * would_apply / would_deny），enforce 才应用；失败 / 非法 / 缺失回落基准值。
 * // LINK: apps/docs/src/zh-CN/content/plans/backend-env-config-governance-plan.md
 */

/** 允许通过运行时预览/应用接口消费的策略族（全部 non-security operational tunables） */
export const AUTH_POLICY_RUNTIME_KEYS = [
  'auth.cleanup.retention',
  'auth.observation.thresholds',
  'auth.risk.thresholds',
  'auth.session.runtime',
  'auth.event-bus.tunables',
] as const

export type IAuthPolicyRuntimeKey = (typeof AUTH_POLICY_RUNTIME_KEYS)[number]

export const AUTH_POLICY_RUNTIME_KEY_SET: ReadonlySet<string> = new Set(AUTH_POLICY_RUNTIME_KEYS)

export const AUTH_POLICY_RUNTIME_DECISIONS = [
  'applied',
  'would_apply',
  'would_deny',
  'default',
  'fallback',
] as const

export type IAuthPolicyRuntimeDecisionKind = (typeof AUTH_POLICY_RUNTIME_DECISIONS)[number]

export const AUTH_POLICY_RUNTIME_REASONS = [
  'enforce_applied',
  'enforce_after_expired_observe',
  'observe_would_apply',
  'observe_would_deny',
  'observe_no_candidate',
  'no_candidate_default',
  'read_failed_fallback',
  'invalid_fallback',
  'key_not_preview_eligible',
] as const

export type IAuthPolicyRuntimeReason = (typeof AUTH_POLICY_RUNTIME_REASONS)[number]

export type IAuthPolicyRuntimeMode = 'enforce' | 'observe'

/** Policy Center 有效值读取结果（由 auth 侧实现返回；不暴露任何用户数据 / 秘密） */
export interface IPolicyRuntimeResolution {
  key: string
  configuredMode: IAuthPolicyRuntimeMode
  effectiveMode: IAuthPolicyRuntimeMode
  expired: boolean
  source: string
  version: number
  readFailed: boolean
  invalid: boolean
  /** 策略族描述符是否允许 preview observe（安全族恒 false） */
  previewAllowed: boolean
  /** 存储的候选值（缺失 / 读取失败 / 非法时为 null） */
  candidateValue: unknown
  note: string | null
}

export interface IPolicyRuntimeResolveOptions<T> {
  /** 代码 / 契约默认值（fail-closed 基准；observe / 读取失败时使用） */
  baseline: T
  /**
   * 可选预览判定：observe 下候选值是否会让某项安全 / 业务决策变成拒绝。
   * 只用于标记 would_deny，不改变返回的 value（仍是 baseline）。
   */
  wouldDeny?: (candidate: T, baseline: T) => boolean
}

export interface IPolicyRuntimeDecision<T> {
  key: string
  /** 实际应采用的值：enforce 时是候选值，observe / 失败时是 baseline */
  value: T
  /** 候选值（仅用于观测 / 日志；不在 observe 下生效） */
  candidate: T | null
  mode: IAuthPolicyRuntimeMode
  configuredMode: IAuthPolicyRuntimeMode
  expired: boolean
  source: string
  version: number
  readFailed: boolean
  decision: IAuthPolicyRuntimeDecisionKind
  reason: IAuthPolicyRuntimeReason
  /** 候选值与基准值是否不同（enforce 时值已切换；observe 仅表示 would-change） */
  changed: boolean
  note: string | null
}

export interface IPolicyRuntimeResolver {
  resolveRuntimePolicy: <T>(
    key: string,
    options: IPolicyRuntimeResolveOptions<T>,
  ) => Promise<IPolicyRuntimeDecision<T>>
}

export const WALNUT_ADMIN_POLICY_RUNTIME = Symbol('WALNUT_ADMIN_POLICY_RUNTIME')

function stableValueString(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableValueString).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableValueString(record[key])}`)
    .join(',')}}`
}

export function policyRuntimeValuesEqual(a: unknown, b: unknown): boolean {
  return stableValueString(a) === stableValueString(b)
}

/**
 * 纯决策函数：把 Policy Center 解析结果转成「最终采用值 + 决策/原因」。
 * 不抛错、不读 env、不含任何外部状态；所有 fail-closed 分支都返回 baseline。
 */
export function decidePolicyRuntimeValue<T>(
  resolution: IPolicyRuntimeResolution,
  options: IPolicyRuntimeResolveOptions<T>,
): IPolicyRuntimeDecision<T> {
  const baseline = options.baseline
  const candidate =
    resolution.candidateValue === null || resolution.candidateValue === undefined
      ? null
      : (resolution.candidateValue as T)

  const base = {
    key: resolution.key,
    mode: resolution.effectiveMode,
    configuredMode: resolution.configuredMode,
    expired: resolution.expired,
    source: resolution.source,
    version: resolution.version,
    readFailed: resolution.readFailed,
    note: resolution.note,
  }

  if (resolution.readFailed) {
    return {
      ...base,
      value: baseline,
      candidate: null,
      decision: 'fallback',
      reason: 'read_failed_fallback',
      changed: false,
    }
  }

  if (resolution.invalid) {
    return {
      ...base,
      value: baseline,
      candidate: null,
      decision: 'fallback',
      reason: 'invalid_fallback',
      changed: false,
    }
  }

  if (!AUTH_POLICY_RUNTIME_KEY_SET.has(resolution.key) || !resolution.previewAllowed) {
    return {
      ...base,
      // 安全族 / 未登记族绝不应用存储值；即使调用方误接也不会放宽任何判定
      value: baseline,
      candidate: null,
      decision: 'fallback',
      reason: 'key_not_preview_eligible',
      changed: false,
    }
  }

  if (resolution.effectiveMode === 'enforce') {
    if (candidate === null) {
      return {
        ...base,
        value: baseline,
        candidate: null,
        decision: 'default',
        reason: 'no_candidate_default',
        changed: false,
      }
    }
    return {
      ...base,
      value: candidate,
      candidate,
      decision: 'applied',
      reason: resolution.expired ? 'enforce_after_expired_observe' : 'enforce_applied',
      changed: !policyRuntimeValuesEqual(candidate, baseline),
    }
  }

  // observe（仅 preview 族可达）：候选值不生效，只记录 would_apply / would_deny
  if (candidate === null) {
    return {
      ...base,
      value: baseline,
      candidate: null,
      decision: 'default',
      reason: 'observe_no_candidate',
      changed: false,
    }
  }

  const wouldDeny = options.wouldDeny?.(candidate, baseline) === true
  return {
    ...base,
    value: baseline,
    candidate,
    decision: wouldDeny ? 'would_deny' : 'would_apply',
    reason: wouldDeny ? 'observe_would_deny' : 'observe_would_apply',
    changed: !policyRuntimeValuesEqual(candidate, baseline),
  }
}

/** 运行时读失败时的保守解析结果（调用方 / 测试可直接构造） */
export function fallbackPolicyRuntimeResolution(
  key: string,
  reason: 'read_failed' | 'unknown_key' | 'not_preview' = 'read_failed',
): IPolicyRuntimeResolution {
  return {
    key,
    configuredMode: 'enforce',
    effectiveMode: 'enforce',
    expired: false,
    source: reason === 'read_failed' ? 'read-failed' : 'default',
    version: 0,
    readFailed: reason === 'read_failed',
    invalid: false,
    previewAllowed: reason !== 'not_preview' && reason !== 'unknown_key',
    candidateValue: null,
    note: reason,
  }
}
