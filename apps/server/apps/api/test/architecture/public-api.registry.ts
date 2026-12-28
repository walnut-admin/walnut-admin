/**
 * 公共接口暴露登记表（test-side 意图账本；运行时事实仍是源码装饰器 + AuthPolicyService + risk.sensitivity）。
 * `expectedFree` 只列源码显式 Free；`@Public({ auth })` 自动施加的 JWT 语义由 `authMode` 表示。
 * 任何匿名 handler 增删或声明变化都必须同时改这里；`public-api.drift.spec.ts` 校验：
 * 匿名集合 diff=0、method/route/authFlow/authMode/Free/extras 一致、匿名必须有 `@Public`+reason、
 * login-entry 的 Cap/Device/Sign Free 必须有显式 waiver、owner/reason/reviewBy 合法且不重复。
 * 完整规则与文档清单见 `apps/docs/src/zh-CN/content/backend/permissions/public-endpoints.md`。
 */

export const WALNUT_PUBLIC_API_PROFILES = [
  'out-of-band',
  'anon-minimal',
  'sign-bootstrap',
  'self-read-cap-gated',
  'login-entry',
  'credential-flow',
  'oauth-channel',
  'sign-gated-probe',
] as const

export type WalnutPublicApiProfile = (typeof WALNUT_PUBLIC_API_PROFILES)[number]

/** 源码里显式可见的 Guard Free 事实；`capFreeNative` 表示 `@CapFree('native')` */
export type WalnutPublicApiFreeFlag =
  | 'jwtFree'
  | 'jwtOptional'
  | 'ipFree'
  | 'deviceFree'
  | 'capFree'
  | 'capFreeNative'
  | 'signFree'
  | 'mfaFree'
  | 'lockFree'

export type WalnutPublicApiAuthMode = 'none' | 'optional'

/** 其余声明面：除 extraGuards 外缺省均为 false */
export interface IWalnutPublicApiExtras {
  readonly freeResponse?: boolean
  readonly responseSignBootstrap?: boolean
  readonly nativePreAuth?: boolean
  readonly throttle?: boolean
  readonly tx?: boolean
  readonly authLog?: boolean
  readonly encryptResponse?: boolean
  readonly dataScopeSystemChannel?: boolean
  readonly extraGuards?: readonly string[]
}

/** login-entry 的显式安全例外（flags 必须覆盖该条 expectedFree 中所有 cap/device/sign 豁免） */
export interface IWalnutPublicApiWaiver {
  readonly flags: readonly WalnutPublicApiFreeFlag[]
  readonly reason: string
}

export interface IWalnutPublicApiRegistryItem {
  /** `ControllerClass.method`，与扫描器 / 其他账本同键 */
  readonly handler: string
  readonly method: string
  /** openapi 形态路径（无全局前缀；`:param` 为路径参数） */
  readonly route: string
  readonly profile: WalnutPublicApiProfile
  readonly authMode: WalnutPublicApiAuthMode
  readonly authFlow: 'login' | 'refresh' | null
  readonly expectedFree: readonly WalnutPublicApiFreeFlag[]
  readonly extras?: IWalnutPublicApiExtras
  readonly waiver?: IWalnutPublicApiWaiver
  readonly owner: string
  readonly reason: string
  /** 复核截止日（严格 YYYY-MM-DD）；过期门禁红，必须逐条复核 */
  readonly reviewBy: string
}

/** 源码里 raw Express 的实际挂载形式；与 public-api.raw-routes.scan.ts 反向扫描对账 */
export type WalnutPublicApiRawMount =
  | 'instance.get'
  | 'instance.all'
  | 'app.use'
  | 'app.useStaticAssets'

export interface IWalnutPublicApiRawRoute {
  readonly profile: 'out-of-band'
  readonly method: string
  readonly path: string
  readonly mounts: readonly WalnutPublicApiRawMount[]
  readonly owner: string
  readonly reason: string
  readonly reviewBy: string
}

const REVIEW_BY = '2027-12-31'

/**
 * 非 Nest Controller 的 raw Express 路由：不在 14 条 APP_GUARD / 全局拦截器 / 过滤器链内，
 * 也不进入 openapi。登记于此只为文档范围完整，不参与 handler 扫描对账。
 */
