import type { CodePolicyOverride, EndpointRule } from '@walnut/request/types'
import { getTerminalAuthErrorMessage } from '@walnut/client/auth-error'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import { DUPLICATE_AUTH_HEALED_MESSAGE } from '../interceptors/response/duplicateAuth'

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
 * admin 兼容覆盖（行为对齐优先；裁决后逐项删除）：
 * 40100 legacy（只提示，不清态）；40111 / 42900 → forbidden；40113 re-key；固定文案保持字符串信号兼容；
 * 40102-rotate / 陈旧守卫 / 40116+40011+40012 预算 / 中间重试不 notify 是共享层安全收紧。
 * 40122 已裁决删除 legacy 终态 override，走 canonical capability-denied（保留会话、不 revoke/清态/跳登录）；
 * 仅旧回滚管线（`USE_LEGACY_INTERCEPTORS=true`）保留 legacy 终态（见 `response/interceptor.ts`）。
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
 * - aes-key（signKey）：保留旧语义 —— 可刷新（40101）、不自动 sign 重放（防死结）、正常签名、错误照旧提示。
 */
export const ADMIN_ENDPOINTS: readonly EndpointRule[] = [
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
      sign: 'auto',
      refresh: 'auto',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
      sessionLifecycle: false,
      silent: false,
    },
  },
]
