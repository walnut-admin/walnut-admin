import { AuthRoutes, SecurityRoutes, SystemEndpointRoutes } from '@walnut/contract'

/**
 * 小程序端路由分类（端点知识；策略动作仍归 `@walnut/request` 的 canonical 码表）。
 *
 * 这些集合只描述「哪些端点不走某类通用机制」，不重复响应码 → 动作的判断：
 *   · `CAP_BYPASS_URLS` —— CAP 原始通道，不带 X-Cap-Token（避免递归）；
 *   · `SIGN_FREE_URLS` —— 不参与 miniapp 签名的端点（登录 / 能力探测 / 刷新 / 登出 / signKey / CAP / 设备登记）；
 *   · `REFRESH_TOKEN_URLS` —— 允许携带 RT jti 的端点（刷新 / 登出 / 第二因子验证）。
 *
 * 旧拦截器（回滚路径）与新业务层适配器共用同一份分类，避免回滚时白名单漂移。
 */
export const CAP_BYPASS_URLS: ReadonlySet<string> = new Set([
  SecurityRoutes.CAP_CHALLENGE,
  SecurityRoutes.CAP_REDEEM,
])

/**
 * 不参与 miniapp 签名的端点：
 *   · 登录 / 绑定票据端点（服务端 SignFree，登录前没有 signKey），OTP send/verify 也在内；
 *   · 公开只读的能力探测（登录页 onLoad 拉取，无 AT / signKey）；
 *   · 刷新 / 登出（凭据是 AT + RT，不携带业务体）；
 *   · 设备登记（匿名端点）；
 *   · signKey 重发端点本身（否则「签它需要 signKey」死结）。
 * 其余业务端点只要已登录就必须带签名；未登录（无 AT）时也不签（没有密钥可签）。
 */
export const SIGN_FREE_URLS: ReadonlySet<string> = new Set([
  AuthRoutes.WECHAT_LOGIN,
  AuthRoutes.WECHAT_PHONE,
  AuthRoutes.OTP_SEND,
  AuthRoutes.OTP_VERIFY,
  AuthRoutes.OPAQUE_LOGIN_START,
  AuthRoutes.OPAQUE_LOGIN_FINISH,
  AuthRoutes.OPAQUE_LOGIN_CLIENT_ERROR,
  AuthRoutes.PASSWORD_STRENGTH_CHECK,
  AuthRoutes.APP_CAPABILITIES,
  AuthRoutes.CAPABILITIES,
  AuthRoutes.REFRESH,
  AuthRoutes.SIGNOUT,
  SecurityRoutes.CAP_CHALLENGE,
  SecurityRoutes.CAP_REDEEM,
  SecurityRoutes.SIGN_MINIAPP_KEY,
  SystemEndpointRoutes.DEVICE_INITIAL,
])

/**
 * 需要随请求携带 RT jti 的端点：
 * - refresh / signout：换新 AT 或撤当前 RT；
 * - 第二因子验证三端点：服务端 `AuthRefreshEntryGuard` 在轮换前校验并换锁 RT 行，
 *   原生端没有 cookie jar，必须走 `x-refresh-token` header（对齐 admin-native e2e）。
 */
export const REFRESH_TOKEN_URLS: ReadonlySet<string> = new Set([
  AuthRoutes.REFRESH,
  AuthRoutes.SIGNOUT,
  AuthRoutes.MFA_VERIFY,
  SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
  SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_VERIFY,
])
