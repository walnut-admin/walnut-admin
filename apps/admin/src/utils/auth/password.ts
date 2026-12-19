import type { PasswordPolicyErrorCode } from '@walnut/client/auth/password'
import type { PasswordPrefixChecker } from '@walnut/client/auth/password-strength'
import { assertPasswordPolicy, PasswordPolicyError } from '@walnut/client/auth/password'
import { assertPasswordNotLeaked, PasswordLeakedError } from '@walnut/client/auth/password-strength'
import { LOGIN_MAX_LENGTH, LOGIN_MIN_LENGTH } from '@walnut/contract'
import { checkPasswordStrengthAPI } from '@/api/auth/password'

/**
 * admin 侧口令提交前的统一校验（本地策略 + k-anonymity 泄露检查）。
 *
 * 泄露检查失败 / 网络不可用时由共享检查器 fail-open（允许继续，仅 console.warn）；
 * 只有策略不满足或命中泄露后缀时抛错，由表单层映射为可读文案。
 */
export const adminPasswordPrefixChecker: PasswordPrefixChecker = async (prefix) => {
  return await checkPasswordStrengthAPI({ prefix })
}

export async function assertAdminNewPasswordAcceptable(
  password: string,
  identifier?: string | null,
) {
  assertPasswordPolicy(password, identifier)

  const result = await assertPasswordNotLeaked(password, adminPasswordPrefixChecker)

  if (result.unavailable) {
    console.warn(
      '[auth] password strength check unavailable; continuing (fail-open)',
      result.error ?? '',
    )
  }

  return result
}

export function getAdminPasswordPolicyMessageKey(code: PasswordPolicyErrorCode): string {
  switch (code) {
    case 'empty':
    case 'whitespace':
      return 'app.auth.password.empty'
    case 'tooShort':
      return 'app.auth.password.tooShort'
    case 'tooLong':
      return 'app.auth.password.tooLong'
    case 'matchesIdentifier':
      return 'app.auth.password.matchesIdentifier'
  }
}

export interface AdminPasswordErrorMessage {
  key: string
  params?: Record<string, unknown>
}

/** 把共享口令校验错误映射为 i18n key（非口令错误返回 null，由调用方走原错误路径）。 */
export function resolveAdminPasswordErrorMessage(error: unknown): AdminPasswordErrorMessage | null {
  if (error instanceof PasswordPolicyError) {
    return {
      key: getAdminPasswordPolicyMessageKey(error.code),
      params: { min: LOGIN_MIN_LENGTH, max: LOGIN_MAX_LENGTH },
    }
  }

  if (error instanceof PasswordLeakedError) {
    return { key: 'app.auth.password.leaked' }
  }

  return null
}
