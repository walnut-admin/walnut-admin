import type { PasswordPolicyErrorCode } from '@walnut/client/auth/password'
import type { IWalnutAdminOpaquePasswordStatus } from '@walnut/contract'
import { validatePasswordPolicy } from '@walnut/client/auth/password'

/**
 * app 自助页口令卡片的纯逻辑（状态机 + 表单校验），不依赖 Vue / Naive / store。
 *
 * - `usable`：可改密（旧口令 reauth → change-password）；
 * - 未设置 / 不可用（legacy 需重置）：走 OTP reauth → register；
 * - 表单校验复用 `@walnut/client/auth/password` 的本地策略（NFKC / 8..80 / 不等于标识）。
 */
export type SelfServicePasswordMode = 'change' | 'setup'

export type SelfServicePasswordStatusKey = 'usable' | 'resetRequired' | 'unset'

export function resolveSelfServicePasswordMode(
  status: IWalnutAdminOpaquePasswordStatus | null | undefined,
): SelfServicePasswordMode {
  return status?.usable === true ? 'change' : 'setup'
}

export function resolveSelfServicePasswordStatusKey(
  status: IWalnutAdminOpaquePasswordStatus | null | undefined,
): SelfServicePasswordStatusKey {
  if (status?.usable === true) return 'usable'
  if (status?.resetRequired === true) return 'resetRequired'
  if (status?.set === true) return 'resetRequired'
  return 'unset'
}

export interface SelfServicePasswordFormInput {
  mode: SelfServicePasswordMode
  currentPassword: string
  newPassword: string
  confirmPassword: string
  identifier?: string | null
}

export type SelfServicePasswordValidationCode =
  | 'currentRequired'
  | 'newRequired'
  | 'confirmRequired'
  | 'notMatch'
  | PasswordPolicyErrorCode

export interface SelfServicePasswordValidation {
  ok: boolean
  code: SelfServicePasswordValidationCode | null
}

export function validateSelfServicePasswordForm(
  input: SelfServicePasswordFormInput,
): SelfServicePasswordValidation {
  if (input.mode === 'change' && input.currentPassword.trim() === '') {
    return { ok: false, code: 'currentRequired' }
  }

  if (input.newPassword.length === 0) {
    return { ok: false, code: 'newRequired' }
  }

  if (input.confirmPassword.length === 0) {
    return { ok: false, code: 'confirmRequired' }
  }

  if (input.newPassword !== input.confirmPassword) {
    return { ok: false, code: 'notMatch' }
  }

  const policy = validatePasswordPolicy(input.newPassword, input.identifier)

  if (!policy.ok) {
    return { ok: false, code: policy.code ?? 'empty' }
  }

  return { ok: true, code: null }
}
