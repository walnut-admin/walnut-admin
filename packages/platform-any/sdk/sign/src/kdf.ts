/**
 * 浏览器端双因子签名的密钥派生（HKDF-SHA256）与 Base64 解码（纯 JS）。
 * 与 admin / 服务端逐字节对齐（`AuthSessionService.deriveApiSignKey`）：
 * sessionKeyBytes = base64decode(sessionKey); ikm = SHA-256(sessionKeyBytes);
 * salt = UTF-8(aesKey); info = UTF-8(hkdfInfo); derivedKey = HKDF-SHA256(ikm, salt, info, 32)。
 * 只依赖 Uint8Array，不依赖 atob / WebCrypto（小程序 / 原生 WebView 同样可跑）。
 * LINK: apps/docs/src/zh-CN/content/shared/sign-sdk.md
 */
import { hmacSha256Bytes, sha256Bytes, utf8Bytes } from './hmac-sha256'

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_LOOKUP = new Int16Array(128).fill(-1)
for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(index)] = index
}

/**
 * 标准 / URL-safe Base64 → 字节（容忍空白与缺省 padding）。
 * 与 admin 侧 `js-base64` 的 `Base64.toUint8Array` 对合法输入等价；非法字符直接跳过。
 */
export function base64ToBytes(input: string): Uint8Array {
  const bytes: number[] = []
  let buffer = 0
  let bufferedBits = 0

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index)
    if (code === 0x3d) break // '='

    let value = code < 128 ? (BASE64_LOOKUP[code] ?? -1) : -1
    if (value === -1) {
      // URL-safe 字母表（- / _）与标准字母表（+ / /）等价。
      if (code === 0x2d) value = 62
      else if (code === 0x5f) value = 63
      else continue // 空白 / 其他字符：忽略
    }

    buffer = (buffer << 6) | value
    bufferedBits += 6

    if (bufferedBits >= 8) {
      bufferedBits -= 8
      bytes.push((buffer >> bufferedBits) & 0xff)
    }
  }

  return Uint8Array.from(bytes)
}

/** RFC 5869 HKDF-SHA256（Extract + Expand），返回前 `length` 字节。`length` 上限 255×32。 */
export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length = 32,
): Uint8Array {
  if (!Number.isInteger(length) || length <= 0 || length > 255 * 32) {
    throw new RangeError(`[sign-sdk] invalid HKDF length: ${length}`)
  }

  // Extract：PRK = HMAC-SHA256(salt, ikm)
  const prk = hmacSha256Bytes(ikm, salt)
  const output = new Uint8Array(length)
  let previous: Uint8Array<ArrayBuffer> = new Uint8Array(0)
  let offset = 0
  let counter = 1

  while (offset < length) {
    const input = new Uint8Array(previous.length + info.length + 1)
    input.set(previous)
    input.set(info, previous.length)
    input[input.length - 1] = counter

    previous = hmacSha256Bytes(input, prk)
    const take = Math.min(previous.length, length - offset)
    output.set(previous.subarray(0, take), offset)
    offset += take
    counter += 1
  }

  return output
}

/** 与服务端 / admin 一致的默认 HKDF info（`WalnutAdminConstCryptoHKDFInfo.API_SIGN`）。 */
export const DEFAULT_BROWSER_SIGN_HKDF_INFO = 'walnut-admin-api-sign-v1'

/**
 * 由 admin 会话材料派生双因子 HMAC key（32 字节）。
 * 只在已登录（sessionKey 非空）时使用；未登录走单因子（直接用 aesKey）。
 */
export function deriveAdminSignKey(
  sessionKey: string,
  aesKey: string,
  hkdfInfo: string = DEFAULT_BROWSER_SIGN_HKDF_INFO,
): Uint8Array {
  const sessionKeyHash = sha256Bytes(base64ToBytes(sessionKey))
  return hkdfSha256(sessionKeyHash, utf8Bytes(aesKey), utf8Bytes(hkdfInfo), 32)
}
