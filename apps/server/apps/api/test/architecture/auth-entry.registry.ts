/**
 * K2 · 登录 / 刷新入口的唯一账本（`@AuthFlow` handler 清单）。
 *
 * entry 只 enforce `@AuthFlow('login')`；refresh 的消费者是 RefreshEntryGuard/policy。
 * OAuth callback 不在账本：顶层跳转无 header，端由已验签 state.clientType 绑定。
 * `auth-entry.drift.spec.ts` 扫描源码逐字段对账，增删入口必须同时改这里。
 */

export interface IAuthEntryRegistryItem {
  /** `ControllerClass.method`（扫描器与豁免表的同一 key） */
  handler: string
  method: 'GET' | 'POST'
  route: string
  flow: 'login' | 'refresh'
  /** 端点声明的 `@RequireRealm`（匿名入口由声明的 clientType 推导 realm） */
  realms: readonly string[]
  /** 端点声明的 `@RequireClientType`（refresh 是全端，RT 行才是权威绑定） */
  clientTypes: readonly string[]
  /** owner（模块 / 维护面），K3.5 覆盖门禁复用 */
  owner: string
}

export const AUTH_ENTRY_REGISTRY: readonly IAuthEntryRegistryItem[] = [
  {
    handler: 'AuthOpaqueLoginController.startLogin',
    method: 'POST',
    route: '/auth/opaque/login/start',
    flow: 'login',
    // 统一 OPAQUE 登录（admin + app 双域）：四端均具备 OPAQUE 客户端能力（miniapp 经 WXWebAssembly 适配）。
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app'],
    owner: 'auth/opaque',
  },
  {
    handler: 'AuthOpaqueLoginController.finishLogin',
    method: 'POST',
    route: '/auth/opaque/login/finish',
    flow: 'login',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app'],
    owner: 'auth/opaque',
  },
  {
    handler: 'AuthOpaqueLoginController.reportClientError',
    method: 'POST',
    route: '/auth/opaque/login/client-error',
    flow: 'login',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app'],
    owner: 'auth/opaque',
  },
  {
    handler: 'AuthGoogleController.login',
    method: 'POST',
    route: '/auth/google',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/google',
  },
  {
    handler: 'AuthOpaqueUserController.finishLogin',
    method: 'POST',
    route: '/auth/opaque/user/login/finish',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/opaque',
  },
  {
    // 登录错误上报：登录链的一部分（匿名诊断日志）。标 @AuthFlow 才能让
    // @RequireClientType 在 entry 模式真正执行。
    handler: 'AuthOpaqueUserController.reportClientError',
    method: 'POST',
    route: '/auth/opaque/user/login/client-error',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/opaque',
  },
  {
    // 口令找回（send / start / finish）：admin + app 双域匿名恢复入口（四端）。
    handler: 'AuthOpaqueUserController.passwordForgetSend',
    method: 'POST',
    route: '/auth/opaque/user/password/forget/send',
    flow: 'login',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app'],
    owner: 'auth/opaque',
  },
  {
    handler: 'AuthOpaqueUserController.passwordForgetStart',
    method: 'POST',
    route: '/auth/opaque/user/password/forget/start',
    flow: 'login',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app'],
    owner: 'auth/opaque',
  },
  {
    handler: 'AuthOpaqueUserController.passwordForgetFinish',
    method: 'POST',
    route: '/auth/opaque/user/password/forget/finish',
    flow: 'login',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app'],
    owner: 'auth/opaque',
  },
  {
    handler: 'AuthOpaqueUserController.startLogin',
    method: 'POST',
    route: '/auth/opaque/user/login/start',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/opaque',
  },
  {
    handler: 'AuthRefreshController.refreshAccessTokenByRefreshToken',
    method: 'POST',
    route: '/auth/refresh',
    flow: 'refresh',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app'],
    owner: 'auth/refresh',
  },
  {
    handler: 'OAuthGiteeController.OAuth',
    method: 'GET',
    route: '/auth/oauth/gitee/url',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/oauth/gitee',
  },
  {
    handler: 'OAuthGithubController.OAuth',
    method: 'GET',
    route: '/auth/oauth/github/url',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/oauth/github',
  },
  {
    handler: 'OtpController.authWithOtp',
    method: 'POST',
    route: '/auth/otp/verify',
    flow: 'login',
    // B2：同一端点承载 admin 与 app 两个账号域；原生端 pre-auth 免签
    // K7c：miniapp / mobile-app 的 admin 账号经 OTP 登录（再走 MFA）
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app'],
    owner: 'auth/otp',
  },
  {
    handler: 'OtpController.sendOtp',
    method: 'POST',
    route: '/auth/otp/send',
    flow: 'login',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app'],
    owner: 'auth/otp',
  },
  {
    handler: 'QrController.createTicket',
    method: 'POST',
    route: '/auth/qr/ticket',
    flow: 'login',
    // 匿名入口：Web 载体双域（admin / app）；具体目标域由票快照 / 策略裁决。
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/qr',
  },
  {
    handler: 'QrController.getStatus',
    method: 'POST',
    route: '/auth/qr/status',
    flow: 'login',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/qr',
  },
  {
    handler: 'QrController.cancel',
    method: 'POST',
    route: '/auth/qr/cancel',
    flow: 'login',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/qr',
  },
  {
    handler: 'QrController.exchange',
    method: 'POST',
    route: '/auth/qr/exchange',
    flow: 'login',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/qr',
  },
  {
    handler: 'DeviceController.create',
    method: 'POST',
    route: '/auth/device/intent',
    flow: 'login',
    // 匿名入口：realm 由声明的 clientType 推导（admin-web / admin-desktop）。
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/device',
  },
  {
    handler: 'DeviceController.getStatus',
    method: 'POST',
    route: '/auth/device/intent/status',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/device',
  },
  {
    // summary 不是登录入口，但它是匿名 + 只允许 admin-desktop 声明的端点；
    // K2 的 entry 白名单只对 @AuthFlow('login') 生效，故按同一账本登记。
    handler: 'DeviceController.summary',
    method: 'POST',
    route: '/auth/device/intent/summary',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-desktop'],
    owner: 'auth/device',
  },
  {
    handler: 'DeviceController.claim',
    method: 'POST',
    route: '/auth/device/intent/claim',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/device',
  },
  {
    handler: 'WechatController.login',
    method: 'POST',
    route: '/auth/wechat/login',
    flow: 'login',
    realms: ['app'],
    clientTypes: ['miniapp'],
    owner: 'auth/wechat',
  },
  {
    handler: 'WechatController.phone',
    method: 'POST',
    route: '/auth/wechat/phone',
    flow: 'login',
    realms: ['app'],
    clientTypes: ['miniapp'],
    owner: 'auth/wechat',
  },
]

