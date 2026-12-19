/**
 * Capacitor Android WebView 的 WebCrypto 能力探测（mobile-app 端）。
 * - `crypto.subtle` 所需原语 + `crypto.getRandomValues` + TextEncoder/TextDecoder 全部存在，
 *   且不是明确的不安全上下文 → `webcrypto` 模式；
 * - 任一项缺失 / `isSecureContext === false` → `pure-js` 模式（`@walnut/crypto-sdk/rsa-purejs`
 *   + 纯 JS HKDF/HMAC/AES-GCM）；**仅此一次选择**，运行期操作失败不再降级（fail-closed）。
 * Capacitor 9 默认 `androidScheme=https`（release origin `https://localhost`）；dev
 * `http://localhost` 仍以运行时 `isSecureContext` 为准（AVD 实测见报告）。
 */

export type MobileCryptoMode = 'webcrypto' | 'pure-js'

/** WebCrypto 模式真正会调用的 subtle 方法（RSA keygen/OAEP、AES-GCM、HKDF、HMAC、SHA-256）。 */
export const MOBILE_REQUIRED_SUBTLE_METHODS = [
  'digest',
  'importKey',
  'deriveBits',
  'sign',
  'encrypt',
  'decrypt',
  'generateKey',
  'exportKey',
] as const

export interface MobileWebCryptoProbe {
  mode: MobileCryptoMode
  /** `globalThis.isSecureContext`；Node 单测环境下为 null（未知，不据此拒绝）。 */
  isSecureContext: boolean | null
  hasCrypto: boolean
  hasSubtle: boolean
  hasGetRandomValues: boolean
  hasTextEncoder: boolean
  subtleMethods: string[]
  missing: string[]
}

interface WebCryptoHost {
  isSecureContext?: boolean
  crypto?: {
    subtle?: Record<string, unknown>
    getRandomValues?: unknown
  } | null
  TextEncoder?: unknown
  TextDecoder?: unknown
}

export function probeMobileWebCrypto(
  host: WebCryptoHost = globalThis as unknown as WebCryptoHost,
): MobileWebCryptoProbe {
  let isSecureContext: boolean | null = null
  let hasCrypto = false
  let hasSubtle = false
  let hasGetRandomValues = false
  let hasTextEncoder = false
  const subtleMethods: string[] = []
  const missing: string[] = []

  try {
    isSecureContext = typeof host.isSecureContext === 'boolean' ? host.isSecureContext : null
    const candidate = host.crypto
    hasCrypto = candidate !== null && candidate !== undefined && typeof candidate === 'object'
    hasGetRandomValues = hasCrypto && typeof candidate?.getRandomValues === 'function'
    const subtle = candidate?.subtle
    hasSubtle = subtle !== null && subtle !== undefined && typeof subtle === 'object'
    hasTextEncoder =
      typeof host.TextEncoder === 'function' && typeof host.TextDecoder === 'function'

    if (hasSubtle && subtle !== null && subtle !== undefined) {
      for (const method of MOBILE_REQUIRED_SUBTLE_METHODS) {
        if (typeof (subtle as Record<string, unknown>)[method] === 'function') {
          subtleMethods.push(method)
        } else {
          missing.push(`subtle.${method}`)
        }
      }
    } else {
      missing.push('crypto.subtle')
    }
    if (!hasGetRandomValues) missing.push('crypto.getRandomValues')
    if (!hasTextEncoder) missing.push('TextEncoder/TextDecoder')
  } catch {
    // 任何探测异常都按不可用处理（prompt to fallback，绝不让坏 host 抛出）。
    missing.push('probe-exception')
  }

  const unavailable =
    isSecureContext === false ||
    !hasCrypto ||
    !hasSubtle ||
    !hasGetRandomValues ||
    !hasTextEncoder ||
    missing.length > 0

  return {
    mode: unavailable ? 'pure-js' : 'webcrypto',
    isSecureContext,
    hasCrypto,
    hasSubtle,
    hasGetRandomValues,
    hasTextEncoder,
    subtleMethods,
    missing,
  }
}
