import type { AuthCapabilities } from '@/api/auth-capabilities'
import { isOpaqueLoginEnabled } from '@/api/auth-capabilities'
import { validateLoginPassword } from '@/utils/password-policy'

/**
 * 登录页密码模式纯逻辑（与 OTP 模式共存；密码入口仅在能力可用时展示）。
 */
export type LoginMode = 'otp' | 'password'

export interface PasswordLoginGuardInput {
  agreed: boolean
  identifier: string
  password: string
  loading: boolean
}

export function canSubmitPasswordLogin(input: PasswordLoginGuardInput): boolean {
  return (
    input.agreed &&
    input.identifier.trim().length > 0 &&
    validateLoginPassword(input.password) &&
    !input.loading
  )
}

/** 密码模式是否可用：统一能力探测成功且 carrier.opaqueClient + channels.opaque.enabled。 */
export function isPasswordModeAvailable(capabilities: AuthCapabilities | null): boolean {
  return isOpaqueLoginEnabled(capabilities)
}

/** 默认登录模式：OTP 全通道不可用且密码可用时落到 password，否则 otp。 */
export function resolveInitialLoginMode(input: {
  otpHasSelectableChannel: boolean
  passwordAvailable: boolean
}): LoginMode {
  if (!input.otpHasSelectableChannel && input.passwordAvailable) return 'password'
  return 'otp'
}
