/**
 * Cookie key base names (without environment-dependent __Secure-/__Host- prefix).
 * The prefix logic is server-side only — see libs/const/app/cookie.ts.
 *
 * Frontend consumers: use these exact keys when reading cookies set by the server.
 * The server always writes cookies with the appropriate prefix for the current environment.
 */
export const WalnutAdminConstCookieKeys = {
  /** Device fingerprint identifier */
  DEVICE_ID: 'DEVICE_ID',
  /** CAP.js CAPTCHA token */
  CAPJS_TOKEN: 'CAPJS_TOKEN',
  /** Refresh token JTI (JWT ID) */
  RT_JTI: 'RT_JTI',
  /** Request signature ticket */
  SIGN_TICKET: 'SIGN_TICKET',
} as const

/**
 * 非浏览器端的凭据通道。
 *
 * Web / 桌面壳继续用 HttpOnly cookie；小程序 / 原生 App 没有 cookie jar，改用
 * header 交付 deviceId 与 refresh token（jti）。刷新/登出共用同一套轮换与撤销语义。
 */
export const WalnutAdminConstAuthHeaderKeys = {
  /** 服务端签发的 deviceId（d1_...） */
  DEVICE_ID: 'x-device-id',
  /** refresh token 的 jti（登录/刷新响应体同名字段回传） */
  REFRESH_TOKEN: 'x-refresh-token',
  /** 客户端形态声明（admin-web / admin-desktop / miniapp / mobile-app） */
  CLIENT_TYPE: 'x-client-type',
  /** CAP.js token 的无 cookie transport（浏览器 / 桌面仍优先用签名 cookie CAPJS_TOKEN） */
  CAP_TOKEN: 'x-cap-token',
} as const

/** 刷新令牌的 body 字段（非浏览器端可用 body 替代 header） */
export const WalnutAdminConstRefreshTokenBodyField = 'refreshToken'
