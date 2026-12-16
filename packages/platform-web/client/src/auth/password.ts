import { LOGIN_MAX_LENGTH, LOGIN_MIN_LENGTH } from '@walnut/contract'

/**
 * 共享口令策略（admin / mobile-app 统一口径）。
 *
 * 口令在进入 OPAQUE 协议前统一做 NFKC 归一化：客户端 start / finish 两腿与本地策略、
 * 泄露检查必须看见同一个规范化字符串；否则兼容字符（全角等）会让口令证明与策略判定漂移。
 */

export type PasswordPolicyErrorCode =
  | 'empty'
  | 'whitespace'
  | 'tooShort'
  | 'tooLong'
  | 'matchesIdentifier'

export class PasswordPolicyError extends Error {
  readonly code: PasswordPolicyErrorCode

  constructor(code: PasswordPolicyErrorCode) {
    super(`Password policy violation: ${code}`)
    this.name = 'PasswordPolicyError'
    this.code = code
  }
}

export interface PasswordPolicyValidation {
  ok: boolean
  code: PasswordPolicyErrorCode | null
  /** NFKC 归一化后的口令（无论校验是否通过都返回，便于调用方复用同一份值） */
  normalized: string
}

/** 口令的唯一规范化入口：NFKC（全角 → 半角、兼容字符统一） */
export function normalizePassword(password: string): string {
  return (typeof password === 'string' ? password : '').normalize('NFKC')
}

/**
 * 本地口令策略（不依赖服务端，OPAQUE 服务端永远看不到明文）：
 * - 非空且不能是纯空白；
 * - 长度落在 `LOGIN_MIN_LENGTH..LOGIN_MAX_LENGTH`（contract 8..80）；
 * - 不能与账号标识（userName / email / phone）相同（大小写不敏感）。
 */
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

/** 校验并返回归一化口令；不满足策略时抛 `PasswordPolicyError`。 */
export function assertPasswordPolicy(password: string, identifier?: string | null): string {
  const validation = validatePasswordPolicy(password, identifier)

  if (!validation.ok) {
    throw new PasswordPolicyError(validation.code ?? 'empty')
  }

  return validation.normalized
}
