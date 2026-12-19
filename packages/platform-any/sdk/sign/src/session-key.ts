/**
 * `sessionDataKey` 的 wire 校验/编码工具。
 *
 * 语义（唯一真源，勿与另外两个 key 混用）：
 * - `sessionKey`：已有会话**签名**根密钥（服务端已知；用于签名/HKDF 派生，不用于数据加密）。
 * - `sessionDataKey`：登录成功后由服务端统一签发的 **per-session 数据密钥**（独立随机 32B，
 *   base64url；所有认证方式、四端一致；server-visible，**不是对服务端的 E2E**；只在登录响应
 *   出现，refresh/MFA/rotate 不重发；不能当持久存储 KEK 根）。
 * - OPAQUE 库内部计算的 `exportKey` 不属于 walnut 登录响应/密钥体系，本包不使用、不暴露。
 *
 * 本文件只做 wire 格式校验与 base64url 编码；不承担任何 KDF/派生语义。
 */

/** `sessionDataKey` 的输出字节数（AES-256 根密钥强度）。 */
export const SESSION_DATA_KEY_BYTES = 32

/** `sessionDataKey` 的 base64url 文本长度（32 字节无 padding = 43 字符）。 */
export const SESSION_DATA_KEY_LENGTH = 43

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const BASE64URL_PATTERN = /^[\w-]{43}$/

/** 字节 → 无 padding base64url（`sessionDataKey` 的 wire 编码）。 */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let output = ''
  let index = 0
  for (; index + 2 < bytes.length; index += 3) {
    const chunk = (bytes[index]! << 16) | (bytes[index + 1]! << 8) | bytes[index + 2]!
    output += BASE64URL_ALPHABET[(chunk >> 18) & 63]!
    output += BASE64URL_ALPHABET[(chunk >> 12) & 63]!
    output += BASE64URL_ALPHABET[(chunk >> 6) & 63]!
    output += BASE64URL_ALPHABET[chunk & 63]!
  }
  const remaining = bytes.length - index
  if (remaining === 1) {
    const chunk = bytes[index]! << 16
    output += BASE64URL_ALPHABET[(chunk >> 18) & 63]!
    output += BASE64URL_ALPHABET[(chunk >> 12) & 63]!
  } else if (remaining === 2) {
    const chunk = (bytes[index]! << 16) | (bytes[index + 1]! << 8)
    output += BASE64URL_ALPHABET[(chunk >> 18) & 63]!
    output += BASE64URL_ALPHABET[(chunk >> 12) & 63]!
    output += BASE64URL_ALPHABET[(chunk >> 6) & 63]!
  }
  return output
}

/** 校验 wire 上的 `sessionDataKey`（32B、无 padding base64url、43 字符）。 */
export function isSessionDataKey(value: unknown): value is string {
  return typeof value === 'string' && BASE64URL_PATTERN.test(value)
}
