import type { CodePolicyOverride, EndpointRule } from '@walnut/request/types'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
  SystemEndpointRoutes,
} from '@walnut/contract'
import { splitPathAndQuery } from '@walnut/utils/sign-raw'

/**
 * mobile-app 的请求策略覆盖（纯数据，不含传输 / 存储 / UI）。
 *
 * 共享层 `@walnut/request` 的 canonical 码表与端点默认表已覆盖绝大部分场景；这里只保留
 * 端差异：哪些端点不参与浏览器式签名（登录 / 刷新 / RSA 握手）、哪些端点带 `x-refresh-token`、哪些端点跳过 CAP、
 * 以及 40100 的 mobile legacy（旧端只抛错不清态）。
 */

/**
 * 刷新 / 登出 / 设备登记 / 登录入口 / CAP 自助端点 / RSA 握手端点：不参与浏览器式请求签名
 * （登录前免签；握手自身在拿到 aesKey 前不可能带签）。登录成功后的业务请求一律双因子签名。
 * 旧 `/security/sign/miniapp/key` 已退役，不在列表里（不会调用）。
 */
export const MOBILE_UNSIGNED_PATHS: ReadonlySet<string> = new Set([
  AuthRoutes.OTP_SEND,
  AuthRoutes.OTP_VERIFY,
  AuthRoutes.OPAQUE_LOGIN_START,
  AuthRoutes.OPAQUE_LOGIN_FINISH,
  AuthRoutes.OPAQUE_LOGIN_CLIENT_ERROR,
  AuthRoutes.REFRESH,
  AuthRoutes.SIGNOUT,
  AuthRoutes.CAPABILITIES,
  AuthRoutes.APP_CAPABILITIES,
  AuthRoutes.PASSWORD_STRENGTH_CHECK,
  SecurityRoutes.CAP_CHALLENGE,
  SecurityRoutes.CAP_REDEEM,
  SecurityRoutes.SIGN_CHALLENGE,
  SecurityRoutes.SIGN_INITIAL,
  SecurityRoutes.SIGN_AES_KEY,
  SystemEndpointRoutes.DEVICE_INITIAL,
  // Sign v3 会话 key 生命周期：challenge / register / status 是 SignFree（要登记 key 才能签、
  // 要签才能登记 → 不能参与请求签）；rotate / revoke 是正常已签名请求，不在本表。
  AuthRoutes.SESSION_KEY_CHALLENGE,
  AuthRoutes.SESSION_KEY_REGISTER,
  AuthRoutes.SESSION_KEY_STATUS,
])

/**
 * 需要随请求带 `x-refresh-token`（RT jti）的端点：**仅第二因子验证三端点**。
 * 服务端 `AuthRefreshEntryGuard` 在轮换前校验并换锁 RT 行；原生端没有 cookie jar，
 * 且这三个端点的 body 是 `{ code, trusted }`（没有 refreshToken 字段），必须走 header。
 *
 * refresh / signout **只走 body.refreshToken**（服务端三通道 cookie → header → body，
 * body 是原生端协议真源）：不再同时发 header，避免同一 RT 在一条请求里出现两次。
 */
export const MOBILE_REFRESH_TOKEN_HEADER_PATHS: ReadonlySet<string> = new Set([
  AuthRoutes.MFA_VERIFY,
  SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
  SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_VERIFY,
])

/** CAP challenge / redeem 自身不参与 CAP 重试（避免求解递归）。 */
export const MOBILE_CAP_BYPASS_PATHS: ReadonlySet<string> = new Set([
  SecurityRoutes.CAP_CHALLENGE,
  SecurityRoutes.CAP_REDEEM,
])

function pathname(path: string): string {
  return splitPathAndQuery(path).path
}

export function isMobileUnsignedPath(path: string): boolean {
  return MOBILE_UNSIGNED_PATHS.has(pathname(path))
}

export function isMobileRefreshTokenHeaderPath(path: string): boolean {
  return MOBILE_REFRESH_TOKEN_HEADER_PATHS.has(pathname(path))
}

export function isMobileCapBypassPath(path: string): boolean {
  return MOBILE_CAP_BYPASS_PATHS.has(pathname(path))
}