export const WALNUT_PUBLIC_API_RAW_ROUTES: readonly IWalnutPublicApiRawRoute[] = [
  {
    profile: 'out-of-band',
    method: 'GET',
    path: '/health/live',
    mounts: ['instance.get'],
    owner: 'app/health',
    reason:
      'raw Express liveness probe; mounted before Nest init, bypasses middleware/guards/interceptors/filter',
    reviewBy: REVIEW_BY,
  },
  {
    profile: 'out-of-band',
    method: 'GET',
    path: '/health/ready',
    mounts: ['instance.get'],
    owner: 'app/health',
    reason:
      'raw Express readiness probe; bypasses Nest enhancement chain; hidden by nginx in production',
    reviewBy: REVIEW_BY,
  },
  {
    profile: 'out-of-band',
    method: 'GET',
    path: '/internal/metrics',
    mounts: ['instance.get', 'instance.all'],
    owner: 'observability/metrics',
    reason: 'raw Express metrics endpoint; disabled by default, Bearer token required when mounted',
    reviewBy: REVIEW_BY,
  },
  {
    profile: 'out-of-band',
    method: 'GET',
    path: '/api',
    mounts: ['app.use'],
    owner: 'docs/openapi',
    reason:
      'Scalar API reference mounted only outside production; raw Express, outside Nest guard chain',
    reviewBy: REVIEW_BY,
  },
  {
    profile: 'out-of-band',
    method: 'GET',
    path: '/{apiPrefix}/v{version}/static/*',
    mounts: ['app.useStaticAssets'],
    owner: 'app/static',
    reason: 'Express static assets; no Nest guards/interceptors apply',
    reviewBy: REVIEW_BY,
  },
]

