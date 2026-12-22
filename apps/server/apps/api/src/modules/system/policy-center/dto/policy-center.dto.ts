import {
  WalnutAdminDecoratorFieldAny,
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminDecoratorValidatorUuid } from '@walnut-server/decorators/validator'
import {
  CLIENT_POLICY_REASON_MAX_LENGTH,
  CLIENT_POLICY_REASON_MIN_LENGTH,
  PolicyCenterMode,
} from '@walnut/contract'

const REASON_MIN = CLIENT_POLICY_REASON_MIN_LENGTH
const REASON_MAX = CLIENT_POLICY_REASON_MAX_LENGTH

/** 目录响应（descriptors 结构由 contract 类型描述，wire 面用松散对象数组） */
export class PolicyCenterDTOCatalogResponse {
  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'catalog version' } })
  version: string

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'stable catalog hash' } })
  hash: string

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'policy family descriptors', type: 'array', items: {} },
  })
  descriptors: unknown[]
}

export class PolicyCenterDTOEffectiveResponse {
  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'catalog version' } })
  catalogVersion: string

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'catalog hash' } })
  catalogHash: string

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'any read failed (fail-closed)' },
  })
  readFailed: boolean

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'effective values / sources / versions', type: 'array', items: {} },
  })
  items: unknown[]
}

export class PolicyCenterDTORevisionView {
  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'revision id' } })
  id: string

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'revision kind' } })
  kind: string

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'policy key' } })
  policyKey: string

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'scope' } })
  scope: unknown

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'before snapshot' } })
  before: unknown

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'after snapshot' } })
  after: unknown

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'actor id' } })
  actorId: string | null

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'actor name' } })
  actorName: string | null

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'reason' } })
  reason: string

  @WalnutAdminDecoratorFieldEnum(() => PolicyCenterMode, {
    swaggerOptions: { title: 'mode' },
  })
  mode: string

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'effective at' } })
  effectiveAt: string

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'expires at' } })
  expiresAt: string | null

  @WalnutAdminDecoratorFieldNumber({ swaggerOptions: { title: 'version' } })
  version: number

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'created at' } })
  createdAt: string

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'diff summary' } })
  diff: unknown
}

export class PolicyCenterDTOModeView {
  @WalnutAdminDecoratorFieldString({ swaggerOptions: { title: 'policy key' } })
  policyKey: string

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'scope' } })
  scope: unknown

  @WalnutAdminDecoratorFieldEnum(() => PolicyCenterMode, {
    swaggerOptions: { title: 'configured mode' },
  })
  configuredMode: string

  @WalnutAdminDecoratorFieldEnum(() => PolicyCenterMode, {
    swaggerOptions: { title: 'effective mode' },
  })
  effectiveMode: string

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'expires at' } })
  expiresAt: string | null

  @WalnutAdminDecoratorFieldBoolean({ swaggerOptions: { title: 'observe expired' } })
  expired: boolean

  @WalnutAdminDecoratorFieldNumber({ swaggerOptions: { title: 'version' } })
  version: number

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'reason' } })
  reason: string | null

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'updated at' } })
  updatedAt: string | null
}

export class PolicyCenterDTORevisionListResponse {
  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'revisions', type: 'array', items: {} },
  })
  data: unknown[]

  @WalnutAdminDecoratorFieldNumber({ swaggerOptions: { title: 'total' } })
  total: number
}

export class PolicyCenterDTORevisionMutationResponse {
  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'new revision' } })
  revision: unknown

  /**
   * 值更新 / 回滚只回 `effective`，模式更新只回 `mode` —— 二选一，不是两个都必返
   * （service `IPolicyCenterRevisionViewResult`：`revision` 恒有，`effective?`/`mode?` 按操作
   * 类型出现）。`WalnutAdminDecoratorFieldAny` 没有 `validateOptions.optional` 分支（响应 DTO
   * 不跑 class-validator），可选性只能在 swagger 侧标 `required: false`，与 admin 复合类型
   * `PolicyCenterRevisionMutationResponse` 的 `effective?`/`mode?` 对齐。
   */
  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: {
      title: 'effective item (present on family update / rollback)',
      required: false,
    },
  })
  effective: unknown

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'mode view (present on mode update)', required: false },
  })
  mode: unknown
}

export class PolicyCenterDTOExceptionsResponse {
  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'time-bound exception entries', type: 'array', items: {} },
  })
  items: unknown[]

  @WalnutAdminDecoratorFieldNumber({ swaggerOptions: { title: 'expired count' } })
  expiredCount: number

  @WalnutAdminDecoratorFieldNumber({ swaggerOptions: { title: 'active count' } })
  activeCount: number
}

