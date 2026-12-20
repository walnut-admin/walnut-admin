import type { CodePolicyOverride, EndpointRule } from '@walnut/request/types'
import { getTerminalAuthErrorMessage } from '@walnut/client/auth-error'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
  SystemEndpointRoutes,
} from '@walnut/contract'
import { DUPLICATE_AUTH_HEALED_MESSAGE } from '../interceptors/response/duplicateAuth'

/** 40127 非 rotation 终态文案（会话 P-256 key revoked / 不可恢复 → 清会话重登）。 */
export const ADMIN_SESSION_KEY_REVOKED_MESSAGE = 'Session Key Revoked'

/**
 * admin 旧 not-allowed 路由集合（与旧 `response/interceptor.ts` 的 `notAllowedErrorCodeMap` 同集合）。
 * 40605（设备不支持）只有**自愈失败回落**时才会走到 onForbidden；自愈成功会重放。
 * 42900 / 40111 / 40666 等不在 canonical 的 forbidden 默认动作里，靠 `ADMIN_CODE_OVERRIDES` 映射到这里。
 */
export const ADMIN_NOT_ALLOWED_ROUTE_MAP: Readonly<Record<number, string>> = {
  [Code.UNAUTHORIZED_BOT_VERIFY_FAILED]: 'capjsTokenInvalid',
  [Code.NOT_ACCEPTABLE]: 'notAllowed',
  [Code.NOT_ACCEPTABLE_OS_UNSUPPORTED]: 'os',
  [Code.NOT_ACCEPTABLE_BROWSER_UNSUPPORTED]: 'browser',
  [Code.NOT_ACCEPTABLE_IP_BLOCKED]: 'ip',
  [Code.NOT_ACCEPTABLE_USER_AGENT_UNSUPPORTED]: 'userAgent',
  [Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED]: 'device',
  [Code.NOT_ACCEPTABLE_DEVICE_LOCKED]: 'deviceLocked',
  [Code.NOT_ACCEPTABLE_DEVICE_BANNED]: 'deviceBanned',
  [Code.NOT_ACCEPTABLE_RISK_TOO_HIGH]: 'riskTooHigh',
  [Code.TOO_MANY_REQUESTS]: 'tooManyRequests',
  [Code.NOT_ACCEPTABLE_BOT_DETECTED]: 'notAllowed',
}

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
  ...Object.keys(ADMIN_NOT_ALLOWED_ROUTE_MAP)
    .map(Number)
    .map((code): CodePolicyOverride => ({ code, message: 'Not Allowed' })),
]

/**
 * admin 端点策略覆盖（合并默认表）：
 *
 * - refresh / signout：会话生命周期 —— 不自动 refresh/sign 重放/heal、静默（外层 `handleRefreshFailure`
 *   或 `Signout` 的 catch 负责收口；revoke 传输另带 `endSession:'none'` 防自等待）；
 * - SignFree 握手/引导族（device/initial、sign challenge/initial/aes-key/reset、rsa public-key）：
 *   `sign:'none'`（冷启动无 aesKey，客户端不能签名；服务端 SignFree 放行）；
 * - aes-key：可刷新（40101）、不自动 sign 重放（防死结）、非静默（错误照旧提示）；签名由默认表给定为 none。
 */
export const ADMIN_ENDPOINTS: readonly EndpointRule[] = [
  // 登录意图（QR / device）页面自己的 inline 错误态：不重复全局 toast。
  ...ADMIN_PAGE_OWNED_ERROR_PATHS.map((path): EndpointRule => ({
    path,
    policy: { silent: true },
  })),
  // SignFree 握手 / 引导族：服务端 `@WalnutAdminGuardSignFree` 放行，**客户端不得签名**。
  // v2 请求签依赖 aesKey，而冷启动第一步（`/system/device/initial`）时 aesKey 尚未取得
  // （`signAdminBrowserRequest` 对空 aesKey fail-closed）→ 必须 sign:'none'，否则登录不可用。
  // 注意：只列 SignFree 端点；登录端点（OPAQUE start/finish 等）需要 v3-pre 预签名，保持 sign:auto。
  ...[
    SystemEndpointRoutes.DEVICE_INITIAL,
    SecurityRoutes.SIGN_CHALLENGE,
    SecurityRoutes.SIGN_INITIAL,
    SecurityRoutes.SIGN_AES_KEY,
    SecurityRoutes.SIGN_RESET,
    SecurityRoutes.RSA_PUBLIC_KEY,
  ].map((path): EndpointRule => ({
    path,
    policy: { sign: 'none' },
  })),
  {
    path: AuthRoutes.REFRESH,
    policy: {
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
      silent: false,
    },
  },
  // Sign v3（ADR 0055）：`/auth/session-key/*` 自身不参与 40125/40126/40129 自愈重放
  // （challenge/register 走 SignFree；rotate/revoke 是签名请求，失败由 manager / 调用方收口），
  // 防 ensure 内部请求再触发 heal 递归；40127 非 rotation 仍走 terminal（清会话回登录）。
  ...[
    AuthRoutes.SESSION_KEY,
    AuthRoutes.SESSION_KEY_CHALLENGE,
    AuthRoutes.SESSION_KEY_REGISTER,
    AuthRoutes.SESSION_KEY_ROTATE,
    AuthRoutes.SESSION_KEY_STATUS,
  ].map((path): EndpointRule => ({
    path,
    policy: {
      signRetry: 'none',
      duplicateAuthHeal: 'none',
    },
  })),
]