/**
 * mobile 端覆盖：
 * - 40100（unauthenticated）旧端只抛错、不清态（canonical 为 terminal）—— 与 admin 的
 *   `ADMIN_CODE_OVERRIDES` 同样保留旧语义，避免登录入口等场景被当作会话终态处理。
 * - 40113（Round6 server：缺 aesKey；40112 是时间戳/验签失败）→ 也需要失效本地 aesKey 并
 *   重新握手（handshake 会重取 `/sign/aes-key`）后重放一次；否则只重放旧 aesKey 必然再 40113。
 * 其余码走 canonical：40122 保留会话、40114/40115/40118 由页面按错误码呈现、
 * 40112/40113 自愈重放（耗尽由 `signRetryExhausted: 'business'` 保留旧的不清态行为）。
 */
export const MOBILE_CODE_OVERRIDES: readonly CodePolicyOverride[] = [
  { code: Code.UNAUTHORIZED, class: 'business', action: 'business', notify: 'auto' },
  {
    code: Code.UNAUTHORIZED_EXPIRED_SIGNATURE,
    invalidateSignMaterial: true,
  },
]

/**
 * 这些 unsigned 端点允许外层 40101 刷新后重试：RSA 握手三端点（challenge / initial / aes-key）。
 * 注意 server `/sign/*` 是 optional JWT：过期 AT 可能被吞成匿名后 40605，由 handshake 捕获并
 * 主动 refresh 一次再重试（见 crypto/mobile-crypto-session.ts）。
 */
const REFRESH_CAPABLE_UNSIGNED_PATHS: ReadonlySet<string> = new Set([
  SecurityRoutes.SIGN_CHALLENGE,
  SecurityRoutes.SIGN_INITIAL,
  SecurityRoutes.SIGN_AES_KEY,
  // Sign v3：challenge / register / status 需要有效 AT（40101 走既有 refresh 后重放）。
  AuthRoutes.SESSION_KEY_CHALLENGE,
  AuthRoutes.SESSION_KEY_REGISTER,
  AuthRoutes.SESSION_KEY_STATUS,
])

/**
 * mobile 端点覆盖（与 `DEFAULT_ENDPOINT_RULES` 合并）：
 * - 所有 `MOBILE_UNSIGNED_PATHS`：`sign:'none'`，不触发重签（`signRetry:'none'`）—— 保持旧
 *   `UNSIGNED_PATHS` 的 wire（登录前 / 刷新 / signout / RSA 握手不带 `X-Sign`）；
 * - 除 RSA 握手三端点外的 unsigned 路径：`refresh:'none'`；
 * - CAP challenge/redeem：`auth:'auto'`（旧端有会话时仍带 Authorization；仅跳过 CAP token
 *   与 CAP 重试）；旧 fetch-client 对 CAP 响应同样按信封解析（不是 raw）——保留 envelope，
 *   `capRetry:'none'` 继承默认表。
 */
export const MOBILE_ENDPOINT_RULES: readonly EndpointRule[] = [
  ...[...MOBILE_UNSIGNED_PATHS].map((path): EndpointRule => ({
    path,
    policy: {
      sign: 'none',
      signRetry: 'none',
      ...(REFRESH_CAPABLE_UNSIGNED_PATHS.has(path) ? {} : { refresh: 'none' }),
      ...(MOBILE_CAP_BYPASS_PATHS.has(path) ? { auth: 'auto', response: 'envelope' as const } : {}),
    },
  })),
  {
    // R2-B reset 的 40119 没有 challengeId（仅 fresh-login / 显式内联凭据），
    // 不交给通用 step-up 页；签名通道可能正坏着，必须免签。
    // 注：EndpointPolicy 没有 `notify` 字段（那是 CodePolicy 的）；静默用 `silent: true`。
    path: SecurityRoutes.SIGN_RESET,
    policy: { sign: 'none', signRetry: 'none', stepUpRetry: 'none', silent: true },
  },
  // Sign v3 生命周期端点（同 admin）：40125–40129 / 40112 不由请求层自愈重放，失败交回 SDK manager /
  // 调用方收口（rotate 40127 rotation_in_progress 走 business；非 rotation 仍 terminal）。防 ensure /
  // rotate / revoke 内部请求递归；rotate / revoke 的预签请求另由 transport 设 `sign:'none'`。
  ...[
    AuthRoutes.SESSION_KEY,
    AuthRoutes.SESSION_KEY_CHALLENGE,
    AuthRoutes.SESSION_KEY_REGISTER,
    AuthRoutes.SESSION_KEY_ROTATE,
    AuthRoutes.SESSION_KEY_STATUS,
  ].map((path): EndpointRule => ({
    path,
    policy: { signRetry: 'none', duplicateAuthHeal: 'none' },
  })),
]
