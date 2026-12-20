/**
 * `@walnut/request` 的共享类型面。
 *
 * 本文件只含类型；运行期值都在各自模块（code-policy / request-state / endpoints / runtime / axios）。
 * 设计口径见本轮报告 `business-layer-design.md`（§3 / §4 / §5）。
 */
import type { SessionEndReason } from '@walnut/contract'

export type { SessionEndReason } from '@walnut/contract'

/** 端 profile：目前只是策略/遥测的标签；码表统一，端差异走 `codeOverrides` / `endpoints`。 */
export type RequestProfile = string

/** 每类自愈的独立预算键。每个请求每个 kind 默认最多 1 次（可被 `policy.retry` 归零）。 */
export type RetryKind =
  | 'refresh'
  | 'sign'
  | 'sessionKey'
  | 'resign'
  | 'signVersionFallback'
  | 'cap'
  | 'stepUp'
  | 'deviceReset'
  | 'crypto'
  | 'duplicateAuth'

export type SessionStatus = 'anonymous' | 'restoring' | 'authenticated'

/** 无密快照（可进 UI / 日志 / 事件；不要塞 AT/RT）。 */
export interface SessionSnapshot {
  readonly status: SessionStatus
  readonly version: number
  readonly session: {
    readonly userName: string
    readonly userId: string | null
    readonly realm: string | null
    readonly clientType: string
    readonly sid: string | null
    readonly mfaVerified: boolean
    readonly accessTokenExpiresAt?: number | null
  } | null
  readonly deviceId?: string | null
  readonly signMaterialExpiresAt?: number | null
  readonly storageDegraded?: boolean
}

/** 含密凭据：仅请求适配器/刷新传输可读；禁止进日志、telemetry、error、tags。 */
export interface SessionCredentials {
  readonly accessToken: string
  readonly refreshToken: string
  readonly deviceId: string | null
  readonly version: number
}

/**
 * 会话端口（形状真源在业务层，`@walnut/auth-sdk` 结构实现；首版由端适配器桥接旧 store）。
 * `refresh` / `ensureSignMaterial` / `clearSession` 的单飞由实现拥有。
 */
export interface SessionPort {
  getSnapshot: () => SessionSnapshot
  getCredentials: () => SessionCredentials
  /** 刷新 AT（+ 轮换 RT）；40102-rotate 由原语内部重试一次；失败抛带 `{ code, meta }` 的错误。 */
  refresh: () => Promise<unknown>
  ensureSignMaterial: (force?: boolean) => Promise<unknown>
  invalidateSignMaterial: () => Promise<void>
  /** 只清本地（不做 HTTP、不导航）；revoke / onSessionExpired 由业务层协调。 */
  clearSession: (reason?: SessionEndReason) => Promise<void>
  subscribe?: (listener: (event: unknown) => void) => () => void
}

/** 请求元数据（挂在 axios config 的 `_walnut` 命名空间；不覆盖 `@walnut/http` 的机制字段）。 */
export interface RequestPolicy {
  auth?: 'auto' | 'none'
  sign?: 'auto' | 'none'
  notify?: 'auto' | 'none'
  retry?: Partial<Record<RetryKind, 0 | 1>>
  heal?: Partial<
    Record<
      | 'duplicateAuth'
      | 'deviceReset'
      | 'cap'
      | 'stepUp'
      | 'crypto'
      | 'refresh'
      | 'sign'
      | 'sessionKey'
      | 'resign'
      | 'signVersionFallback',
      boolean
    >
  >
  response?: 'envelope' | 'raw'
  tags?: readonly string[]
  /**
   * 内部逃生口：`'none'` 时该请求的终态/重复认证错误不再触发 endSession。
   * 只给 endSession 自己的 revoke 传输用（避免 revoke → 40102 → endSession 的自等待）。
   */
  endSession?: 'auto' | 'none'
}

