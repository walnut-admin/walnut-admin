import { CryptoError } from './errors'

/**
 * Cross-context-safe Uint8Array check (VM / iframe / worker arrays still pass the
 * strict runtime type gate; strings/numbers/null/ArrayBuffer/DataView do not).
 */
export function isUint8Array(value: unknown): value is Uint8Array {
  if (value instanceof Uint8Array) return true
  return (
    ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]'
  )
}

/** Byte array that always owns an `ArrayBuffer` (accepted by WebCrypto). */
export type Bytes = Uint8Array<ArrayBuffer>

/**
 * UTF-8 encode. `TextEncoder` / `TextDecoder` exist in browsers and Node 24,
 * and are not DOM-only APIs. No Node runtime globals are used.
 */
export function utf8ToBytes(text: string): Bytes {
  if (typeof text !== 'string') throw new CryptoError('invalid-input')
  return new TextEncoder().encode(text) as Bytes
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_LOOKUP = new Int16Array(128).fill(-1)
for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(index)] = index
}

/**
 * Standard Base64 (RFC 4648 §4: `+` / `/`, padded with `=`) — byte-for-byte
 * identical to the existing `btoa` / js-base64 wire encoding used by v1.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let output = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index] ?? 0
    const b1 = bytes[index + 1]
    const b2 = bytes[index + 2]

    output += BASE64_ALPHABET[b0 >> 2]
    output += BASE64_ALPHABET[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)]
    output += b1 === undefined ? '=' : BASE64_ALPHABET[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)]
    output += b2 === undefined ? '=' : BASE64_ALPHABET[b2 & 0x3f]
  }
  return output
}

/**
 * Strict standard Base64 decode. Rejects non-canonical alphabets (URL-safe
 * `-` / `_`), missing padding, whitespace, and malformed lengths with a typed
 * `invalid-input` error instead of silently dropping characters.
 */
export function base64ToBytes(input: string): Bytes {
  if (typeof input !== 'string') throw new CryptoError('invalid-input')
  if (input.length === 0) return new Uint8Array(0)
  if (input.length % 4 !== 0 || !/^[a-z0-9+/]*={0,2}$/i.test(input)) {
    throw new CryptoError('invalid-input')
  }

  const padding = input.endsWith('==') ? 2 : input.endsWith('=') ? 1 : 0
  if (padding > 0 && input.slice(0, -padding).includes('=')) {
    throw new CryptoError('invalid-input')
  }

  const output = new Uint8Array((input.length / 4) * 3 - padding)
  let outOffset = 0

  for (let index = 0; index < input.length; index += 4) {
    const c0 = input.charCodeAt(index)
    const c1 = input.charCodeAt(index + 1)
    const c2 = input.charCodeAt(index + 2)
    const c3 = input.charCodeAt(index + 3)

    const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : -1
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1
    if (v0 === undefined || v0 < 0 || v1 === undefined || v1 < 0) {
      throw new CryptoError('invalid-input')
    }

    output[outOffset++] = (v0 << 2) | (v1 >> 4)

    if (c2 === 0x3d) {
      if (c3 !== 0x3d || index + 4 !== input.length) throw new CryptoError('invalid-input')
      continue
    }

    const v2 = c2 < 128 ? BASE64_LOOKUP[c2] : -1
    if (v2 === undefined || v2 < 0) throw new CryptoError('invalid-input')
    output[outOffset++] = ((v1 & 0x0f) << 4) | (v2 >> 2)

    if (c3 === 0x3d) {
      if (index + 4 !== input.length) throw new CryptoError('invalid-input')
      continue
    }

    const v3 = c3 < 128 ? BASE64_LOOKUP[c3] : -1
    if (v3 === undefined || v3 < 0) throw new CryptoError('invalid-input')
    output[outOffset++] = ((v2 & 0x03) << 6) | v3
  }

  return output
}

const BASE64_FLEXIBLE_LOOKUP = (() => {
  const lookup = new Int16Array(128).fill(-1)
  for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
    lookup[BASE64_ALPHABET.charCodeAt(index)] = index
  }
  return lookup
})()

/**
 * Lenient Base64 → bytes for protocol wire material (sessionKey / SPKI / exportKey).
 * Accepts standard + URL-safe alphabets, optional `=` padding and whitespace; skips
 * malformed characters. Distinct from the strict `base64ToBytes` (v1 envelopes).
 */
export function base64ToBytesFlexible(input: string): Uint8Array {
  if (typeof input !== 'string') throw new CryptoError('invalid-input')
  const bytes: number[] = []
  let buffer = 0
  let bufferedBits = 0

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index)
    if (code === 0x3d) break // '='

    let value = code < 128 ? (BASE64_FLEXIBLE_LOOKUP[code] ?? -1) : -1
    if (value === -1) {
      // URL-safe alphabet (`-` / `_`) is equivalent to standard (`+` / `/`).
      if (code === 0x2d) value = 62
      else if (code === 0x5f) value = 63
      else continue // whitespace / other characters: ignored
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

/**
 * URL-safe Base64 without padding (RFC 4648 §5: `-` / `_`, no `=`).
 * P-256 wire encoding for SPKI DER and 64-byte raw signatures (strict both ways).
 */
export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * Strict URL-safe Base64 decode (no padding). Rejects standard Base64
 * characters (`+` / `/`), `=` padding, whitespace, impossible lengths, and
 * non-canonical trailing bits (`AB` and `AA` must not both decode to one byte).
 */
export function base64UrlToBytes(input: string): Bytes {
  if (typeof input !== 'string') throw new CryptoError('invalid-input')
  if (input.length === 0) return new Uint8Array(0)
  if (!/^[\w-]+$/.test(input)) throw new CryptoError('invalid-input')

  const remainder = input.length % 4
  if (remainder === 1) throw new CryptoError('invalid-input')

  const standard = input.replace(/-/g, '+').replace(/_/g, '/')
  const padded = standard + '='.repeat((4 - remainder) % 4)
  const output = base64ToBytes(padded)
  // Canonical check: reject alternate encodings of the final partial block.
  if (bytesToBase64Url(output) !== input) throw new CryptoError('invalid-input')
  return output
}

/** Concatenate byte arrays into one `ArrayBuffer`-backed `Uint8Array`. */
export function concatBytes(...parts: Uint8Array[]): Bytes {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.length
  }
  return output
}
