/**
 * 请求签名 nonce（32 位小写十六进制，服务端 `NONCE_REGEX` 要求）。
 *
 * 两种现有口径都保留：
 * - `generateSignNonce(now)`：native 会话签名（mobile-app 现行）= 16 hex 时间戳 + 16 hex 随机；
 * - `generateNonce()`：浏览器 admin 现行 = 16 字节随机。
 *
 * nonce 不是秘密，只要求每次请求唯一；防重放由服务端 Redis 原子写入保证。
 * 优先 `globalThis.crypto.getRandomValues`，缺失时回落 `Math.random`（老 WebView / 小程序同步路径）。
 */

/** 服务端 `SignGuard` 的 nonce 形态：32 位十六进制（大小写不敏感）。 */
export const SIGN_NONCE_PATTERN = /^[0-9a-f]{32}$/i

/** 生成 16 位十六进制随机段（8 字节）；无 WebCrypto 时用两次 32 位随机拼接，避免超安全整数。 */
function randomHex16(): string {
  const cryptoApi = globalThis.crypto

  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(8)
    cryptoApi.getRandomValues(bytes)
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  }

  // 非安全上下文 / 老 WebView：两次 32 位随机各 8 hex，拼成 16 hex。
  const high = Math.floor(Math.random() * 0x1_0000_0000) >>> 0
  const low = Math.floor(Math.random() * 0x1_0000_0000) >>> 0
  return `${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`
}

/** native 会话签名 nonce：16 hex 时间戳 + 16 hex 随机（32 位十六进制）。 */
export function generateSignNonce(now = Date.now()): string {
  const timePart = Math.floor(now).toString(16).padStart(16, '0').slice(-16)
  return `${timePart}${randomHex16()}`
}

/** 浏览器（admin）签名 nonce：16 字节随机 → 32 位十六进制（与 `@walnut/utils/nonce` 同形）。 */
export function generateNonce(): string {
  const cryptoApi = globalThis.crypto

  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoApi.getRandomValues(bytes)
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  }

  let hex = ''
  for (let index = 0; index < 4; index += 1) {
    hex += (Math.floor(Math.random() * 0x1_0000_0000) >>> 0).toString(16).padStart(8, '0')
  }
  return hex
}

/** 判断字符串是否符合服务端 nonce 形态（32 位十六进制）。 */
export function isValidSignNonce(value: string): boolean {
  return SIGN_NONCE_PATTERN.test(value)
}
