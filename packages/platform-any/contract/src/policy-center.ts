import type { IWalnutAdminClientType, IWalnutAdminRealm } from './auth-policy'

/**
 * 内部有类型策略中心（ADR 0045 Phase 0）的跨端 wire 词汇与只读目录类型。
 * 只描述目录元数据 / 有效值 / revision / 仿真 / 例外视图的形状；求值与校验仍在 server。
 */

/** 四类边界（ADR 0045 Decision 1） */
export const PolicyCenterBoundaryClass = {
  INVARIANT: 'invariant',
  BOUNDED_TUNABLE: 'bounded-tunable',
  TIME_BOUND_EXCEPTION: 'time-bound-exception',
  BOOTSTRAP_KILL_SWITCH: 'bootstrap-kill-switch',
} as const

export type IWalnutAdminPolicyCenterBoundaryClass =
  (typeof PolicyCenterBoundaryClass)[keyof typeof PolicyCenterBoundaryClass]

/** 策略族/规则模式：observe 只观测不拒绝；不变量/安全下限恒 enforce */
export const PolicyCenterMode = {
  ENFORCE: 'enforce',
  OBSERVE: 'observe',
} as const

export type IWalnutAdminPolicyCenterMode = (typeof PolicyCenterMode)[keyof typeof PolicyCenterMode]

/**
 * 策略族的 observe 语义（显式声明，避免安全族被误配成 observe）：
 * - `preview`：仅非安全运行时调参（保留期 / 风险阈值 / 观察窗口 / 会话运行期 / 事件总线）；
 *   observe 期间候选值只做 would_apply / would_deny 观测与日志，**绝不生效**，使用 fail-closed 基准值；
 * - `enforce-only`：安全拒绝路径 / 不变量 / 应急开关，恒 enforce，更新 observe 被拒绝。
 */
export const PolicyCenterObserveStrategy = {
  PREVIEW: 'preview',
  ENFORCE_ONLY: 'enforce-only',
} as const

export type IWalnutAdminPolicyCenterObserveStrategy =
  (typeof PolicyCenterObserveStrategy)[keyof typeof PolicyCenterObserveStrategy]

/** 有效值来源（有效值来源与本仓既有 ClientPolicySource 区分，避免混淆） */
export const PolicyCenterValueSource = {
  CLIENT_POLICY: 'client-policy',
  POLICY_CENTER: 'policy-center',
  LEGACY_APP_SETTING: 'legacy-app-setting',
  CONTRACT: 'contract',
  ENV: 'env',
  DEFAULT: 'default',
  INVALID: 'invalid',
  READ_FAILED: 'read-failed',
} as const

export type IWalnutAdminPolicyCenterValueSource =
  (typeof PolicyCenterValueSource)[keyof typeof PolicyCenterValueSource]

/** revision 类型 */
export const PolicyCenterRevisionKind = {
  CLIENT_POLICY: 'client-policy',
  FAMILY_VALUE: 'family-value',
  MODE: 'mode',
} as const

export type IWalnutAdminPolicyCenterRevisionKind =
  (typeof PolicyCenterRevisionKind)[keyof typeof PolicyCenterRevisionKind]

/** 策略族作用域维度 */
export interface IWalnutAdminPolicyCenterScope {
  realm?: IWalnutAdminRealm
  clientType?: IWalnutAdminClientType
  [key: string]: unknown
}

/** 单个策略族描述符（目录静态元数据） */
export interface IWalnutAdminPolicyCenterDescriptor {
  key: string
  group: string
  boundaryClass: IWalnutAdminPolicyCenterBoundaryClass
  scopeDimensions: readonly string[]
  valueType: string
  schema: Record<string, unknown>
  constraints: Record<string, unknown>
  defaultValue: unknown
  /** 有效值优先级（从高到低） */
  priority: readonly string[]
  owner: string
  consumers: readonly string[]
  editable: boolean
  source: string
  /** 是否允许 observe（兼容字段；等价于 observeStrategy === 'preview'） */
  observeAllowed: boolean
  /** 显式 observe 语义：preview = 仅预览不生效；enforce-only = 恒 enforce */
  observeStrategy: IWalnutAdminPolicyCenterObserveStrategy
  description: string
}