/** 每次尝试的请求状态（不可变克隆；attempts 由 `spendRetry` 生成新对象）。 */
export interface RequestState {
  readonly attempts: Readonly<Partial<Record<RetryKind, number>>>
  /** 本次实际发出的 AT（每次 prepare 更新；stale 守卫比对用）。 */
  readonly sentAccessToken: string | null
  readonly sentSessionVersion: number | null
  /**
   * 本次实际发出的签名协议版本：`'3'` = v3（`sk1-`）或 v3-pre（`pk1-`）；`'2'` = v2；
   * 缺省 = 未签名 / 无密钥空签。用于把「v3 请求收到 40112（旧服务端不识别 v3）」与
   * 「v2 请求收到 40112（签名错误）」区分开（V3R-06）；每次 prepare 按本次 signer 返回重算。
   */
  readonly sentSignVersion?: '2' | '3'
  /**
   * 40119 step-up 成功后拿到的一次性票据（`X-Sign-Ticket`）。只存活于本次请求的重放：
   * 重放 prepare 把它写进请求头（在签名之前），目标高敏守卫消费即焚；不落持久存储、不写日志。
   */
  readonly sensitiveTicket?: string
  /** admin：本次 body 是否已加密（已加密的重放不重复加密）。 */
  encrypted?: boolean
  /** admin：明文（40011 恢复后下一轮重新加密 / 普通重放来源）。 */
  plainBody?: unknown
  readonly maxTotalAttempts?: number
}

/** axios `_walnut` 字段（由 `./axios` 做模块增强声明）。 */
export interface WalnutRequestOptions {
  policy?: RequestPolicy
  state?: RequestState
}

export type EndpointFlag = 'auto' | 'none'

/** 端点策略：比请求级元数据优先（默认表由 `@walnut/contract` 路由常量生成）。 */
export interface EndpointPolicy {
  auth?: EndpointFlag
  sign?: EndpointFlag
  refresh?: EndpointFlag
  signRetry?: EndpointFlag
  capRetry?: EndpointFlag
  stepUpRetry?: EndpointFlag
  deviceResetRetry?: EndpointFlag
  duplicateAuthHeal?: EndpointFlag
  refreshTokenHeader?: boolean
  capTokenHeader?: boolean
  response?: 'envelope' | 'raw'
  /**
   * 会话生命周期请求（refresh / signout / signKey）：
   * 未显式声明的字段按「不自动 refresh/sign 重放/heal、不自动 notify」收紧（防递归 / 防死结）。
   */
  sessionLifecycle?: boolean
  /** 未处理错误是否静默（不 notify）。默认随 sessionLifecycle。 */
  silent?: boolean
  /** 内部：终态/重复认证错误不进入 endSession（供 revoke 传输使用）。 */
  endSession?: EndpointFlag
}

export interface EndpointRule {
  path: string
  method?: string | readonly string[]
  policy: Partial<EndpointPolicy>
}

export type CodeClass =
  | 'success'
  | 'business'
  /** 40000-40003 / 40099：请求参数、资源冲突、并发版本过期、通用数据错误。 */
  | 'request-invalid'
  /** 40050-40066：扫码 / 本机一键登录的 login-intent 流程码（由登录页状态机承接）。 */
  | 'login-intent'
  /** 40400-40402：资源 / 数据 / 路由不存在。 */
  | 'not-found'
  /** 50000-50003：服务端内部错误（数据库 / 缓存 / MQ 细分）。 */
  | 'server-error'
  /** 50300-50303：服务不可用（端点 / 依赖 / 维护）。 */
  | 'service-unavailable'
  /** 40800 / 50400：请求或网关超时。 */
  | 'timeout'
  | 'auth-refresh'
  | 'auth-signature'
  | 'auth-refresh-race'
  | 'auth-session-terminal'
  | 'auth-duplicate'
  | 'capability-denied'
  | 'captcha'
  | 'step-up'
  | 'mfa-required'
  | 'mfa-verify-failed'
  | 'account-locked'
  | 'forbidden'
  | 'device-reset'
  | 'crypto-stale'
  | 'rate-limited'
  | 'http'
  | 'transport'
  | 'canceled'

