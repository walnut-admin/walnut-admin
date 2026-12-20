import type {
  CodeAction,
  CodeClass,
  CodePolicyOverride,
  ErrorKind,
  RequestProfile,
  ResolvedCodePolicy,
} from './types'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'

type PolicySeed = Omit<ResolvedCodePolicy, 'code' | 'source'>

const BUSINESS: PolicySeed = { class: 'business', action: 'business' }

/** 明确的业务码（通用错误提示）：`notify: 'auto'`，不自动清态 / 刷新 / 重试。 */
function business(cls: PolicySeed['class'] = 'business'): PolicySeed {
  return { class: cls, action: 'business' }
}

/**
 * 扫码 / 本机一键登录（login intent）：错误只由登录页 / 扫码页状态机按 code 内联展示
 * （Web / Desktop：二维码页、设备确认页、扫码确认页；miniapp / mobile：扫码页映射为页面态）。
 * 请求层不自动 toast —— 否则页面内联文案与全局 toast 会重复。
 */
function loginIntent(): PolicySeed {
  return { class: 'login-intent', action: 'business', notify: 'never' }
}

function forbidden(reason: PolicySeed['reason']): PolicySeed {
  // notify 不在 seed 里写死：forbidden 是自愈/兜底类 action，`buildPolicy` 会统一落 `auto`
  // （由 `onForbidden` 返回 handled 或端 override 的 `notify:'never'` 抑制）。
  return { class: 'forbidden', action: 'forbidden', reason }
}

/**
 * canonical 码表（唯一错误 → 动作 owner = 业务层）。
 * **contract 的每个码都必须在下面显式登记**（`code-policy.test.ts` 的 exhaustive 测试机械守护）；
 * 仅「未来新增、尚未决策」的未知码默认 `business`：不自动清态 / 刷新 / 重试 —— 新码不会把用户登出。
 * 40122 canonical = 能力拒绝、保留会话；admin 新管线也走 canonical，仅旧回滚拦截器保留 legacy 终态。
 */