/** 策略目录（含稳定版本/哈希，便于审计） */
export interface IWalnutAdminPolicyCenterCatalog {
  version: string
  hash: string
  descriptors: readonly IWalnutAdminPolicyCenterDescriptor[]
}

/** 统一有效值项：value/source/version/readFailed 四件套 + 模式/到期 */
export interface IWalnutAdminPolicyCenterEffectiveItem {
  key: string
  scope: IWalnutAdminPolicyCenterScope
  value: unknown
  source: IWalnutAdminPolicyCenterValueSource
  version: number
  readFailed: boolean
  updatedAt: string | null
  valueHash: string | null
  mode: IWalnutAdminPolicyCenterMode
  configuredMode: IWalnutAdminPolicyCenterMode
  modeExpiresAt: string | null
  modeExpired: boolean
  note: string | null
}

export interface IWalnutAdminPolicyCenterEffectiveResponse {
  catalogVersion: string
  catalogHash: string
  readFailed: boolean
  items: readonly IWalnutAdminPolicyCenterEffectiveItem[]
}

/** append-only revision（策略键 / 作用域 / before / after / actor / reason / mode ...） */
export interface IWalnutAdminPolicyRevision {
  id: string
  kind: IWalnutAdminPolicyCenterRevisionKind
  policyKey: string
  scope: Record<string, unknown>
  before: unknown
  after: unknown
  actorId: string | null
  actorName: string | null
  reason: string
  mode: IWalnutAdminPolicyCenterMode
  effectiveAt: string
  expiresAt: string | null
  version: number
  createdAt: string
}

export interface IWalnutAdminPolicyRevisionDiff {
  changedFields: string[]
  addedFields: string[]
  removedFields: string[]
}

export interface IWalnutAdminPolicyRevisionView extends IWalnutAdminPolicyRevision {
  diff: IWalnutAdminPolicyRevisionDiff
}

export interface IWalnutAdminPolicyRevisionListResponse {
  data: IWalnutAdminPolicyRevisionView[]
  total: number
}

/** 模式视图（configured vs effective；过期 observe 自动视作 enforce） */
export interface IWalnutAdminPolicyModeView {
  policyKey: string
  scope: Record<string, unknown>
  configuredMode: IWalnutAdminPolicyCenterMode
  effectiveMode: IWalnutAdminPolicyCenterMode
  expiresAt: string | null
  expired: boolean
  version: number
  reason: string | null
  updatedAt: string | null
}

/** 限时例外只读视图（准入 override / 风控敏感度等登记） */
export interface IWalnutAdminPolicyExceptionItem {
  kind: string
  id: string
  owner: string
  reason: string
  expiresAt: string | null
  active: boolean
  expired: boolean
  details: Record<string, unknown>
}

export interface IWalnutAdminPolicyExceptionResponse {
  items: IWalnutAdminPolicyExceptionItem[]
  expiredCount: number
  activeCount: number
}

/** 仿真/干跑输出（不写库、不改缓存） */
export interface IWalnutAdminPolicySimulationSample {
  id: string
  kind: string
  input: Record<string, unknown>
  before: unknown
  after: unknown
  changed: boolean
  policyKey: string | null
  policyVersion: string | null
  mode: IWalnutAdminPolicyCenterMode | null
}

export interface IWalnutAdminPolicySimulationSummary {
  total: number
  changed: number
  allowedBefore: number
  allowedAfter: number
  deniedDelta: number
}

export interface IWalnutAdminPolicySimulationResponse {
  summary: IWalnutAdminPolicySimulationSummary
  samples: IWalnutAdminPolicySimulationSample[]
  validationErrors: string[]
}