export type CodeAction =
  | 'success'
  | 'business'
  | 'refresh'
  | 'sign'
  | 'sessionKey'
  | 'resign'
  | 'signVersionFallback'
  | 'refreshRace'
  | 'cap'
  | 'stepUp'
  | 'deviceReset'
  | 'crypto'
  | 'duplicateAuth'
  | 'terminal'
  | 'mfaRequired'
  | 'mfaVerifyFailed'
  | 'accountLocked'
  | 'forbidden'
  | 'capability'
  | 'rateLimited'

export type ForbiddenReason =
  | 'noPermission'
  | 'noRole'
  | 'forbidden'
  | 'capjsTokenInvalid'
  | 'notAllowed'
  | 'os'
  | 'browser'
  | 'ip'
  | 'userAgent'
  | 'device'
  | 'deviceLocked'
  | 'deviceBanned'
  | 'suspiciousRequest'
  | 'blackListPath'
  | 'riskTooHigh'
  | 'riskUnavailable'
  | 'tooManyRequests'
  | 'rateLimited'

/** 码 → 动作的解析结果（canonical 表 + 端 override + meta 例外）。 */
export interface ResolvedCodePolicy {
  code: number
  class: CodeClass
  action: CodeAction
  source: 'builtin' | 'override' | 'http-status'
  endReason?: SessionEndReason
  revoke?: boolean
  invalidateSignMaterial?: boolean
  reason?: ForbiddenReason
  /** 抛给调用方的 `Error.message` 覆盖（保留 admin 旧文案 / 流程信号）。 */
  message?: string
  /** `never` = 该码不自动 toast（由端口做 UX）。 */
  notify?: 'auto' | 'never'
}

/** 端策略覆盖：命中的第一条（按数组顺序）生效；`when` 可按 meta 精确匹配。 */
export interface CodePolicyOverride {
  code: number
  when?: (context: { meta?: Record<string, unknown> }) => boolean
  class?: CodeClass
  action?: CodeAction
  endReason?: SessionEndReason
  revoke?: boolean
  invalidateSignMaterial?: boolean
  reason?: ForbiddenReason
  message?: string
  notify?: 'auto' | 'never'
}

export type ErrorKind =
  | 'business'
  | 'request-invalid'
  | 'login-intent'
  | 'not-found'
  | 'server-error'
  | 'service-unavailable'
  | 'timeout'
  | 'refresh'
  | 'signature'
  /** Sign v3 40125：会话 P-256 key 升级 / 登记后重签。 */
  | 'session-key'
  /** Sign v3 40129：服务端明确 v3 不可用，auto 客户端切回 v2。 */
  | 'sign-version'
  /** 高价值响应签名缺失 / 畸形 / 验签失败（fail-closed；不是请求签名，也不触发重签 / 清态）。 */
  | 'response-signature'
  | 'refresh-race'
  | 'session-terminal'
  | 'duplicate-auth'
  | 'capability'
  | 'captcha'
  | 'step-up'
  | 'mfa-required'
  | 'mfa-verify-failed'
  | 'account-locked'
  | 'forbidden'
  | 'device-reset'
  | 'crypto'
  | 'rate-limited'
  | 'http'
  | 'transport'
  | 'prepare'
  | 'stale-session'
  | 'canceled'

export interface NotifyInput {
  level: 'error' | 'warning'
  message: string
  code: number
  msg: string
  meta?: Record<string, unknown>
  requestId?: string
  kind: ErrorKind
  method?: string
  path?: string
  status?: number
}

export interface SessionExpiredEvent {
  reason: SessionEndReason
  code?: number
  msg?: string
  /**
   * 终态响应 / 刷新失败的 wire `meta`（未信任输入；如 40102 的 `revokeReason`）。
   * core 只透传不解释；端 adapter 用 `@walnut/error-presentation` 的 `describeSessionEndNotice` 映射文案。
   */
  meta?: Record<string, unknown>
}

export interface AuthFlowEvent {
  code: number
  msg?: string
  meta?: Record<string, unknown>
}

export interface ForbiddenEvent {
  reason: ForbiddenReason
  code: number
  msg: string
  meta?: Record<string, unknown>
}

export interface CapabilityDeniedEvent {
  code: number
  msg: string
  meta?: Record<string, unknown>
}