export const WALNUT_PUBLIC_API_REGISTRY: readonly IWalnutPublicApiRegistryItem[] = [
  // ─── anon-minimal：匿名基础设施 / 引导（免 JWT 由 @Public 施加，免 Device/CAP/Sign）─────
  {
    handler: 'AppAuthCapabilitiesController.getCapabilities',
    method: 'GET',
    route: '/auth/app/capabilities',
    profile: 'anon-minimal',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'signFree'],
    owner: 'auth/auth-capabilities',
    reason: 'native login page capability probe; booleans only, no identifiers or credentials',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthCapabilitiesController.getCapabilities',
    method: 'GET',
    route: '/auth/capabilities',
    profile: 'anon-minimal',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'signFree'],
    owner: 'auth/auth-capabilities',
    reason:
      'unified login capability probe; carrier/channel booleans and registration summary only',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'PasswordStrengthController.check',
    method: 'POST',
    route: '/auth/password/strength/check',
    profile: 'anon-minimal',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'signFree'],
    owner: 'auth/password-strength',
    reason:
      'k-anonymity password strength probe; accepts only a 5-char SHA-1 prefix, no user state',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AppMonitorUserController.monitor',
    method: 'POST',
    route: '/app/monitor/user/state',
    profile: 'anon-minimal',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'signFree'],
    extras: { tx: true, dataScopeSystemChannel: true },
    owner: 'app/monitor',
    reason:
      'anonymous online heartbeat; row key is server deviceId and userId only from a verified AT',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'SysDeviceController.initial',
    method: 'POST',
    route: '/system/device/initial',
    profile: 'anon-minimal',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'signFree'],
    extras: { tx: true, responseSignBootstrap: true, throttle: true },
    owner: 'system/device-bootstrap',
    reason: 'device bootstrap issues the signed DEVICE_ID cookie before login; throttled',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'SysLangController.listPublic',
    method: 'GET',
    route: '/system/lang/list/public',
    profile: 'anon-minimal',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'lockFree', 'signFree'],
    owner: 'system/i18n',
    reason: 'static language list needed before login; no user state',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'SysLocaleController.getLocaleMessage',
    method: 'GET',
    route: '/system/locale/message/:locale',
    profile: 'anon-minimal',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'lockFree', 'signFree'],
    owner: 'system/i18n',
    reason: 'static locale message map needed before login; no user state',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AppSettingController.getPublicSettings',
    method: 'GET',
    route: '/app/setting/public',
    profile: 'anon-minimal',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'lockFree', 'signFree'],
    owner: 'app/setting',
    reason: 'public auth switches and frontend flags; no secrets',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'SecurityCapController.getChallenge',
    method: 'POST',
    route: '/security/cap/challenge',
    profile: 'anon-minimal',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'lockFree', 'signFree'],
    extras: { freeResponse: true, throttle: true },
    owner: 'security/cap',
    reason:
      'CAP proof-of-work challenge; must stay reachable when risk/CAP is active; raw cap.js body',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'SecurityCapController.getRedeem',
    method: 'POST',
    route: '/security/cap/redeem',
    profile: 'anon-minimal',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'lockFree', 'signFree'],
    extras: { freeResponse: true, throttle: true },
    owner: 'security/cap',
    reason: 'CAP redeem issues CAPJS_TOKEN / header token; raw cap.js body; throttled',
    reviewBy: REVIEW_BY,
  },

  // ─── sign-bootstrap：签名 / 加密材料引导（JWT 可带，风险面按 risk.sensitivity 登记）─────
  {
    handler: 'SecurityRsaController.getPublicKey',
    method: 'GET',
    route: '/security/rsa/public-key',
    profile: 'sign-bootstrap',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFree', 'mfaFree', 'signFree'],
    extras: { responseSignBootstrap: true },
    owner: 'security/rsa',
    reason:
      'public encryption key; DeviceGuard is intentionally NOT free, response signing bootstrap',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'SecuritySignController.getChallenge',
    method: 'POST',
    route: '/security/sign/challenge',
    profile: 'sign-bootstrap',
    authMode: 'optional',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'lockFree', 'mfaFree', 'signFree'],
    extras: { responseSignBootstrap: true, throttle: true },
    owner: 'security/sign',
    reason:
      'request-signing PoP challenge; JwtOptional for native AT-bound deviceId, Risk fail-close',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'SecuritySignController.initial',
    method: 'POST',
    route: '/security/sign/initial',
    profile: 'sign-bootstrap',
    authMode: 'optional',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'lockFree', 'mfaFree', 'signFree'],
    extras: { responseSignBootstrap: true },
    owner: 'security/sign',
    reason:
      'RSA public-key registration with PoP; controller still requires a trusted device source',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'SecuritySignController.getAesKey',
    method: 'POST',
    route: '/security/sign/aes-key',
    profile: 'sign-bootstrap',
    authMode: 'optional',
    authFlow: null,
    expectedFree: ['capFree', 'deviceFree', 'lockFree', 'mfaFree', 'signFree'],
    extras: { responseSignBootstrap: true, encryptResponse: true },
    owner: 'security/sign',
    reason:
      'device AES key handshake; encrypted response; controller still requires a trusted device source',
    reviewBy: REVIEW_BY,
  },

  // ─── self-read-cap-gated：本人偏好读，兼登录页 CAP 触发（不得隐式加 CapFree）─────
  {
    handler: 'SysUserPreferenceController.get',
    method: 'GET',
    route: '/system/user/preference/read',
    profile: 'self-read-cap-gated',
    authMode: 'optional',
    authFlow: null,
    expectedFree: ['deviceFree', 'lockFree', 'mfaFree', 'signFree'],
    owner: 'auth-kernel/user-preference',
    reason:
      'anonymous callers get defaults (JwtOptional); login page CAP prompt relies on CAP remaining active here (no CapFree); Risk fail-open if no device decision',
    reviewBy: REVIEW_BY,
  },

  // ─── sign-gated-probe：Public 但 Sign 仍生效的探活（不是 guard-free）─────
  {
    handler: 'AppController.getHello',
    method: 'GET',
    route: '/',
    profile: 'sign-gated-probe',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['deviceFree'],
    owner: 'auth-kernel/app-health',
    reason:
      'anonymous hello/probe; Sign still enforced by existing e2e (missing signature -> 40112), CAP not free',
    reviewBy: REVIEW_BY,
  },

  // ─── oauth-channel：浏览器 OAuth 回调 / 设备绑定的结果 SSE ─────
  {
    handler: 'OAuthGiteeController.callback',
    method: 'GET',
    route: '/auth/oauth/gitee/callback',
    profile: 'oauth-channel',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['jwtFree', 'signFree'],
    extras: {
      freeResponse: true,
      authLog: true,
      dataScopeSystemChannel: true,
      extraGuards: ['OAuthGiteeGuard'],
    },
    owner: 'auth/oauth/gitee',
    reason:
      'top-level OAuth redirect; client bound in signed state; Device/CAP/Risk remain active; raw HTML',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'OAuthGiteeController.sse',
    method: 'SSE',
    route: '/auth/oauth/gitee/sse/:fp',
    profile: 'oauth-channel',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['jwtFree', 'signFree'],
    extras: { dataScopeSystemChannel: true },
    owner: 'auth/oauth/gitee',
    reason:
      'login result SSE channel keyed by the signed device cookie; Device/CAP/Risk remain active',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'OAuthGithubController.callback',
    method: 'GET',
    route: '/auth/oauth/github/callback',
    profile: 'oauth-channel',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['jwtFree', 'signFree'],
    extras: {
      freeResponse: true,
      authLog: true,
      dataScopeSystemChannel: true,
      extraGuards: ['OAuthGitHubGuard'],
    },
    owner: 'auth/oauth/github',
    reason:
      'top-level OAuth redirect; client bound in signed state; Device/CAP/Risk remain active; raw HTML',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'OAuthGithubController.sse',
    method: 'SSE',
    route: '/auth/oauth/github/sse/:fp',
    profile: 'oauth-channel',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['jwtFree', 'signFree'],
    extras: { dataScopeSystemChannel: true },
    owner: 'auth/oauth/github',
    reason:
      'login result SSE channel keyed by the signed device cookie; Device/CAP/Risk remain active',
    reviewBy: REVIEW_BY,
  },

  // ─── credential-flow：refresh / signout（既有会话凭据入口）─────
  {
    handler: 'AuthController.signout',
    method: 'POST',
    route: '/auth/signout',
    profile: 'credential-flow',
    authMode: 'none',
    authFlow: null,
    expectedFree: ['capFreeNative', 'deviceFree', 'signFree'],
    extras: { tx: true, extraGuards: ['AuthRequestOriginGuard', 'JwtRefreshGuard'] },
    owner: 'auth-kernel/refresh',
    reason:
      'refresh-token signout: identity comes from the RT row; only server-verified native sessions are CAP-free, browsers still CAP',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthRefreshController.refreshAccessTokenByRefreshToken',
    method: 'POST',
    route: '/auth/refresh',
    profile: 'credential-flow',
    authMode: 'none',
    authFlow: 'refresh',
    expectedFree: ['lockFree', 'mfaFree', 'signFree'],
    extras: {
      tx: true,
      dataScopeSystemChannel: true,
      nativePreAuth: true,
      extraGuards: ['AuthRequestOriginGuard', 'JwtRefreshGuard'],
    },
    owner: 'auth-kernel/refresh',
    reason: 'RT rotation entry; RT row is authoritative; Device/CAP/Risk fail-close remain active',
    reviewBy: REVIEW_BY,
  },

  // ─── login-entry：登录入口（默认 Device+Risk+CAP+Sign；cap/device/sign Free 必须 waiver）─────
  {
    handler: 'AuthGoogleController.login',
    method: 'POST',
    route: '/auth/google',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: ['jwtFree', 'signFree'],
    extras: { authLog: true, dataScopeSystemChannel: true, extraGuards: ['AuthGoogleGuard'] },
    waiver: {
      flags: ['signFree'],
      reason: 'Google FedCM login is SignFree; Device/CAP/Risk remain active',
    },
    owner: 'auth/google',
    reason: 'anonymous browser/desktop FedCM login; issues AT/RT after idToken validation',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthOpaqueLoginController.finishLogin',
    method: 'POST',
    route: '/auth/opaque/login/finish',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: {
      nativePreAuth: true,
      tx: true,
      dataScopeSystemChannel: true,
      extraGuards: ['AuthOpaqueClientTypeGuard', 'AuthOpaqueLoginThrottleGuard'],
    },
    owner: 'auth/opaque',
    reason: 'unified OPAQUE login finish; issues AT/RT after password proof',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthOpaqueLoginController.reportClientError',
    method: 'POST',
    route: '/auth/opaque/login/client-error',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: { nativePreAuth: true, extraGuards: ['AuthOpaqueClientTypeGuard'] },
    owner: 'auth/opaque',
    reason: 'anonymous diagnostic report; logs only, never issues credentials',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthOpaqueLoginController.startLogin',
    method: 'POST',
    route: '/auth/opaque/login/start',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: {
      nativePreAuth: true,
      tx: true,
      dataScopeSystemChannel: true,
      extraGuards: ['AuthOpaqueClientTypeGuard', 'AuthOpaqueLoginThrottleGuard'],
    },
    owner: 'auth/opaque',
    reason: 'unified OPAQUE login start; anonymous password handshake entry',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthOpaqueUserController.finishLogin',
    method: 'POST',
    route: '/auth/opaque/user/login/finish',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: {
      tx: true,
      authLog: true,
      dataScopeSystemChannel: true,
      extraGuards: [
        'AuthOpaqueClientTypeGuard',
        'AuthOpaqueLoginThrottleGuard',
        'AuthOpaqueUserGuard',
      ],
    },
    owner: 'auth/opaque',
    reason: 'legacy admin OPAQUE login finish; issues AT/RT after password proof',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthOpaqueUserController.passwordForgetFinish',
    method: 'POST',
    route: '/auth/opaque/user/password/forget/finish',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: {
      nativePreAuth: true,
      tx: true,
      dataScopeSystemChannel: true,
      extraGuards: ['AuthOpaqueClientTypeGuard'],
    },
    owner: 'auth/opaque',
    reason: 'password reset finish; one-time reset token is the credential',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthOpaqueUserController.passwordForgetSend',
    method: 'POST',
    route: '/auth/opaque/user/password/forget/send',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: {
      nativePreAuth: true,
      dataScopeSystemChannel: true,
      extraGuards: ['AuthOpaqueClientTypeGuard'],
    },
    owner: 'auth/opaque',
    reason: 'password reset code send; anonymous recovery entry',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthOpaqueUserController.passwordForgetStart',
    method: 'POST',
    route: '/auth/opaque/user/password/forget/start',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: {
      nativePreAuth: true,
      dataScopeSystemChannel: true,
      extraGuards: ['AuthOpaqueClientTypeGuard'],
    },
    owner: 'auth/opaque',
    reason: 'password reset handshake start; anonymous recovery entry',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthOpaqueUserController.reportClientError',
    method: 'POST',
    route: '/auth/opaque/user/login/client-error',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: { extraGuards: ['AuthOpaqueClientTypeGuard'] },
    owner: 'auth/opaque',
    reason: 'legacy admin OPAQUE diagnostic report; logs only, never issues credentials',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'AuthOpaqueUserController.startLogin',
    method: 'POST',
    route: '/auth/opaque/user/login/start',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: {
      tx: true,
      dataScopeSystemChannel: true,
      extraGuards: ['AuthOpaqueClientTypeGuard', 'AuthOpaqueLoginThrottleGuard'],
    },
    owner: 'auth/opaque',
    reason: 'legacy admin OPAQUE login start; anonymous password handshake entry',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'DeviceController.claim',
    method: 'POST',
    route: '/auth/device/intent/claim',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: ['capFree'],
    extras: { tx: true, extraGuards: ['AuthRequestOriginGuard'] },
    waiver: {
      flags: ['capFree'],
      reason:
        'approved intent + verifier + bound web device prove the flow; CAP intent is endpoint-free here',
    },
    owner: 'auth/device-intent',
    reason: 'device intent claim; issues AT/RT after approved intent proof',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'DeviceController.create',
    method: 'POST',
    route: '/auth/device/intent',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: { extraGuards: ['AuthRequestOriginGuard'] },
    owner: 'auth/device-intent',
    reason: 'device intent create; no session or token issued',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'DeviceController.getStatus',
    method: 'POST',
    route: '/auth/device/intent/status',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: { extraGuards: ['AuthRequestOriginGuard'] },
    owner: 'auth/device-intent',
    reason: 'device intent poll; state/version/times only, no token',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'DeviceController.summary',
    method: 'POST',
    route: '/auth/device/intent/summary',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: ['capFree', 'deviceFree', 'signFree'],
    waiver: {
      flags: ['capFree', 'deviceFree', 'signFree'],
      reason:
        'desktop main-process display summary explicitly requires no cookie/AT/sign/CAP; payload contains no credentials or account data',
    },
    owner: 'auth/device-intent',
    reason: 'desktop main-process server-signed display summary; no credentials, no account/userId',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'OAuthGiteeController.OAuth',
    method: 'GET',
    route: '/auth/oauth/gitee/url',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: ['jwtFree'],
    extras: { dataScopeSystemChannel: true },
    owner: 'auth/oauth/gitee',
    reason: 'OAuth authorize URL start; state signed and bound to the requesting device',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'OAuthGithubController.OAuth',
    method: 'GET',
    route: '/auth/oauth/github/url',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: ['jwtFree'],
    extras: { dataScopeSystemChannel: true },
    owner: 'auth/oauth/github',
    reason: 'OAuth authorize URL start; state signed and bound to the requesting device',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'OtpController.authWithOtp',
    method: 'POST',
    route: '/auth/otp/verify',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: ['jwtFree'],
    extras: {
      tx: true,
      authLog: true,
      dataScopeSystemChannel: true,
      nativePreAuth: true,
      extraGuards: ['OtpGuard'],
    },
    owner: 'auth/otp',
    reason: 'OTP verify; issues AT/RT after code verification; native pre-auth is sign-free only',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'OtpController.sendOtp',
    method: 'POST',
    route: '/auth/otp/send',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: ['jwtFree'],
    extras: { dataScopeSystemChannel: true, nativePreAuth: true },
    owner: 'auth/otp',
    reason: 'OTP send; code delivery before authentication; native pre-auth is sign-free only',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'QrController.cancel',
    method: 'POST',
    route: '/auth/qr/cancel',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: { extraGuards: ['AuthRequestOriginGuard'] },
    owner: 'auth/qr',
    reason: 'web cancels its own QR ticket; only the bound web device can cancel',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'QrController.createTicket',
    method: 'POST',
    route: '/auth/qr/ticket',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: { extraGuards: ['AuthRequestOriginGuard'] },
    owner: 'auth/qr',
    reason: 'web creates a pending QR ticket; no session or token issued',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'QrController.exchange',
    method: 'POST',
    route: '/auth/qr/exchange',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: ['capFree'],
    extras: { tx: true, extraGuards: ['AuthRequestOriginGuard'] },
    waiver: {
      flags: ['capFree'],
      reason:
        'approved QR ticket + bound web device + confirming account prove the flow; CAP intent is endpoint-free here',
    },
    owner: 'auth/qr',
    reason: 'QR login exchange; issues AT/RT after approved ticket proof',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'QrController.getStatus',
    method: 'POST',
    route: '/auth/qr/status',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: [],
    extras: { extraGuards: ['AuthRequestOriginGuard'] },
    owner: 'auth/qr',
    reason: 'web polls its own QR ticket; state/version/masked account only, no token',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'WechatController.login',
    method: 'POST',
    route: '/auth/wechat/login',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: ['capFree', 'signFree'],
    extras: {
      tx: true,
      authLog: true,
      dataScopeSystemChannel: true,
      throttle: true,
    },
    waiver: {
      flags: ['capFree', 'signFree'],
      reason:
        'miniapp WeChat code exchange is explicitly CAP/Sign free; Device/Risk/Throttle remain active',
    },
    owner: 'auth/wechat',
    reason: 'WeChat miniapp login; anonymous miniapp entry (openid code exchange)',
    reviewBy: REVIEW_BY,
  },
  {
    handler: 'WechatController.phone',
    method: 'POST',
    route: '/auth/wechat/phone',
    profile: 'login-entry',
    authMode: 'none',
    authFlow: 'login',
    expectedFree: ['capFree', 'signFree'],
    extras: {
      tx: true,
      authLog: true,
      dataScopeSystemChannel: true,
      throttle: true,
    },
    waiver: {
      flags: ['capFree', 'signFree'],
      reason:
        'miniapp WeChat phone quick-verify is explicitly CAP/Sign free; Device/Risk/Throttle remain active',
    },
    owner: 'auth/wechat',
    reason: 'WeChat miniapp phone login; anonymous miniapp entry (phone quick-verify)',
    reviewBy: REVIEW_BY,
  },
]