export const DEFAULT_CODE_POLICY: Readonly<Record<number, PolicySeed>> = {
  [Code.SUCCESS]: { class: 'success', action: 'success' },

  // ---- request / data errors（业务码：展示服务端文案，不自动重试）----
  [Code.BAD_REQUEST]: business('request-invalid'),
  [Code.BAD_REQUEST_DATA_EXISTS]: business('request-invalid'),
  [Code.BAD_REQUEST_INVALID_ID]: business('request-invalid'),
  [Code.BAD_REQUEST_DATA_STALE]: business('request-invalid'),
  [Code.BAD_REQUEST_DATA_ERROR]: business('request-invalid'),

  // ---- login intent（QR / 本机一键登录）：页面状态机内联承接，请求层不 toast ----
  [Code.QR_TICKET_INVALID]: loginIntent(),
  [Code.QR_TICKET_EXPIRED]: loginIntent(),
  [Code.QR_TICKET_STATE_CONFLICT]: loginIntent(),
  [Code.QR_TICKET_ALREADY_SCANNED]: loginIntent(),
  [Code.QR_TICKET_SCANNER_MISMATCH]: loginIntent(),
  [Code.QR_EXCHANGE_INVALID]: loginIntent(),
  [Code.QR_EXCHANGE_DEVICE_MISMATCH]: loginIntent(),
  [Code.QR_TICKET_LIMIT]: loginIntent(),
  [Code.DEVICE_INTENT_INVALID]: loginIntent(),
  [Code.DEVICE_INTENT_EXPIRED]: loginIntent(),
  [Code.DEVICE_INTENT_STATE_CONFLICT]: loginIntent(),
  [Code.DEVICE_INTENT_ALREADY_ATTACHED]: loginIntent(),
  [Code.DEVICE_SIGNATURE_INVALID]: loginIntent(),
  [Code.DEVICE_KEY_INVALID]: loginIntent(),
  [Code.DEVICE_KEY_CONFLICT]: loginIntent(),

  // ---- auth: refresh ----
  [Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED]: {
    class: 'auth-refresh',
    action: 'refresh',
    notify: 'never',
  },
  [Code.UNAUTHORIZED_AUTHZ_VERSION_STALE]: {
    class: 'auth-refresh',
    action: 'refresh',
    notify: 'never',
  },

  // ---- auth: signature ----
  [Code.UNAUTHORIZED_INVALID_SIGNATURE]: {
    class: 'auth-signature',
    action: 'sign',
    invalidateSignMaterial: true,
    notify: 'never',
  },
  [Code.UNAUTHORIZED_EXPIRED_SIGNATURE]: {
    class: 'auth-signature',
    action: 'sign',
    invalidateSignMaterial: false,
    notify: 'never',
  },

  // ---- auth: Sign v3（每会话 P-256 / ES256，ADR 0055 §4.6）----
  // 与 v2 的 40112/40113 行为分类不可合并：40125 升级 ensure 后重签；40126 只重签（不失效材料、
  // 不换 key、不清态）；40127 终态；40128 由 ensure 内部重试、请求层按 business；40129 仅 auto 回退 v2。
  [Code.UNAUTHORIZED_SESSION_KEY_REQUIRED]: {
    class: 'auth-signature',
    action: 'sessionKey',
    notify: 'never',
  },
  [Code.UNAUTHORIZED_SESSION_KEY_INVALID]: {
    class: 'auth-signature',
    action: 'resign',
    notify: 'never',
  },
  [Code.UNAUTHORIZED_SESSION_KEY_REVOKED]: {
    class: 'auth-session-terminal',
    action: 'terminal',
    endReason: 'session-key-revoked',
    revoke: false,
    notify: 'never',
  },
  [Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID]: business(),
  [Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED]: {
    class: 'auth-signature',
    action: 'signVersionFallback',
    notify: 'never',
  },

  // ---- auth: session terminal ----
  [Code.UNAUTHORIZED]: {
    class: 'auth-session-terminal',
    action: 'terminal',
    endReason: 'unauthenticated',
    revoke: false,
    notify: 'never',
  },
  [Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED]: {
    class: 'auth-session-terminal',
    action: 'terminal',
    endReason: 'refresh-expired',
    revoke: false,
    notify: 'never',
  },
  [Code.UNAUTHORIZED_CLIENT_MISMATCH]: {
    class: 'auth-session-terminal',
    action: 'terminal',
    endReason: 'client-mismatch',
    revoke: true,
    notify: 'never',
  },
  [Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: {
    class: 'auth-session-terminal',
    action: 'terminal',
    endReason: 'session-absolute-expired',
    revoke: false,
    notify: 'never',
  },
  [Code.UNAUTHORIZED_RT_REUSE_DETECTED]: {
    class: 'auth-session-terminal',
    action: 'terminal',
    endReason: 'rt-reuse',
    revoke: false,
    notify: 'never',
  },
  // 能力拒绝（40122）：canonical 保留会话、不重试、不清态；admin 已删除 legacy 终态 override。
  [Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED]: {
    class: 'capability-denied',
    action: 'capability',
    reason: 'notAllowed',
    notify: 'never',
  },

  // ---- auth: duplicate ----
  [Code.UNAUTHORIZED_DUPLICATE_AUTH]: {
    class: 'auth-duplicate',
    action: 'duplicateAuth',
    endReason: 'duplicate-auth',
    revoke: true,
    notify: 'never',
  },

  // ---- login-flow business signals（凭据 / 封禁 / 注册 / 登出 / 登录通道）----
  // 这些码的客户端动作是「提示 + 由登录页决定下一步」，不是自动刷新 / 清态；
  // Web / Desktop 由全局 toast 展示服务端文案，miniapp / mobile 由登录页映射成页面态。
  [Code.UNAUTHORIZED_INVALID_CREDENTIALS]: business(),
  [Code.UNAUTHORIZED_ACCOUNT_BANNED]: business(),
  [Code.UNAUTHORIZED_OAUTH_FAILED]: business(),
  [Code.UNAUTHORIZED_SIGNUP_BANNED]: business(),
  [Code.UNAUTHORIZED_SIGNOUT_FAILED]: business(),
  [Code.UNAUTHORIZED_WECHAT_CODE_INVALID]: business(),
  [Code.UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED]: business(),
  [Code.UNAUTHORIZED_WECHAT_BINDING_CONFLICT]: business(),
  [Code.UNAUTHORIZED_WECHAT_PHONE_REQUIRED]: business(),
  [Code.UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID]: business(),
  [Code.UNAUTHORIZED_WECHAT_REALM_CONFLICT]: business(),
  [Code.UNAUTHORIZED_IDENTITY_REALM_CONFLICT]: business(),

  // ---- capability / captcha / step-up ----
  [Code.UNAUTHORIZED_BOT_VERIFY_FAILED]: {
    class: 'captcha',
    action: 'cap',
    reason: 'capjsTokenInvalid',
    notify: 'never',
  },
  [Code.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED]: {
    class: 'captcha',
    action: 'cap',
    notify: 'never',
  },
  [Code.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED]: {
    class: 'captcha',
    action: 'cap',
    notify: 'never',
  },
  [Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED]: {
    class: 'step-up',
    action: 'stepUp',
    notify: 'never',
  },

  // ---- auth flow signals ----
  [Code.UNAUTHORIZED_MFA_REQUIRED]: {
    class: 'mfa-required',
    action: 'mfaRequired',
    notify: 'never',
  },
  [Code.UNAUTHORIZED_MFA_VERIFY_FAILED]: {
    class: 'mfa-verify-failed',
    action: 'mfaVerifyFailed',
    notify: 'never',
  },
  [Code.UNAUTHORIZED_ACCOUNT_LOCKED]: {
    class: 'account-locked',
    action: 'accountLocked',
    notify: 'never',
  },

  // ---- forbidden ----
  [Code.UNAUTHORIZED_NO_PERMISSION]: forbidden('noPermission'),
  [Code.UNAUTHORIZED_NO_ROLE_PERMISSION]: forbidden('noRole'),
  [Code.FORBIDDEN]: forbidden('forbidden'),
  [Code.NOT_ACCEPTABLE]: forbidden('notAllowed'),
  [Code.NOT_ACCEPTABLE_OS_UNSUPPORTED]: forbidden('os'),
  [Code.NOT_ACCEPTABLE_BROWSER_UNSUPPORTED]: forbidden('browser'),
  [Code.NOT_ACCEPTABLE_IP_BLOCKED]: forbidden('ip'),
  [Code.NOT_ACCEPTABLE_USER_AGENT_UNSUPPORTED]: forbidden('userAgent'),
  [Code.NOT_ACCEPTABLE_DEVICE_LOCKED]: forbidden('deviceLocked'),
  [Code.NOT_ACCEPTABLE_DEVICE_BANNED]: forbidden('deviceBanned'),
  [Code.NOT_ACCEPTABLE_BOT_DETECTED]: forbidden('notAllowed'),
  [Code.NOT_ACCEPTABLE_SUSPICIOUS_REQUEST]: forbidden('suspiciousRequest'),
  [Code.NOT_ACCEPTABLE_BLACK_LIST_PATH_DETECTED]: forbidden('blackListPath'),
  [Code.NOT_ACCEPTABLE_RISK_TOO_HIGH]: forbidden('riskTooHigh'),
  [Code.NOT_ACCEPTABLE_RISK_UNAVAILABLE]: forbidden('riskUnavailable'),
  [Code.TOO_MANY_REQUESTS]: {
    class: 'rate-limited',
    action: 'rateLimited',
    reason: 'tooManyRequests',
    notify: 'auto',
  },
  [Code.TOO_MANY_REQUESTS_RATE_LIMITED]: {
    class: 'rate-limited',
    action: 'rateLimited',
    reason: 'rateLimited',
    notify: 'auto',
  },

  // ---- not found / timeout / server / unavailable（明确类型，默认业务提示）----
  [Code.NOT_FOUND]: business('not-found'),
  [Code.NOT_FOUND_DATA_NOT_FOUND]: business('not-found'),
  [Code.NOT_FOUND_ROUTE_NOT_FOUND]: business('not-found'),
  [Code.REQUEST_TIMEOUT]: business('timeout'),
  [Code.INTERNAL_SERVER_ERROR]: business('server-error'),
  [Code.INTERNAL_SERVER_ERROR_DATABASE]: business('server-error'),
  [Code.INTERNAL_SERVER_ERROR_CACHE]: business('server-error'),
  [Code.INTERNAL_SERVER_ERROR_MQ]: business('server-error'),
  [Code.SERVICE_UNAVAILABLE]: business('service-unavailable'),
  [Code.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: business('service-unavailable'),
  [Code.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN]: business('service-unavailable'),
  [Code.SERVICE_UNAVAILABLE_MAINTENANCE]: business('service-unavailable'),
  [Code.GATEWAY_TIMEOUT]: business('timeout'),
  [Code.HTTP_VERSION_NOT_SUPPORTED]: business('server-error'),

  // ---- device / crypto self-heal ----
  [Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED]: {
    class: 'device-reset',
    action: 'deviceReset',
    reason: 'device',
    notify: 'never',
  },
  [Code.BAD_REQUEST_DECRYPT_FAILED]: { class: 'crypto-stale', action: 'crypto', notify: 'never' },
  [Code.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND]: {
    class: 'crypto-stale',
    action: 'crypto',
    notify: 'never',
  },
}

/**
 * 这些 action 走「自愈成功 → 重放；失败/预算耗尽 → 落兜底 notify + 抛错」路径：
 * `notify: 'never'` 只用于「由端口做 UX、永不自动 toast」的码（terminal / mfa / capability / refreshRace）。
 * 其余 action 的 `never` 一律按 auto 处理 —— 否则自愈耗尽后会静默失败（旧 admin 会 toast）。
 */
const FALLBACK_NOTIFY_ACTIONS: ReadonlySet<CodeAction> = new Set([
  'refresh',
  'sign',
  'sessionKey',
  'resign',
  'signVersionFallback',
  'cap',
  'stepUp',
  'deviceReset',
  'crypto',
  'duplicateAuth',
  'forbidden',
])

function buildPolicy(
  seed: PolicySeed,
  code: number,
  source: ResolvedCodePolicy['source'],
): ResolvedCodePolicy {
  const fallbackNotify = FALLBACK_NOTIFY_ACTIONS.has(seed.action)
  const notify: ResolvedCodePolicy['notify'] = fallbackNotify
    ? 'auto'
    : (seed.notify ?? (seed.action === 'business' ? 'auto' : 'never'))
  const base: ResolvedCodePolicy = {
    code,
    class: seed.class,
    action: seed.action,
    source,
    notify,
  }
  if (seed.endReason !== undefined) base.endReason = seed.endReason
  if (seed.revoke !== undefined) base.revoke = seed.revoke
  if (seed.invalidateSignMaterial !== undefined)
    base.invalidateSignMaterial = seed.invalidateSignMaterial
  if (seed.reason !== undefined) base.reason = seed.reason
  if (seed.message !== undefined) base.message = seed.message
  return base
}

export interface ResolveCodePolicyContext {
  /** 仅用于遥测/未来端策略；canonical 表与 profile 无关。 */
  profile?: RequestProfile
}

/**
 * `40102 + meta.revokeReason === 'rotate'` 的并发轮换墓碑判定（refresh 原语内部重试一次）。
 * 错误策略归业务层：admin 的 refresh 外壳把它作为重试谓词；端要终态由 `codeOverrides` 决定。
 */
export function isRotateRaceError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const candidate = error as { code?: unknown; meta?: { revokeReason?: unknown } }
  return (
    candidate.code === Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED &&
    candidate.meta?.revokeReason === 'rotate'
  )
}

/**
 * V3R-02：`40127 + meta.reason === 'rotation_in_progress'` —— 旧 key 仍在 120s retiring 宽限内，
 * SDK 的 rotate 可回滚 / 宽限后再试；**不是**终态 `session-key-revoked`，不得清会话 / 登出。
 * 其它 40127（`key_state_revoked` / `already_registered` / `register_not_fresh` / 缺 reason）保持
 * canonical terminal。
 */
export function isSessionKeyRotationInProgressError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const candidate = error as { code?: unknown; meta?: { reason?: unknown } }
  return (
    candidate.code === Code.UNAUTHORIZED_SESSION_KEY_REVOKED &&
    candidate.meta?.reason === 'rotation_in_progress'
  )
}

