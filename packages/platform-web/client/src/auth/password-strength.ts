import { normalizePassword } from './password'

/**
 * 口令泄露 / 强度检查（k-anonymity）。
 *
 * 客户端只把 SHA-1 十六进制摘要的前 5 位发给服务端（`POST /auth/password/strength/check`），
 * 服务端只返回后缀 + 计数；完整摘要和明文永远不离开客户端。远端/网络不可用时 fail-open：
 * 允许继续提交并返回 `unavailable: true`，由调用方记录告警，只有命中泄露后缀才阻断。
 */

export const PASSWORD_STRENGTH_PREFIX_LENGTH = 5
export const PASSWORD_STRENGTH_SUFFIX_LENGTH = 35

const SHA1_K = new Uint32Array([0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6])

/** UTF-8 编码（不依赖 TextEncoder，保证 Capacitor WebView / jsdom / Node 结果一致） */
function utf8Bytes(input: string): Uint8Array {
  const bytes: number[] = []

  for (let index = 0; index < input.length; index += 1) {
    let codePoint = input.charCodeAt(index)

    if (codePoint >= 0xd800 && codePoint <= 0xdbff && index + 1 < input.length) {
      const next = input.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (next - 0xdc00)
        index += 1
      }
    }

    if (codePoint < 0x80) {
      bytes.push(codePoint)
    } else if (codePoint < 0x800) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f))
    } else if (codePoint < 0x10000) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      )
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      )
    }
  }

  return Uint8Array.from(bytes)
}

function rotateLeft(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0
}

/** 纯 JS SHA-1，返回大写 40 位十六进制。 */
export function computeSha1Hex(value: string): string {
  const bytes = utf8Bytes(value)
  const bitLength = bytes.length * 8
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)

  padded.set(bytes)
  padded[bytes.length] = 0x80

  const view = new DataView(padded.buffer)
  const highBits = Math.floor(bitLength / 0x100000000) >>> 0
  const lowBits = bitLength >>> 0
  view.setUint32(paddedLength - 8, highBits, false)
  view.setUint32(paddedLength - 4, lowBits, false)

  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0
  const words = new Uint32Array(80)

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4, false)
    }
    for (let index = 16; index < 80; index += 1) {
      words[index] = rotateLeft(
        words[index - 3]! ^ words[index - 8]! ^ words[index - 14]! ^ words[index - 16]!,
        1,
      )
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4

    for (let index = 0; index < 80; index += 1) {
      let f: number
      let k: number

      if (index < 20) {
        f = (b & c) | (~b & d)
        k = SHA1_K[0]!
      } else if (index < 40) {
        f = b ^ c ^ d
        k = SHA1_K[1]!
      } else if (index < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = SHA1_K[2]!
      } else {
        f = b ^ c ^ d
        k = SHA1_K[3]!
      }

      const temp = (rotateLeft(a, 5) + (f >>> 0) + e + k + words[index]!) >>> 0
      e = d
      d = c
      c = rotateLeft(b, 30)
      b = a
      a = temp
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }

  return [h0, h1, h2, h3, h4]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('')
    .toUpperCase()
}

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
  /** 是否拿到了可信的服务端响应（false 表示 fail-open 跳过） */
  checked: boolean
  /** 检查不可用（未注入 checker / 请求失败 / 响应畸形） */
  unavailable: boolean
  leaked: boolean
  /** 命中后缀的计数（未命中为 0） */
  count: number
  prefix: string
  suffix: string
  entries: PasswordStrengthEntry[]
  error?: unknown
}

export interface PasswordStrengthOptions {
  /** 检查不可用时的通知钩子（调用方可用它 console.warn，不阻断提交） */
  onUnavailable?: (error: unknown) => void
}

export class PasswordLeakedError extends Error {
  readonly code = 'PASSWORD_LEAKED'
  readonly prefix: string
  readonly suffix: string
  readonly count: number

  constructor(prefix: string, suffix: string, count: number) {
    super(`Password appears in breach corpus (count=${count})`)
    this.name = 'PasswordLeakedError'
    this.prefix = prefix
    this.suffix = suffix
    this.count = count
  }
}

function normalizeEntries(value: unknown): PasswordStrengthEntry[] | null {
  if (!Array.isArray(value)) return null

  const entries: PasswordStrengthEntry[] = []

  for (const item of value) {
    if (item === null || typeof item !== 'object') continue

    const suffix = (item as { suffix?: unknown }).suffix
    const count = (item as { count?: unknown }).count

    if (typeof suffix !== 'string' || typeof count !== 'number' || !Number.isFinite(count)) {
      continue
    }

    const normalizedSuffix = suffix.trim().toUpperCase()
    if (normalizedSuffix.length !== PASSWORD_STRENGTH_SUFFIX_LENGTH || count <= 0) continue

    entries.push({ suffix: normalizedSuffix, count: Math.floor(count) })
  }

  return entries
}

/**
 * 检查口令是否出现在泄露语料：只向 `checkPrefix` 发送 5 位大写 SHA-1 前缀。
 * 无 checker / 网络失败 / 响应畸形一律 fail-open（`leaked: false, unavailable: true`）。
 */
export async function checkPasswordStrength(
  password: string,
  checkPrefix?: PasswordPrefixChecker | null,
  options: PasswordStrengthOptions = {},
): Promise<PasswordStrengthResult> {
  const digest = computeSha1Hex(normalizePassword(password))
  const prefix = digest.slice(0, PASSWORD_STRENGTH_PREFIX_LENGTH)
  const suffix = digest.slice(PASSWORD_STRENGTH_PREFIX_LENGTH)
  const base = {
    checked: false,
    unavailable: false,
    leaked: false,
    count: 0,
    prefix,
    suffix,
    entries: [] as PasswordStrengthEntry[],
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

    return {
      ...base,
      checked: true,
      leaked: count > 0,
      count,
      entries,
    }
  } catch (error) {
    options.onUnavailable?.(error)
    return { ...base, unavailable: true, error }
  }
}

/** 命中泄露口令时抛 `PasswordLeakedError`；检查不可用仍 fail-open 返回结果。 */
export async function assertPasswordNotLeaked(
  password: string,
  checkPrefix?: PasswordPrefixChecker | null,
  options: PasswordStrengthOptions = {},
): Promise<PasswordStrengthResult> {
  const result = await checkPasswordStrength(password, checkPrefix, options)

  if (result.leaked) {
    throw new PasswordLeakedError(result.prefix, result.suffix, result.count)
  }

  return result
}
