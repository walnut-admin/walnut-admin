/**
 * 内部小工具（不进入公开导出面）：时钟 / 随机 / 形状判定。
 */
import type { DeviceClockPort } from './ports'

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Cross-context-safe Uint8Array 判定（VM / iframe / worker 数组也通过）。 */
export function isBytes(value: unknown): value is Uint8Array {
  if (value instanceof Uint8Array) return true
  return (
    ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]'
  )
}

/** 归一 `DeviceClockPort | (() => number)`；缺省 `Date.now`。 */
export function resolveDeviceNow(clock?: DeviceClockPort | (() => number)): () => number {
  if (clock === undefined) return () => Date.now()
  if (typeof clock === 'function') return clock
  return () => clock.now()
}

/** 缺省随机源：`globalThis.crypto.getRandomValues`（Web / Node 24）；没有则抛错（绝不 Math.random）。 */
export function defaultDeviceRandomBytes(length: number): Uint8Array {
  const host = globalThis as unknown as {
    crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array }
  }
  const getRandomValues = host.crypto?.getRandomValues
  if (typeof getRandomValues !== 'function') {
    throw new TypeError('globalThis.crypto.getRandomValues is unavailable')
  }
  const bytes = new Uint8Array(length)
  if (length === 0) return bytes
  return getRandomValues.call(host.crypto, bytes)
}

const PUBLIC_KEY_HEADER = '-----BEGIN PUBLIC KEY-----'
const PUBLIC_KEY_FOOTER = '-----END PUBLIC KEY-----'

/**
 * 是否是 SPKI 公钥 PEM（只做形状判定；不解析模数 —— 具体密码学校验由 server / provider 负责）。
 * 长度只做防呆（头尾完整 + 非空内容），允许测试替身的短占位 PEM；真实 RSA-2048 SPKI 约 450 字符。
 */
export function looksLikeSpkiPem(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const pem = value.trim()
  if (pem.length < 40 || pem.length > 8192) return false
  if (!pem.startsWith(PUBLIC_KEY_HEADER) || !pem.endsWith(PUBLIC_KEY_FOOTER)) return false
  return !pem.includes('PRIVATE KEY')
}

/** 公钥 PEM 等价比较键（server 侧会 trim；客户端同口径）。 */
export function normalizePublicKeyPem(value: string): string {
  return value.trim()
}
