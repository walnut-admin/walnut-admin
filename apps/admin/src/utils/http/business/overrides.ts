import type { CodePolicyOverride, EndpointRule } from '@walnut/request/types'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
  SystemEndpointRoutes,
} from '@walnut/contract'
import {
  ALL_ERROR_CODES,
  getTerminalAuthErrorMessage,
  resolveErrorPresentation,
} from '@walnut/error-presentation'
import { DUPLICATE_AUTH_HEALED_MESSAGE } from '../interceptors/response/duplicateAuth'

/**
 * 走 `/not-allowed?type=…` 的码 —— **由 `@walnut/error-presentation` resolver 现算**（web surface），
 * 不再维护手写 `ADMIN_NOT_ALLOWED_ROUTE_MAP`（旧 12 码 map 已删；`type` 取 resolver 的
 * `notAllowedType`，见 `effects.ts#onForbidden`）。
 *
 * 与旧 map 的差异都是策略表定稿的结果：40606/40607 现在落 device-locked/device-blocked 专用页；
 * 40666 是 log-only 死码（reserved，不建 UI）；40605 只在 deviceReset 自愈失败回落时走到这里。
 * 这些码的 `request` 策略仍是 canonical forbidden（40111/42900 由下面的 `ADMIN_CODE_OVERRIDES` 改成
 * forbidden），这里只补一条旧行为兼容文案 `Not Allowed`（runtime 的流程信号之一）。
 */
export const ADMIN_NOT_ALLOWED_PRESENTATION_CODES: readonly number[] = ALL_ERROR_CODES.filter(
  (code) => resolveErrorPresentation({ code, surface: 'web' }).page === 'not-allowed',
)

/**
 * 错误由页面状态机内联承接的端点（四端错误码矩阵）：
 * - 扫码登录（`/auth/qr/*`）、本机一键登录 / 设备密钥对账（`/auth/device/*`）的错误由
 *   二维码页 / 设备确认页 / 扫码确认页 catch 后映射成页面态（含 40109 / 42901 / 50301 与网络重试）；
 * - 这些页面会自己展示 inline 文案，请求层再自动 toast 会重复（轮询失败尤其吵）。
 * 因此端点级 `silent:true`（只压 notify；refresh / sign 重放 / 自愈预算不受影响）。
 */
export const ADMIN_PAGE_OWNED_ERROR_PATHS: readonly string[] = [
  AuthRoutes.QR_TICKET,
  AuthRoutes.QR_STATUS,
  AuthRoutes.QR_SCAN,
  AuthRoutes.QR_CONFIRM,
  AuthRoutes.QR_CANCEL,
  AuthRoutes.QR_EXCHANGE,
  AuthRoutes.DEVICE_INTENT,
  AuthRoutes.DEVICE_INTENT_STATUS,
  AuthRoutes.DEVICE_INTENT_SUMMARY,
  AuthRoutes.DEVICE_INTENT_DETAIL,
  AuthRoutes.DEVICE_INTENT_ATTACH,
  AuthRoutes.DEVICE_INTENT_APPROVE,
  AuthRoutes.DEVICE_INTENT_DENY,
  AuthRoutes.DEVICE_INTENT_CLAIM,
  AuthRoutes.DEVICE_KEY,
  AuthRoutes.DEVICE_KEY_ROTATE,
  AuthRoutes.DEVICE_KEY_REVOKE,
  AuthRoutes.DEVICE_KEY_LIST,
]

/**
 * admin 兼容覆盖（行为对齐优先；裁决后逐项删除）：
 * 40100 legacy（只提示，不清态）；40111 / 42900 → forbidden；40113 re-key；固定文案保持字符串信号兼容；
 * 40102-rotate / 陈旧守卫 / 40116+40011+40012 预算 / 中间重试不 notify 是共享层安全收紧。
 * 40122 已裁决删除 legacy 终态 override，走 canonical capability-denied（保留会话、不 revoke/清态/跳登录）；
 * 旧回滚管线及 legacy 终态集合已删除，admin 只有 `@walnut/request` 这一条管线。
 */
export const ADMIN_CODE_OVERRIDES: readonly CodePolicyOverride[] = [
  { code: Code.UNAUTHORIZED, class: 'business', action: 'business', notify: 'auto' },
  {
    code: Code.UNAUTHORIZED_BOT_VERIFY_FAILED,
    class: 'forbidden',
    action: 'forbidden',
    reason: 'capjsTokenInvalid',
    notify: 'never',
  },
  {
    code: Code.TOO_MANY_REQUESTS,
    class: 'forbidden',
    action: 'forbidden',
    reason: 'tooManyRequests',
    notify: 'never',
  },
  { code: Code.UNAUTHORIZED_EXPIRED_SIGNATURE, invalidateSignMaterial: true },
  { code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, message: 'Refresh Token Expired' },
  { code: Code.UNAUTHORIZED_DUPLICATE_AUTH, message: DUPLICATE_AUTH_HEALED_MESSAGE },
  {
    code: Code.UNAUTHORIZED_CLIENT_MISMATCH,
    message: getTerminalAuthErrorMessage(Code.UNAUTHORIZED_CLIENT_MISMATCH),
  },
  {
    code: Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
    message: getTerminalAuthErrorMessage(Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED),
  },
  {
    code: Code.UNAUTHORIZED_RT_REUSE_DETECTED,
    message: getTerminalAuthErrorMessage(Code.UNAUTHORIZED_RT_REUSE_DETECTED),
  },
  // V3R-02：40127 仅在非 rotation_in_progress 时是终态（key_state_revoked / already_registered /
  // register_not_fresh / 缺 reason 等）；`rotation_in_progress` 是 rotate 的可回滚 / 可重试拒绝，
  // 由 @walnut/request 定型为 business（不清会话），这里只给专用文案、不套终态文案。
  {
    code: Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
    when: ({ meta }) => meta?.reason === 'rotation_in_progress',
    message: 'Rotation In Progress',
  },
  {
    code: Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
    when: ({ meta }) => meta?.reason !== 'rotation_in_progress',
    message: getTerminalAuthErrorMessage(Code.UNAUTHORIZED_SESSION_KEY_REVOKED),
  },
  { code: Code.UNAUTHORIZED_MFA_REQUIRED, message: 'MFA Required' },
  { code: Code.UNAUTHORIZED_MFA_VERIFY_FAILED, message: 'MFA Verified' },
  { code: Code.UNAUTHORIZED_ACCOUNT_LOCKED, message: 'User Locked' },
  // 路由集合统一文案：只有 `onForbidden` 返回 handled 的码才会走到这里（其余 forbidden 仍 toast）。
  ...ADMIN_NOT_ALLOWED_PRESENTATION_CODES.map((code): CodePolicyOverride => ({
    code,
    message: 'Not Allowed',
  })),
]