export interface TransportErrorEvent {
  kind: 'network' | 'timeout' | 'unknown'
  error: unknown
  message: string
  method?: string
  path?: string
}

export type BusinessEvent =
  | {
      type: 'request'
      phase: 'start' | 'success' | 'failure'
      method?: string
      path?: string
      code?: number
      status?: number
      kind?: ErrorKind
    }
  | {
      type: 'retry'
      kind: RetryKind
      code?: number
      attempt: number
      method?: string
      path?: string
    }
  | {
      type: 'session'
      phase: 'ended' | 'revoked' | 'refresh' | 'sign-invalidated'
      reason?: SessionEndReason
      code?: number
    }
  | { type: 'crypto'; phase: 'recovered' | 'failed'; code?: number }
  | {
      type: 'response-sign'
      phase: 'verified' | 'failed'
      /** 失败原因（不含 body / 密钥 / 签名）；verified 时缺省。 */
      reason?: string
      /** R2：错误壳验签（verify-if-present）带 `error`；成功响应不带该字段（保持旧事件形状）。 */
      scope?: 'error'
      method?: string
      path?: string
    }

/** 端口：typed effects（UI / 路由 / 通知 / 遥测全部走回调，core 不认识它们）。 */
export interface EffectPorts {
  notify?: (input: NotifyInput) => void | Promise<void>
  onSessionExpired?: (input: SessionExpiredEvent) => void | Promise<void>
  onMfaRequired?: (input: AuthFlowEvent) => void | Promise<void>
  onMfaVerifyFailed?: (input: AuthFlowEvent) => void | Promise<void>
  onAccountLocked?: (input: AuthFlowEvent) => void | Promise<void>
  /** 返回 true 表示端已处理（已路由/已展示），runtime 不再自动 notify。 */
  onForbidden?: (input: ForbiddenEvent) => boolean | void | Promise<boolean | void>
  onCapabilityDenied?: (input: CapabilityDeniedEvent) => void | Promise<void>
  onTransportError?: (input: TransportErrorEvent) => void | Promise<void>
  telemetry?: (event: BusinessEvent) => void
}

/** 请求草稿：transport 无关的 wire 形态（axios / fetch 适配器都从自己的 config 构造它）。 */
export interface RequestDraft {
  method: string
  /** 原始 url（可能自带 query，如 `/x?y=1`） */
  url: string
  /** 去掉 query 的 path（端点策略匹配用） */
  path: string
  /** url 自带的 query（不含 `params` 序列化结果） */
  query?: string
  params?: Record<string, unknown>
  data?: unknown
  /**
   * Sign v2：请求层按 `resolveSignV2WireBody` 归一后的**实际 wire body 文本**。
   * `null` = 无 body；`undefined` = 未归一（未签名请求 / 旧路径，adapter 走原序列化）。
   * 签名与发送必须用同一份字节（body hash 基于它），adapter 不再二次 JSON.stringify。
   */
  wireBody?: string | null
  headers: Record<string, string>
  policy?: RequestPolicy
  /** adapter 的原始 config（opaque）：仅端口的 env/transforms 读取，core 不解释。 */
  source?: unknown
}

export interface RequestEnvPort {
  readonly profile: RequestProfile
  readonly clientType?: string
  /** bearer = 写 Authorization；cookie = 浏览器 cookie（不写 Authorization）。 */
  readonly authTransport?: 'bearer' | 'cookie'
  language?: () => string
  fingerprint?: () => string
  /** 与 wire 字节一致的 query 序列化（admin: AxiosQsParamsSerializer）。 */
  serializeQuery?: (params: Record<string, unknown>) => string
  /** 签名前必须先写入的请求头（client-type / language / fingerprint 等）。 */
  requestHeaders?: (draft: RequestDraft) => Record<string, string> | Promise<Record<string, string>>
  /** 发送前宿主守卫（抛错 → 准备失败，不发送）。 */
  assertRequestAllowed?: (req: { method: string; path: string }) => void
  tags?: readonly string[]
}

