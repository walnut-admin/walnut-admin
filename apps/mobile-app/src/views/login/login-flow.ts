import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import type { MobileAuthCapabilities } from '@/api/capabilities'
import type { MobileOpaqueError } from '@/api/opaque'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { isOpaqueLoginEnabled } from '@/api/capabilities'
import { toMobileOpaqueError } from '@/api/opaque'

/** 登录方式：OTP 验证码 / 统一 OPAQUE 口令。 */
export type LoginMethod = 'otp' | 'password'

export interface LoginMethodAvailability {
  otp: boolean
  password: boolean
}

/** 密码入口由统一能力驱动（fail-closed：探测失败 / 未启用时不展示密码 tab）。 */
export function resolveLoginMethodAvailability(
  capabilities: MobileAuthCapabilities | null | undefined,
): LoginMethodAvailability {
  return {
    otp: true,
    password: isOpaqueLoginEnabled(capabilities),
  }
}

export function canSelectLoginMethod(
  method: LoginMethod,
  capabilities: MobileAuthCapabilities | null | undefined,
): boolean {
  return method === 'otp' || isOpaqueLoginEnabled(capabilities)
}

export interface PasswordLoginGuardInput {
  deviceReady: boolean
  submitting: boolean
  identifier: string
  password: string
}

/** 密码登录按钮可用性（登录不套新口令策略，只要求标识与口令非空）。 */
export function canSubmitPasswordLogin(input: PasswordLoginGuardInput): boolean {
  return (
    input.deviceReady &&
    !input.submitting &&
    input.identifier.trim() !== '' &&
    input.password.trim() !== ''
  )
}

const OPAQUE_ERROR_MESSAGES: Readonly<Record<MobileOpaqueError['code'], string>> = {
  INVALID_IDENTIFIER: '请输入用户名、邮箱或手机号',
  PASSWORD_REQUIRED: '请输入密码',
  INVALID_CREDENTIALS: '账号或密码错误',
  REALM_CONFLICT: '该账号无法通过当前方式登录，请联系管理员或稍后再试',
  RATE_LIMITED: '请求过于频繁，请稍后再试',
  CHANNEL_DISABLED: '密码登录已关闭',
  CHANNEL_UNAVAILABLE: '登录服务暂不可用，请稍后再试',
  SIGNUP_BANNED: '当前未开放新用户注册',
  ACCOUNT_BANNED: '账号已被禁用',
  DUPLICATE_SIGN_IN: '该设备已有会话，请稍后重试',
  SESSION_ENDED: '会话已结束，请重新登录',
  CLIENT_MISMATCH: '登录会话不匹配，请重新登录',
  SERVER_KEY_MISMATCH: '登录服务安全校验失败，请稍后重试',
  OPAQUE_UNAVAILABLE: '密码登录组件加载失败，请稍后重试',
  UNKNOWN: '登录失败，请稍后再试',
}

export function describeMobileOpaqueError(error: MobileOpaqueError): string {
  if (error.code === 'UNKNOWN' && error.message !== '') return error.message
  return OPAQUE_ERROR_MESSAGES[error.code]
}

export function describeOpaqueLoginError(error: unknown): string {
  return describeMobileOpaqueError(toMobileOpaqueError(error))
}

/** 登录成功后的 MFA 分流：不再按 realm 硬编码，按 AT payload + 策略提示判断。 */
export type PostLoginMfaDecision = 'home' | 'verify' | 'setup-required'

export const MFA_SETUP_REQUIRED_MESSAGE =
  '当前账号需要先完成 MFA 绑定，请先在 Web 端账号中心绑定 MFA 后再登录。'

/**
 * - `verify`：账号已绑定 MFA 且本次会话尚未完成第二因子验证；
 * - `setup-required`：端策略要求 MFA（`mfaSetupRequired=true`）但账号尚未绑定；
 * - `home`：无需 MFA 流程（含旧 token 无 claim）。
 */
export function resolvePostLoginMfaDecision(
  payload: IWalnutAdminAccessTokenPayload | null | undefined,
): PostLoginMfaDecision {
  if (!payload) return 'home'
  if (payload.mfaSetup === true && payload.mfaVerified !== true) return 'verify'
  if (payload.mfaSetup === false && payload.mfaSetupRequired === true) return 'setup-required'
  return 'home'
}

/** 登录页步骤：主登录表单 / 第二因子验证。 */
export type LoginStep = 'login' | 'mfa'

export const MFA_SESSION_ENDED_MESSAGE = '登录会话已失效，请重新登录后再完成两步验证。'

/** 会清空本地会话、令 MFA 步骤不可达的终态业务码（与 fetch-client 的 TERMINAL_AUTH_CODES 对齐）。 */
const MFA_SESSION_TERMINAL_HTTP_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
])

export interface MfaVerifyTransitionInput {
  ok: boolean
  error?: unknown
  /** 失败后本地会话是否仍存在（fetch-client 对终态 401 / 40109 会清态）。 */
  sessionPresent?: boolean
}

export interface MfaVerifyTransition {
  step: LoginStep
  navigateTo: 'home' | null
  error: string
  info: string
  clearCode: boolean
}

function httpErrorCodeOf(error: unknown): number | null {
  if (error === null || typeof error !== 'object' || !('code' in error)) return null
  const code = (error as { code?: unknown }).code
  return typeof code === 'number' && Number.isFinite(code) ? code : null
}

/**
 * 登录页 MFA 步骤的状态迁移：成功清输入回首页；非终态失败留在 MFA 可重试；
 * 终态失败（40102/40109/40121/40123/40124 或本地会话已清）退回登录步骤并提示，
 * 避免停在「后续请求全部 401」的不可达 MFA 页面。
 */
export function resolveMfaVerifyTransition(input: MfaVerifyTransitionInput): MfaVerifyTransition {
  if (input.ok) {
    return { step: 'mfa', navigateTo: 'home', error: '', info: '', clearCode: true }
  }

  const httpCode = httpErrorCodeOf(input.error)
  const sessionEnded =
    input.sessionPresent === false ||
    (httpCode !== null && MFA_SESSION_TERMINAL_HTTP_CODES.has(httpCode))

  if (sessionEnded) {
    return {
      step: 'login',
      navigateTo: null,
      error: MFA_SESSION_ENDED_MESSAGE,
      info: '',
      clearCode: true,
    }
  }

  const message =
    input.error instanceof Error && input.error.message !== ''
      ? input.error.message
      : '第二因子验证失败，请重试'
  return { step: 'mfa', navigateTo: null, error: message, info: '', clearCode: false }
}