/**
 * 解析「业务码 → 动作」：canonical 表 → 40102-rotate 例外 → 端 `codeOverrides`（第一条命中）。
 * `40102 && meta.revokeReason === 'rotate'` 是共享语义（多标签宽限期），放在 override 之前，
 * 端覆盖无法把它改回终态（防止某个端配置误清全部标签）。
 */
export function resolveCodePolicy(
  code: number,
  profileOrContext?: RequestProfile | ResolveCodePolicyContext,
  overrides?: readonly CodePolicyOverride[],
  meta?: Record<string, unknown>,
): ResolvedCodePolicy {
  void profileOrContext
  const seed = DEFAULT_CODE_POLICY[code]
  let resolved: ResolvedCodePolicy = seed
    ? buildPolicy(seed, code, 'builtin')
    : buildPolicy(BUSINESS, code, 'builtin')

  if (code === Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED && meta?.revokeReason === 'rotate') {
    resolved = buildPolicy(
      { class: 'auth-refresh-race', action: 'refreshRace', notify: 'never' },
      code,
      'builtin',
    )
  }

  if (overrides && overrides.length > 0) {
    // 端覆盖**按顺序累积**（后面的同名键覆盖前面的）：允许「先改 action/class，再统一补 message」
    // 这类组合（admin 的 not-allowed 路由集合就共享一套 message）。`40102-rotate` 已在上面定型，
    // 端覆盖只改 message 等字段、不改回 action（除非显式写 action）。
    for (const override of overrides) {
      if (override.code !== code) continue
      if (override.when && !override.when({ meta })) continue
      resolved = {
        ...resolved,
        ...(override.class !== undefined ? { class: override.class } : {}),
        ...(override.action !== undefined ? { action: override.action } : {}),
        ...(override.endReason !== undefined ? { endReason: override.endReason } : {}),
        ...(override.revoke !== undefined ? { revoke: override.revoke } : {}),
        ...(override.invalidateSignMaterial !== undefined
          ? { invalidateSignMaterial: override.invalidateSignMaterial }
          : {}),
        ...(override.reason !== undefined ? { reason: override.reason } : {}),
        ...(override.message !== undefined ? { message: override.message } : {}),
        ...(override.notify !== undefined ? { notify: override.notify } : {}),
        source: 'override',
      }
    }
  }

  // V3R-02：40127 rotation_in_progress 是 rotate 的可回滚 / 可重试拒绝（SDK `rotation-in-progress`），
  // 不是会话终态；在端覆盖之后定型为 business，任何端（含旧的无条件 `40127 → terminal` override）
  // 都不能把它改回终态；仅保留覆盖的 message（admin 对 rotation 用专用文案）。
  if (code === Code.UNAUTHORIZED_SESSION_KEY_REVOKED && meta?.reason === 'rotation_in_progress') {
    resolved = {
      code,
      class: 'business',
      action: 'business',
      notify: 'auto',
      source: resolved.source,
      ...(resolved.message === undefined ? {} : { message: resolved.message }),
    }
  }

  return resolved
}