export interface SignerInput {
  method: string
  url: string
  path: string
  query?: string
  params?: Record<string, unknown>
  body?: unknown
  /** Sign v2：已归一的实际 wire body 文本（`null` = 无 body；`undefined` = 旧路径未归一）。 */
  wireBody?: string | null
  headers: Record<string, string>
  material: unknown
  now: number
}

export interface SignerPort {
  /** 返回要合并的签名头；admin 无 AES key 时返回空字符串 SIGN 头（保持旧 wire 形态）。 */
  sign: (input: SignerInput) => Promise<Record<string, string>> | Record<string, string>
}

export interface CapPort {
  getToken: () => string | null
  /** 40111/40116/40117：求解/交互后返回 true；false = 未解，按策略落错误。 */
  solve: (input: {
    code: number
    meta?: Record<string, unknown>
    usedToken: string | null
  }) => Promise<boolean>
}

export interface StepUpPort {
  /**
   * 40119 二次验证。返回 `true` 表示旧式「已验证、可重放」；返回 `{ ticket }` 表示服务端签发了
   * 一次性 step-up ticket（runtime 会带 `X-Sign-Ticket` 重放一次）。`false` / `null` = 取消或失败。
   */
  verify: (input: {
    meta?: Record<string, unknown>
    code: number
  }) => Promise<StepUpResult> | StepUpResult
}

/** 一次性高风险 step-up ticket（`POST /security/sensitive/verify` 的响应）。 */
export interface StepUpTicket {
  ticket: string
  expiresAt?: number
}

export type StepUpResult = boolean | StepUpTicket | null | undefined

export interface DeviceResetPort {
  reset: () => Promise<void>
}

/**
 * Sign v3（40125）：`sessionKey.ensure()`（challenge + PoP 登记，已有 active 则幂等）后重放重签。
 * 由组合根注入（`@walnut/session-key-sdk` 的 manager）；缺省 = 落错误。每次请求预算 1。
 */
export interface SessionKeyHealPort {
  ensure: () => Promise<unknown> | unknown
}

/**
 * Sign v3（40129）：仅 `SIGN_VERSION=auto` 时查 status 并切回 v2；返回 `true` 表示已切换可重放一次。
 * `force=2/3` 或 required 下必须返回 false（不得自动回退）。
 */
export interface SignVersionFallbackPort {
  /**
   * 40129（服务端明确 v3 不可用）或 v3/v3-pre 请求收到 40112（旧服务端不识别 v3，V3R-06）时调用。
   * 仅 auto 且确认非 required / accepts 2 时返回 true；force / required 返回 false。
   * `context.code` 让端区分两种来源（40112 时旧服务端可能没有 `/auth/session-key/status`）。
   */
  fallbackToV2: (context?: {
    code?: number
    meta?: Record<string, unknown>
  }) => Promise<boolean> | boolean
}

export interface CryptoRecoveryInput {
  /** 可变 state（重放用的那一份）；恢复明文并置 `encrypted = false`。 */
  state: RequestState
  error: import('./errors').BusinessRequestError
  method: string
  path: string
}

export interface RequestTransforms {
  /** 加密（admin body）：在签名之前调用；把明文保存到 state 供重放。 */
  beforeSign?: (draft: RequestDraft, state: RequestState) => Promise<void> | void
  /** 签名之后的遗留后处理（admin `_timestamp` 的 `t` 必须在签名之后补，避免签名原文漂移）。 */
  afterSign?: (draft: RequestDraft, state: RequestState) => Promise<void> | void
  /** 成功解包后：admin 字段解密，返回最终 data。 */
  afterSuccess?: (
    data: unknown,
    context: { method: string; path: string; state: RequestState; source?: unknown },
  ) => Promise<unknown> | unknown
  /** 40011/40012：恢复明文/失效密钥；返回 true 才重放（core 已扣 crypto 预算一次）。 */
  recoverCrypto?: (input: CryptoRecoveryInput) => Promise<boolean> | boolean
}