/**
 * admin 端点策略覆盖（合并默认表）：
 * - refresh / signout：会话生命周期；不自动 refresh/sign 重放/heal、静默（外层 catch 收口；revoke 传输带 endSession:'none'）。
 *   两者均显式 `sign:'none'`：refresh 无会话签名上下文（避免按 sk1 对成功信封验签）；signout
 *   在登出前已 revoke/清 sk1（原因见 SIGNOUT 规则 / J6）。
 * - SignFree 握手/引导族（device/initial、sign challenge/initial/aes-key/reset、rsa public-key、
 *   口令强度检查）：`sign:'none'`。
 * - aes-key：可刷新（40101）、不自动 sign 重放；端点非静默，但 `signAesKeyAPI` 请求级 `heal.crypto:false + notify:'none'`
 *   （F6：40012 归 `getSignAesKey` 重登记后重取，自愈成功不残留 toast）；签名由 SignFree 规则给定 none。
 */
export const ADMIN_ENDPOINTS: readonly EndpointRule[] = [
  // 登录意图（QR / device）页面自己的 inline 错误态：不重复全局 toast。
  ...ADMIN_PAGE_OWNED_ERROR_PATHS.map((path): EndpointRule => ({
    path,
    policy: { silent: true },
  })),
  // SignFree 握手/引导族（服务端 `@WalnutAdminGuardSignFree`）：冷启动无 aesKey，客户端不得签名
  // （signAdminBrowserRequest 对空 aesKey fail-closed）→ sign:'none'。只列 SignFree 端点；
  // 登录端点需 v3-pre 预签名，保持 sign:auto。
  ...[
    SystemEndpointRoutes.DEVICE_INITIAL,
    SecurityRoutes.SIGN_CHALLENGE,
    SecurityRoutes.SIGN_INITIAL,
    SecurityRoutes.SIGN_AES_KEY,
    SecurityRoutes.SIGN_RESET,
    SecurityRoutes.RSA_PUBLIC_KEY,
    // 口令强度 k-anonymity：服务端 SignFree，但已登录改密时仍会被调用。若按会话 sk1 签名，
    // 服务端 SignFree 不验会话签、回落设备层 kRespDevice，客户端却按 sk1 验签 → 40099；
    // 弱口令检查 caller fail-open，仍会误弹「响应完整性校验失败」。显式不签让响应走设备层。
    AuthRoutes.PASSWORD_STRENGTH_CHECK,
  ].map((path): EndpointRule => ({
    path,
    policy: { sign: 'none' },
  })),
  {
    path: AuthRoutes.REFRESH,
    policy: {
      // 刷新请求没有可用的会话签名上下文（SignFree）；响应由 shared response-sign 按无 sk 规则校验。
      sign: 'none',
      refresh: 'none',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
      sessionLifecycle: true,
      silent: true,
    },
  },
  {
    path: AuthRoutes.SIGNOUT,
    policy: {
      // SignFree（@Public + RT cookie）+ Signout 已先 revoke/清本地 sk1：还 auto 签名会 no-key → ensure
      // → challenge 40127 → terminal clearSession → Signout(false) 撞 Signout 单飞死锁，`/auth/signout`
      // 永不发出（J6）。故 sign:'none'。
      sign: 'none',
      refresh: 'none',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
      sessionLifecycle: true,
      silent: true,
    },
  },
  {
    path: SecurityRoutes.SIGN_AES_KEY,
    policy: {
      // sign 沿用默认表 / 上面 SignFree 规则的 none（曾误设 sign:'auto' → 冷启动空 aesKey fail-closed）。
      refresh: 'auto',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
      sessionLifecycle: false,
      // 端点保持非静默；`signAesKeyAPI` 请求级 `notify:'none'`（F6：40012 自愈不残留 toast）。
      silent: false,
    },
  },
  // Sign v3（ADR 0055）：`/auth/session-key/*` 不参与 40125/40126 自愈；challenge/register/status
  // 服务端 SignFree → 显式 sign:'none'（防 ensure 递归）；rotate/DELETE 走签名请求。
  ...[
    AuthRoutes.SESSION_KEY_CHALLENGE,
    AuthRoutes.SESSION_KEY_REGISTER,
    AuthRoutes.SESSION_KEY_STATUS,
  ].map((path): EndpointRule => ({
    path,
    policy: {
      sign: 'none',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
    },
  })),
  ...[AuthRoutes.SESSION_KEY, AuthRoutes.SESSION_KEY_ROTATE].map((path): EndpointRule => ({
    path,
    policy: {
      signRetry: 'none',
      duplicateAuthHeal: 'none',
    },
  })),
]