/**
 * 无信封 / 非 2xx 的 raw status 映射（网关、代理、HTML 错误页）。
 * 401 → 终态（有会话时清态；revoke 与旧 admin `catch.ts` 的 Signout() 对齐）；
 * 403 → forbidden；429 → rate-limited；5xx → http 错误（不重试、不清态）；其余 → business。
 */
export function classifyHttpStatus(status: number): ResolvedCodePolicy {
  if (status === 401) {
    return {
      code: 401,
      class: 'http',
      action: 'terminal',
      source: 'http-status',
      endReason: 'unauthenticated',
      revoke: true,
      notify: 'never',
    }
  }
  if (status === 403) {
    return {
      code: 403,
      class: 'http',
      action: 'forbidden',
      source: 'http-status',
      reason: 'forbidden',
      notify: 'never',
    }
  }
  if (status === 429) {
    return {
      code: 429,
      class: 'http',
      action: 'rateLimited',
      source: 'http-status',
      reason: 'rateLimited',
      notify: 'auto',
    }
  }
  return {
    code: status,
    class: 'http',
    action: 'business',
    source: 'http-status',
    notify: 'auto',
  }
}

/** cache / throttle 的 `isBusinessSuccess` 谓词（与响应拦截器共享同一 SUCCESS 来源）。 */
export function isSuccessEnvelope(body: unknown): boolean {
  let parsed: unknown = body
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body)
    } catch {
      return false
    }
  }
  return (
    typeof parsed === 'object' &&
    parsed !== null &&
    (parsed as { code?: unknown }).code === Code.SUCCESS
  )
}