export class PolicyCenterDTOSimulationResponse {
  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'simulation summary' } })
  summary: unknown

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'per-sample before/after', type: 'array', items: {} },
  })
  samples: unknown[]

  @WalnutAdminDecoratorFieldString({
    isArray: true,
    swaggerOptions: { title: 'validation errors' },
  })
  validationErrors: string[]
}

/** 策略族值更新（仅 registry 中 editable 的族；不变量/端策略走专用端点） */
export class PolicyCenterDTOFamilyUpdateRequest {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 128, pattern: /\S/ },
    swaggerOptions: { title: 'policy family key' },
  })
  key: string

  @WalnutAdminDecoratorFieldAny({ swaggerOptions: { title: 'next value (schema validated)' } })
  value: unknown

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { int: true, min: 0 },
    swaggerOptions: { title: 'expected current version (0 = no stored row)' },
  })
  expectedVersion: number

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: REASON_MIN, maxLen: REASON_MAX, pattern: /\S/ },
    swaggerOptions: { title: 'why this policy changes' },
  })
  reason: string
}

/** observe / enforce 模式更新 */
export class PolicyCenterDTOModeUpdateRequest {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 128, pattern: /\S/ },
    swaggerOptions: { title: 'policy family key' },
  })
  policyKey: string

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: {
      title: 'scope (auth.client-policy requires realm + clientType)',
      additionalProperties: true,
    },
  })
  scope: Record<string, unknown>

  @WalnutAdminDecoratorFieldEnum(() => PolicyCenterMode, {
    swaggerOptions: { title: 'desired mode' },
  })
  mode: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true, pattern: /\S/ },
    swaggerOptions: { title: 'observe expiry (ISO; required for observe)', nullable: true },
  })
  expiresAt: string | null

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { int: true, min: 0 },
    swaggerOptions: { title: 'expected current mode version (0 = absent)' },
  })
  expectedVersion: number

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: REASON_MIN, maxLen: REASON_MAX, pattern: /\S/ },
    swaggerOptions: { title: 'why this mode changes' },
  })
  reason: string
}

/** 回滚到 revision 记录的 before（默认，撤销该次变更）或 after 状态 */
export class PolicyCenterDTORollbackRequest {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, pattern: /\S/ },
    swaggerOptions: { title: 'revision id to roll back' },
  })
  @WalnutAdminDecoratorValidatorUuid()
  revisionId: string

  @WalnutAdminDecoratorFieldEnum(() => ({ BEFORE: 'before', AFTER: 'after' }), {
    validateOptions: { optional: true },
    swaggerOptions: { title: 'target state (default before = undo)' },
  })
  target: 'before' | 'after'

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { int: true, min: 0 },
    swaggerOptions: { title: 'expected current version' },
  })
  expectedVersion: number

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: REASON_MIN, maxLen: REASON_MAX, pattern: /\S/ },
    swaggerOptions: { title: 'why this rollback' },
  })
  reason: string
}

/**
 * simulate / dry-run：草稿策略 + 事实样本 / 矩阵（不写库、不改缓存）。
 *
 * 全部字段可选：`matrix` 缺省 true；各样本数组缺省 = 不评估该段；`observation` 缺省 = 无窗口事实。
 * 数组 / `observation` 走 `FieldAny`（没有 `validateOptions.optional` 分支、运行时不校验），
 * 可选性只能在 swagger 侧以 `required: false` 表达 —— 否则 schema 说 8 个必填、admin 与
 * controller 实际都可省略（G3 漂移）。
 */
export class PolicyCenterDTOSimulateRequest {
  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'enumerate full matrix (default true)', default: true },
  })
  matrix: boolean

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: {
      title: 'draft client policy patches: { realm, clientType, patch }[]',
      type: 'array',
      items: {},
      required: false,
    },
  })
  clientPolicies: unknown[]

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: {
      title: 'draft app setting / family values: { key, value }[]',
      type: 'array',
      items: {},
      required: false,
    },
  })
  appSettings: unknown[]

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'login entry samples', type: 'array', items: {}, required: false },
  })
  loginEntries: unknown[]

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'registration samples', type: 'array', items: {}, required: false },
  })
  registrations: unknown[]

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'obligation samples', type: 'array', items: {}, required: false },
  })
  obligations: unknown[]

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'MFA samples', type: 'array', items: {}, required: false },
  })
  mfa: unknown[]

  @WalnutAdminDecoratorFieldAny({
    swaggerOptions: { title: 'QR confirmation samples', type: 'array', items: {}, required: false },
  })
  qrConfirmations: unknown[]

  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'include capabilities view comparison', default: false },
  })
  capabilities: boolean

  @WalnutAdminDecoratorFieldAny({
    validateOptions: { optional: true },
    swaggerOptions: {
      title: 'observation window facts (read-only evaluation)',
      required: false,
    },
  })
  observation: unknown
}
