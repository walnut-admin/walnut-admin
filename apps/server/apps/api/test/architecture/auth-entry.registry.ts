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
    handler: 'AppPasswordController.login',
    method: 'POST',
    route: '/auth/app/password/login',
    flow: 'login',
    // app realm 账号密码登录：只服务 miniapp / mobile-app（admin OPAQUE 入口不在本账本）
    realms: ['app'],
    clientTypes: ['miniapp', 'mobile-app'],
    owner: 'auth/app-password',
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
    clientTypes: ['admin-web', 'admin-desktop', 'admin-mobile'],
    owner: 'auth/opaque',
  },
  {
    handler: 'AuthOpaqueUserController.startLogin',
    method: 'POST',
    route: '/auth/opaque/user/login/start',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop', 'admin-mobile'],
    owner: 'auth/opaque',
  },
  {
    handler: 'AuthRefreshController.refreshAccessTokenByRefreshToken',
    method: 'POST',
    route: '/auth/refresh',
    flow: 'refresh',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app'],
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
    // M0b：admin-mobile 是 admin realm 的原生登录入口
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app'],
    owner: 'auth/otp',
  },
  {
    handler: 'OtpController.sendOtp',
    method: 'POST',
    route: '/auth/otp/send',
    flow: 'login',
    realms: ['admin', 'app'],
    clientTypes: ['admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app'],
    owner: 'auth/otp',
  },
  {
    handler: 'QrController.createTicket',
    method: 'POST',
    route: '/auth/qr/ticket',
    flow: 'login',
    // 匿名入口：realm 由声明的 clientType 推导（admin-web / admin-desktop）。
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/qr',
  },
  {
    handler: 'QrController.getStatus',
    method: 'POST',
    route: '/auth/qr/status',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/qr',
  },
  {
    handler: 'QrController.cancel',
    method: 'POST',
    route: '/auth/qr/cancel',
    flow: 'login',
    realms: ['admin'],
    clientTypes: ['admin-web', 'admin-desktop'],
    owner: 'auth/qr',
  },
  {
    handler: 'QrController.exchange',
    method: 'POST',
    route: '/auth/qr/exchange',
    flow: 'login',
    realms: ['admin'],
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

/** 明确**不**进入 entry 集合的 Public 端点（防 K3.5 回填时误标 `@AuthFlow`） */
export const AUTH_ENTRY_NON_ENTRY_ROUTES = [
  '/system/device/initial',
  '/security/cap/challenge',
  '/security/cap/redeem',
  '/security/sign/initial',
  '/system/lang/list/public',
] as const

/** OAuth callback：端由 state 绑定，不标 `@AuthFlow` / `@RequireClientType` */
export const AUTH_ENTRY_OAUTH_CALLBACKS = [
  'OAuthGiteeController.callback',
  'OAuthGithubController.callback',
] as const