/** 码策略 → `BusinessRequestError.kind`（供流程判断 / telemetry；不依赖 message 字符串）。 */
export function errorKindForPolicy(
  policy: Pick<ResolvedCodePolicy, 'class' | 'action'>,
): ErrorKind {
  switch (policy.action) {
    case 'refresh':
      return 'refresh'
    case 'sign':
      return 'signature'
    case 'sessionKey':
      return 'session-key'
    case 'resign':
      return 'signature'
    case 'signVersionFallback':
      return 'sign-version'
    case 'refreshRace':
      return 'refresh-race'
    case 'cap':
      return 'captcha'
    case 'stepUp':
      return 'step-up'
    case 'deviceReset':
      return 'device-reset'
    case 'crypto':
      return 'crypto'
    case 'duplicateAuth':
      return 'duplicate-auth'
    case 'terminal':
      return 'session-terminal'
    case 'mfaRequired':
      return 'mfa-required'
    case 'mfaVerifyFailed':
      return 'mfa-verify-failed'
    case 'accountLocked':
      return 'account-locked'
    case 'forbidden':
      return 'forbidden'
    case 'capability':
      return 'capability'
    case 'rateLimited':
      return 'rate-limited'
    case 'success':
    case 'business':
      break
    default:
      break
  }
  // 业务类细分的 class 直接成为 kind（流程可按 server-error / not-found / login-intent 等分流）；
  // 其余（含未知 class）仍归 business，无信封非 2xx 归 http。
  switch (policy.class) {
    case 'request-invalid':
    case 'login-intent':
    case 'not-found':
    case 'server-error':
    case 'service-unavailable':
    case 'timeout':
      return policy.class
    default:
      return policy.class === 'http' ? 'http' : 'business'
  }
}

export type { CodeAction, CodeClass }
