import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import type { MobileAuthCapabilities } from '@/api/capabilities'
import type { MobileOpaqueError } from '@/api/opaque'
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