export interface BusinessRuntimeOptions {
  profile: RequestProfile
  session?: SessionPort
  env?: RequestEnvPort
  signer?: SignerPort
  transforms?: RequestTransforms
  cap?: CapPort
  stepUp?: StepUpPort
  deviceReset?: DeviceResetPort
  /** Sign v3 40125 端口；缺省 → 不自动 ensure，按失败处理（notify + 抛错）。 */
  sessionKeyHeal?: SessionKeyHealPort
  /** Sign v3 40129 端口（仅 auto）；缺省 → 不自动回退。 */
  signVersionFallback?: SignVersionFallbackPort
  effects?: EffectPorts
  /**
   * best-effort 撤服务端会话（endSession 的 revoke 步骤）。实现必须用 bare / `sessionLifecycle`
   * 传输，并在请求上带 `endSession: 'none'`（admin 的 signoutAPI 注入该 policy）—— 否则
   * signout 自身返回 40102 时会重入 endSession 等待自己（死锁）。
   */
  revokeServerSession?: (input: SessionEndInput) => Promise<unknown> | unknown
  /** 端兼容覆盖（如 admin 的 40111 not-allowed / 固定文案）。40122 已走 canonical capability。 */
  codeOverrides?: readonly CodePolicyOverride[]
  /** 端点策略覆盖（默认表 = contract 路由常量）。 */
  endpoints?: readonly EndpointRule[]
  /** 单个请求所有自愈重放的总上限（默认 5，防畸形链）。 */
  maxTotalRetries?: number
  /**
   * 40112/40113 重放预算耗尽后的处置：canonical `'terminal'`（清态）；
   * admin 首版 `'business'` 保留 legacy（只提示 + 抛错，不主动清态）。
   */
  signRetryExhausted?: 'terminal' | 'business'
  /**
   * notify 短窗口去重（毫秒，默认 3000；`<= 0` 关闭）。同一 `method + path + code` 在窗口内
   * 只提示一次；文案变化 / 窗口过期 / 强制操作类码（40122、40118、40119、40114、40115）不抑制。
   * 去重表是单 runtime（单标签 / 单端实例）内存级，不跨标签。见 `notify-dedupe.ts`。
   */
  notifyDedupeMs?: number
  /** 覆盖不参与去重的码集合（默认 `NOTIFY_DEDUPE_EXEMPT_CODES`）；`[]` = 没有例外。 */
  notifyDedupeExemptCodes?: readonly number[]
  /**
   * 高价值响应签名校验端口（`@walnut/request/response-sign`）：成功信封解包后、`afterSuccess`
   * 字段解密前调用；缺失 / 验签失败 → 40099 + kind `response-signature`（fail-closed，不重试 /
   * 不 refresh / 不清态）。缺省 = 不校验（旧测试 / 回滚端）；生产三端组合根默认接 `enforce`。
   */
  responseSign?: ResponseSignPort
  /**
   * 响应签 v3 协商模式（配合 `responseSign` 端口；组合根须与 verifier 的 `accept` 用同一常量）：
   * - `off`（默认）：不发 `X-Response-Sign-Version`，只按现状验 v2（旧端零变化）；
   * - `prefer`：发 accept `3`；响应带 v3 头则验 v3，否则 v2 / 无头放行（白名单缺头仍 fail-closed）；
   * - `required`：发 accept `3`；只接受 v3（v2 头 → `version-downgrade`）；匿名/sign-free 设备白名单
   *   缺头也 fail-closed。
   * 灰度顺序：先服务端 policy `v3:'prefer'`，再客户端 `prefer`，最后 `required`；回滚反向。
   */
  responseSignAccept?: ResponseSignAcceptMode
}

/** 响应签 v3 协商模式（客户端编译期常量 / 单测可注入）。 */
export type ResponseSignAcceptMode = 'off' | 'prefer' | 'required'

/**
 * 本次已发请求的响应签「签名因子」：
 * - `dual-factor` / `session-key` → 响应密钥域 kResp（sessionKey+aesKey）；
 * - `single-factor`（v2 anon / v3-pre pk1）→ kRespDevice（aesKey 域）；
 * - `none`（sign-free / 未签）→ 若命中设备白名单用 kRespDevice，否则不要求。
 */
export type ResponseSignFactor = 'dual-factor' | 'single-factor' | 'session-key' | 'none'

