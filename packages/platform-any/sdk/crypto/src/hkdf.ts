/**
 * RFC 5869 HKDF-SHA256 (Extract + Expand) on top of the pure-JS HMAC implementation.
 *
 * Pure JS / `Uint8Array` only: no WebCrypto, no TextEncoder, no Node globals —
 * available in miniapp app service and non-secure WebViews without `crypto.subtle`.
 * KAT vectors live in `hkdf.test.ts` (RFC 5869 A.1–A.3 + Node `hkdfSync`).
 */
import { hmacSha256Bytes } from './hmac-sha256'

/** HKDF-SHA256; returns the first `length` bytes (`length` cap 255 × 32). */
export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length = 32,
): Uint8Array {
  if (!Number.isInteger(length) || length <= 0 || length > 255 * 32) {
    throw new RangeError(`[crypto-sdk] invalid HKDF length: ${length}`)
  }

  // Extract: PRK = HMAC-SHA256(salt, ikm)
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
