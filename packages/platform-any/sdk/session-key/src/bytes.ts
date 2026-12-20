/** 少量纯 JS 字节工具（不依赖 Buffer / atob；平台无关）。 */

const HEX = '0123456789abcdef'
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += HEX[(byte >> 4) & 0x0f]! + HEX[byte & 0x0f]!
  return out
}

/** 无 padding base64url（64B `r||s` → 86 字符）。 */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = ''
  const length = bytes.length
  let index = 0
  while (index + 2 < length) {
    const value = (bytes[index]! << 16) | (bytes[index + 1]! << 8) | bytes[index + 2]!
    out += BASE64URL_ALPHABET[(value >> 18) & 0x3f]! + BASE64URL_ALPHABET[(value >> 12) & 0x3f]!
    out += BASE64URL_ALPHABET[(value >> 6) & 0x3f]! + BASE64URL_ALPHABET[value & 0x3f]!
    index += 3
  }
  const remaining = length - index
  if (remaining === 1) {
    const value = bytes[index]!
    out += BASE64URL_ALPHABET[(value >> 2) & 0x3f]! + BASE64URL_ALPHABET[(value << 4) & 0x3f]!
  } else if (remaining === 2) {
    const value = (bytes[index]! << 8) | bytes[index + 1]!
    out += BASE64URL_ALPHABET[(value >> 10) & 0x3f]! + BASE64URL_ALPHABET[(value >> 4) & 0x3f]!
    out += BASE64URL_ALPHABET[(value << 2) & 0x3f]!
  }
  return out
}