export interface TransportResponse {
  status: number
  body: unknown
  /**
   * 实际收到、**未经重序列化**的响应文本（响应签名 body hash 的唯一输入）。
   * axios：由 `installAxiosRawBodyCapture` 在 transformResponse 捕获；fetch：`response.text()`。
   * 缺失时若白名单 v2 请求需要验签 → fail-closed（`raw-body-missing`）。
   */
  rawBody?: string
  /** `X-Response-Sign` 响应头原值。 */
  responseSignHeader?: string
  /** 本次实际发出的 `X-Nonce`（响应签名绑定）。 */
  requestNonce?: string
  /** 本次实际发出的 `X-Sign` 的 kid（v2 信封）；响应 kid 必须一致。 */
  requestKid?: string
  /** 本次实际发出的请求是 v2 签名信封（`X-Sign: v2.…`）。 */
  requestSignV2?: boolean
  /** 本次实际发出的请求是 v3 会话 key 签名（`X-Sign: v3.sk1-…`）；响应仍 `v2.<e-epoch>`。 */
  requestSignV3?: boolean
  /** 本次已发请求的签名因子（决定响应验签密钥域：kResp / kRespDevice）。 */
  requestSignFactor?: ResponseSignFactor
  /** 已发请求带 `X-Response-Sign-Version: 3`（accept-v3）。 */
  responseSignAcceptVersion?: '3'
}

/** 响应签名校验输入（runtime 在成功信封解包后、字段解密前调用端口）。 */
export interface ResponseSignCheck {
  method: string
  path: string
  status: number
  rawBody?: string
  responseSignHeader?: string
  requestNonce?: string
  requestKid?: string
  /** 本次请求是 v2 签名信封；配合 `sessionKey` 非空即 dual-factor（服务端只给这类响应签）。 */
  requestSignV2: boolean
  /**
   * 本次请求是 v3 会话 key 签名（`X-Sign: v3.sk1-…`）；响应仍 HMAC v2，白名单成功响应
   * 缺头 / kid 不匹配同样 fail-closed（服务端按请求 `X-Timestamp` 推导响应 kid `e<epoch>`）。
   */
  requestSignV3?: boolean
  /** 本次已发请求的签名因子（缺省：v3→session-key / v2→dual-factor / 其它 none）。 */
  requestSignFactor?: ResponseSignFactor
  /** 已发请求带 `X-Response-Sign-Version: 3`。 */
  responseSignAcceptVersion?: '3'
}

/** 响应签名校验结果：`failure !== null` 必须 fail-closed；`verified` 仅表示实际验签通过。 */
export interface ResponseSignOutcome {
  readonly verified: boolean
  readonly failure: string | null
}

/** 响应签名端口（`@walnut/request/response-sign` 的 `createResponseSignVerifier` 实现）。 */
export interface ResponseSignPort {
  check: (input: ResponseSignCheck) => Promise<ResponseSignOutcome> | ResponseSignOutcome
}

export interface PreparedRequest {
  draft: RequestDraft
  state: RequestState
  policy: RequestPolicy
  endpoint: EndpointPolicy
  tags: readonly string[]
}

export interface InterpretContext {
  method: string
  path: string
  policy?: RequestPolicy
  state: RequestState
  /** adapter 的原始 config（opaque）：仅传给端口的 afterSuccess 读取遗留字段（如 `_autoDecryptResponseData`）。 */
  source?: unknown
}

export type Interpretation =
  | { type: 'success'; data: unknown }
  | { type: 'replay'; kind: RetryKind; state: RequestState }
  | { type: 'throw'; error: import('./errors').BusinessRequestError }

export interface SessionEndInput {
  reason: SessionEndReason
  revoke: boolean
  code?: number
  msg?: string
  /** 同 `SessionExpiredEvent.meta`：只在 `onSessionExpired` 回调整理透传给端，core 不读取其中字段。 */
  meta?: Record<string, unknown>
  /** 请求已陈旧（sent token 与当前不一致）→ 不做任何副作用。 */
  stale?: boolean
}

export interface SessionEndResult {
  ended: boolean
  skipped?: 'stale' | 'already-ended' | 'disabled'
}