/**
 * `@Public` + `@RequireClientType` 但**不是**登录入口的端点（K3.5 补充门禁）。
 *
 * RealmGuard entry 只对 `@AuthFlow('login')` 生效；没有 AuthFlow 时 `@RequireClientType`
 * 不参与运行期准入。新增这类端点必须二选一：补 `@AuthFlow('login')`（进 entry 账本），
 * 或逐条登记在这里（owner/reason），否则覆盖门禁硬失败。
 * 下面都是登录前基础设施：设备引导 / CAP / 签名握手 / RSA 公钥 / 公共配置 / 语言包 /
 * 匿名心跳 / refresh-token 登出 / OAuth 结果 SSE（频道绑定签名设备 cookie，不是登录入口）。
 */
export interface IAuthPublicClientTypeExemption {
  handler: string
  reason: string
  /** 维护归属（`auth-kernel/...`），到期复核时找人 */
  owner: string
  /** 到期日（严格 `YYYY-MM-DD`）；过期即门禁红，必须复核是否仍需豁免 */
  expiresAt: string
}

export const AUTH_PUBLIC_CLIENT_TYPE_EXEMPTIONS: readonly IAuthPublicClientTypeExemption[] = [
  {
    handler: 'AppController.getHello',
    reason: '匿名探活 `/`，设备引导之前必须可用',
    owner: 'auth-kernel/app-health',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'AppMonitorUserController.monitor',
    reason: '匿名在线心跳，userId 只认验签 AT',
    owner: 'auth-kernel/presence',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'AuthController.signout',
    reason: 'refresh-token 登出，身份来自 RT 行（每 realm 通用）',
    owner: 'auth-kernel/refresh',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'OAuthGiteeController.sse',
    reason: 'OAuth 结果流，频道绑定签名设备 cookie；不是登录入口',
    owner: 'auth-kernel/oauth',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'OAuthGithubController.sse',
    reason: 'OAuth 结果流，频道绑定签名设备 cookie；不是登录入口',
    owner: 'auth-kernel/oauth',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'SecurityCapController.getChallenge',
    reason: 'CAP challenge：登录前 PoW 前置，任何声明端都可参与',
    owner: 'auth-kernel/security-cap',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'SecurityCapController.getRedeem',
    reason: 'CAP redeem：同上',
    owner: 'auth-kernel/security-cap',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'SecurityRsaController.getPublicKey',
    reason: 'RSA 公钥材料，四端统一字段加密用（admin/desktop 匿名；native 登录后即可取）',
    owner: 'auth-kernel/security-rsa',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'SecuritySignController.initial',
    reason:
      '请求签名握手 PoP：注册/覆盖设备公钥（admin/desktop 签名 cookie；native 登录后 AT + x-device-id 绑定）',
    owner: 'auth-kernel/security-sign',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'SecuritySignController.getChallenge',
    reason:
      '请求签名握手 R2 PoP：签发一次性挑战（四端；admin/desktop 签名 cookie，native 登录后 AT + x-device-id 绑定）',
    owner: 'auth-kernel/security-sign',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'SecuritySignController.getAesKey',
    reason:
      '请求签名握手第二步：四端同一 deviceId 来源规则（admin/desktop cookie；native AT+header）',
    owner: 'auth-kernel/security-sign',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'SysDeviceController.initial',
    reason: '设备引导：签发 DEVICE_ID（必须在登录前）',
    owner: 'auth-kernel/device-bootstrap',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'SysUserPreferenceController.get',
    reason: '匿名读偏好返回默认值（JwtOptional 自助面）',
    owner: 'auth-kernel/user-preference',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'SysLangController.listPublic',
    reason: '登录前静态语言清单',
    owner: 'auth-kernel/i18n',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'SysLocaleController.getLocaleMessage',
    reason: '登录前静态语言包',
    owner: 'auth-kernel/i18n',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'AppSettingController.getPublicSettings',
    reason: '登录前公开配置',
    owner: 'auth-kernel/app-setting',
    expiresAt: '2027-12-31',
  },
  {
    handler: 'AuthRefreshController.refreshAccessTokenByRefreshToken',
    reason:
      "刷新入口：@AuthFlow('refresh') 的消费者是刷新 policy / RT 行（全端权威绑定），RealmGuard entry 只认 login",
    owner: 'auth-kernel/refresh',
    expiresAt: '2027-12-31',
  },
]

/** 明确**不**进入 entry 集合的 Public 端点（防 K3.5 回填时误标 `@AuthFlow`） */
export const AUTH_ENTRY_NON_ENTRY_ROUTES = [
  '/system/device/initial',
  '/security/cap/challenge',
  '/security/cap/redeem',
  '/security/sign/challenge',
  '/security/sign/initial',
  '/system/lang/list/public',
] as const

/** OAuth callback：端由 state 绑定，不标 `@AuthFlow` / `@RequireClientType` */
export const AUTH_ENTRY_OAUTH_CALLBACKS = [
  'OAuthGiteeController.callback',
  'OAuthGithubController.callback',
] as const
