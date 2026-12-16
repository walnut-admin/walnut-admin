import { LOGIN_MAX_LENGTH, LOGIN_MIN_LENGTH } from '@walnut/contract'

/**
 * 小程序本地口令策略（与 admin / mobile-app 同口径，独立实现避免 platform-web 依赖）：
 * - NFKC 归一化（OPAQUE start/finish 与策略 / 强度检查必须看同一份字符串）；
 * - 登录只要求非空；设置 / 修改要求 8..80 且不等于账号标识（大小写不敏感）。
 */

export type PasswordPolicyErrorCode =
  | 'empty'
  | 'whitespace'
  | 'tooShort'
  | 'tooLong'
  | 'matchesIdentifier'

export interface PasswordPolicyValidation {
  ok: boolean
  code: PasswordPolicyErrorCode | null
  normalized: string
}

export class PasswordPolicyError extends Error {
  readonly code: PasswordPolicyErrorCode

  constructor(code: PasswordPolicyErrorCode) {
    super(`Password policy violation: ${code}`)
    this.name = 'PasswordPolicyError'
    this.code = code
  }
}

export function normalizePassword(password: string): string {
  return (typeof password === 'string' ? password : '').normalize('NFKC')
}

export function validatePasswordPolicy(
  password: string,
  identifier?: string | null,
): PasswordPolicyValidation {
  const normalized = normalizePassword(password)

  if (normalized.length === 0) {
    return { ok: false, code: 'empty', normalized }
  }

  if (normalized.trim().length === 0) {
    return { ok: false, code: 'whitespace', normalized }
  }

  if (normalized.length < LOGIN_MIN_LENGTH) {
    return { ok: false, code: 'tooShort', normalized }
  }

  if (normalized.length > LOGIN_MAX_LENGTH) {
    return { ok: false, code: 'tooLong', normalized }
  }

  const normalizedIdentifier =
    typeof identifier === 'string' ? normalizePassword(identifier.trim()) : ''

  if (
    normalizedIdentifier.length > 0 &&
    normalized.toLowerCase() === normalizedIdentifier.toLowerCase()
  ) {
    return { ok: false, code: 'matchesIdentifier', normalized }
  }

  return { ok: true, code: null, normalized }
}

/** 登录口令只需非空（不套 8..80 的创建策略，避免旧口令无法登录）。 */
export function validateLoginPassword(password: string): boolean {
  return normalizePassword(password).trim().length > 0
}

export function assertPasswordPolicy(password: string, identifier?: string | null): string {
  const validation = validatePasswordPolicy(password, identifier)
  if (!validation.ok) {
    throw new PasswordPolicyError(validation.code ?? 'empty')
  }
  return validation.normalized
}
