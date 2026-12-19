import { normalizePassword } from './password-policy'
import { sha1Hex } from './sha1'

/**
 * 小程序口令强度 / 泄露检查（k-anonymity；只发送 SHA-1 前 5 位）。
 * 与 admin / mobile-app 同一口径；网络 / 响应异常 fail-open（不阻断设置流程）。
 */

export const PASSWORD_STRENGTH_PREFIX_LENGTH = 5
export const PASSWORD_STRENGTH_SUFFIX_LENGTH = 35

export interface PasswordStrengthEntry {
  suffix: string
  count: number
}

export interface PasswordStrengthResponse {
  prefix?: string
  entries: readonly PasswordStrengthEntry[]
}

export type PasswordPrefixChecker = (
  prefix: string,
) =>
  | Promise<PasswordStrengthResponse | null | undefined>
  | PasswordStrengthResponse
  | null
  | undefined

export interface PasswordStrengthResult {
  checked: boolean
  unavailable: boolean
  leaked: boolean
  count: number
  prefix: string
  suffix: string
  entries: PasswordStrengthEntry[]
  error?: unknown
}

export interface PasswordStrengthOptions {
  onUnavailable?: (error: unknown) => void
}

function normalizeEntries(value: unknown): PasswordStrengthEntry[] | null {
  if (!Array.isArray(value)) return null
  const entries: PasswordStrengthEntry[] = []
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    const suffix = (item as { suffix?: unknown }).suffix
    const count = (item as { count?: unknown }).count
    if (typeof suffix !== 'string' || typeof count !== 'number' || !Number.isFinite(count)) continue
    const normalizedSuffix = suffix.trim().toUpperCase()
    if (normalizedSuffix.length !== PASSWORD_STRENGTH_SUFFIX_LENGTH || count <= 0) continue
    entries.push({ suffix: normalizedSuffix, count: Math.floor(count) })
  }
  return entries
}

export function computePasswordSha1Prefix(password: string): {
  prefix: string
  suffix: string
} {
  const digest = sha1Hex(normalizePassword(password))
  return {
    prefix: digest.slice(0, PASSWORD_STRENGTH_PREFIX_LENGTH),
    suffix: digest.slice(PASSWORD_STRENGTH_PREFIX_LENGTH),
  }
}

export async function checkPasswordStrength(
  password: string,
  checkPrefix?: PasswordPrefixChecker | null,
  options: PasswordStrengthOptions = {},
): Promise<PasswordStrengthResult> {
  const { prefix, suffix } = computePasswordSha1Prefix(password)
  const base: PasswordStrengthResult = {
    checked: false,
    unavailable: false,
    leaked: false,
    count: 0,
    prefix,
    suffix,
    entries: [],
  }

  if (checkPrefix === undefined || checkPrefix === null) {
    return { ...base, unavailable: true }
  }

  try {
    const response = await checkPrefix(prefix)
    const entries = normalizeEntries(
      response !== null && typeof response === 'object'
        ? (response as { entries?: unknown }).entries
        : undefined,
    )
    if (entries === null) {
      const error = new Error('Invalid password strength response')
      options.onUnavailable?.(error)
      return { ...base, unavailable: true, error }
    }
    const matched = entries.find((entry) => entry.suffix === suffix)
    const count = matched !== undefined ? matched.count : 0
    return { ...base, checked: true, leaked: count > 0, count, entries }
  } catch (error) {
    options.onUnavailable?.(error)
    return { ...base, unavailable: true, error }
  }
}
