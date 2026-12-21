import type { Bytes } from './encoding'
import type { P256PrivateKeyJwk } from './p256-types'
import { sha256 } from '@noble/hashes/sha2.js'
import { base64UrlToBytes, bytesToBase64Url, isUint8Array, utf8ToBytes } from './encoding'
import { CryptoError } from './errors'

/**
 * Shared platform-neutral P-256 helpers: canonical SPKI parsing, point
 * validation (BigInt field math only; ECDSA stays in WebCrypto / noble),
 * fingerprint / kid, private-JWK normalization and signature codecs.
 * Wire profile: ADR 0055 §3.2 — canonical 91-byte SPKI → fp = sha256 hex,
 * kid = `sk1-` + base64url(hash[0..12]); raw 64-byte `r || s` signatures in
 * base64url; high-S accepted on verify.
 */

export const P256_ALGORITHM = 'ES256' as const
export const P256_CURVE = 'P-256' as const

/** Canonical P-256 SPKI DER length (26-byte prefix + 65-byte point). */
export const P256_SPKI_BYTES = 91
/** Uncompressed SEC 1 point length (`04 || X || Y`). */
export const P256_POINT_BYTES = 65
/** Raw ECDSA signature length (`r || s`, 32 bytes each). */
export const P256_SIGNATURE_BYTES = 64
/** base64url length of a raw P-256 signature (no padding). */
export const P256_SIGNATURE_BASE64URL_LENGTH = 86
export const P256_KID_PREFIX = 'sk1-' as const
export const P256_KID_BYTES = 12
export const P256_KID_LENGTH = 20
export const P256_FINGERPRINT_HEX_LENGTH = 64

/** `^sk1-[\w-]{16}$` — ADR 0055 §3.2. */
export const P256_KID_PATTERN = /^sk1-[\w-]{16}$/
/** `^[a-f0-9]{64}$` — lowercase hex SHA-256 of the SPKI DER. */
export const P256_FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/
/** `^[\w-]{86}$` — unpadded base64url of a raw 64-byte signature. */
export const P256_SIGNATURE_BASE64URL_PATTERN = /^[\w-]{86}$/

export interface P256PublicKeyFingerprint {
  readonly fp: string
  readonly kid: string
}

export interface ParsedP256Spki {
  /** Canonical 91-byte SPKI DER (a copy). */
  readonly der: Bytes
  /** Canonical SPKI DER, base64url without padding. */
  readonly spki: string
  /** Uncompressed point `04 || X || Y` (a copy of the SPKI tail). */
  readonly point: Bytes
}

export interface ParsedP256PrivateKeyJwk {
  readonly x: Bytes
  readonly y: Bytes
  readonly d: Bytes
  readonly point: Bytes
  readonly spki: string
  readonly fp: string
  readonly kid: string
}

/** Canonical P-256 SPKI prefix: SEQUENCE / AlgorithmIdentifier / BIT STRING header. */
const P256_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
])

/** P-256 field prime `p = 2^256 - 2^224 + 2^192 + 2^96 - 1`. */
const P256_FIELD_PRIME = BigInt(
  '0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff',
)
/** P-256 curve coefficient `b`. */
const P256_CURVE_B = BigInt('0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b')
/** P-256 group order `n`. */
const P256_ORDER = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551')

function invalidInput(): CryptoError {
  return new CryptoError('invalid-input', { stage: 'p256' })
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n
  for (let index = 0; index < bytes.length; index += 1) {
    value = (value << 8n) | BigInt(bytes[index] ?? 0)
  }
  return value
}

function bytesToHex(bytes: Uint8Array): string {
  let output = ''
  for (let index = 0; index < bytes.length; index += 1) {
    output += (bytes[index] ?? 0).toString(16).padStart(2, '0')
  }
  return output
}

export function equalP256Bytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  }
  return difference === 0
}

/**
 * Strict P-256 public-point check: 65-byte uncompressed `04 || X || Y`,
 * coordinates below `p`, and `y² = x³ - 3x + b (mod p)` (the point at infinity
 * has no uncompressed encoding, so the equation also excludes it).
 */
export function isValidP256Point(point: Uint8Array): boolean {
  if (point.length !== P256_POINT_BYTES || point[0] !== 0x04) return false
  const x = bytesToBigInt(point.subarray(1, 33))
  const y = bytesToBigInt(point.subarray(33, 65))
  if (x >= P256_FIELD_PRIME || y >= P256_FIELD_PRIME) return false
  const left = (y * y) % P256_FIELD_PRIME
  const xSquared = (x * x) % P256_FIELD_PRIME
  const xCubed = (xSquared * x) % P256_FIELD_PRIME
  const threeX = (3n * x) % P256_FIELD_PRIME
  const right = (xCubed - threeX + P256_CURVE_B) % P256_FIELD_PRIME
  return (right + P256_FIELD_PRIME) % P256_FIELD_PRIME === left
}

function decodeSpkiInput(input: unknown): Bytes {
  if (typeof input === 'string') {
    try {
      return base64UrlToBytes(input)
    } catch {
      throw invalidInput()
    }
  }
  if (isUint8Array(input)) return new Uint8Array(input)
  throw invalidInput()
}

/**
 * Strict canonical P-256 SPKI parser (base64url string or DER bytes): exact
 * 91-byte prefix + on-curve uncompressed point; rejects P-384/P-521/Ed25519/
 * RSA, compressed points, padding and non-canonical encodings (`invalid-input`).
 */
export function parseP256Spki(input: string | Uint8Array): ParsedP256Spki {
  const der = decodeSpkiInput(input)
  if (der.length !== P256_SPKI_BYTES) throw invalidInput()
  for (let index = 0; index < P256_SPKI_PREFIX.length; index += 1) {
    if (der[index] !== P256_SPKI_PREFIX[index]) throw invalidInput()
  }
  const point = new Uint8Array(der.subarray(P256_SPKI_PREFIX.length))
  if (!isValidP256Point(point)) throw invalidInput()
  return { der, spki: bytesToBase64Url(der), point }
}

/**
 * Encode a validated uncompressed point as canonical P-256 SPKI base64url.
 * Only used by the pure-JS provider after deriving a public point.
 */
export function p256SpkiFromUncompressedPoint(point: Uint8Array): string {
  if (!isValidP256Point(point)) throw invalidInput()
  const der = new Uint8Array(P256_SPKI_BYTES)
  der.set(P256_SPKI_PREFIX, 0)
  der.set(point, P256_SPKI_PREFIX.length)
  return bytesToBase64Url(der)
}

/** Predicate: `true` only for canonical, on-curve P-256 SPKI. Never throws. */
export function isP256Spki(value: unknown): boolean {
  if (typeof value !== 'string' && !isUint8Array(value)) return false
  try {
    parseP256Spki(value)
    return true
  } catch {
    return false
  }
}

function fingerprintFromDer(der: Uint8Array): P256PublicKeyFingerprint {
  const digest = sha256(der)
  return {
    fp: bytesToHex(digest),
    kid: `${P256_KID_PREFIX}${bytesToBase64Url(digest.subarray(0, P256_KID_BYTES))}`,
  }
}

/**
 * Derive `{ fp, kid }` from canonical P-256 SPKI (base64url string or DER).
 * Synchronous and platform-neutral (pure-JS SHA-256), so WebCrypto and
 * pure-JS callers get byte-identical values. Throws `invalid-input` (stage
 * `p256`) for anything `parseP256Spki` rejects.
 */
export function p256Fingerprint(input: string | Uint8Array): P256PublicKeyFingerprint {
  const parsed = parseP256Spki(input)
  return fingerprintFromDer(parsed.der)
}

/** Alias of `p256Fingerprint` (same function/value). */
export const publicKeyFingerprint = p256Fingerprint

/** Decode one JWK coordinate: strict unpadded base64url, exactly 32 bytes. */
function decodeJwkCoordinate(value: unknown): Bytes {
  if (typeof value !== 'string') throw invalidInput()
  let bytes: Bytes
  try {
    bytes = base64UrlToBytes(value)
  } catch {
    throw invalidInput()
  }
  if (bytes.length !== 32) throw invalidInput()
  return bytes
}

/**
 * Strict P-256 private-JWK parser: kty=EC, crv=P-256, 32-byte canonical x/y/d,
 * on-curve point, scalar in [1, n-1], alg absent or ES256. ext/key_ops/use are
 * advisory; the caller must still prove d matches (x, y).
 */
export function parseP256PrivateKeyJwk(jwk: unknown): ParsedP256PrivateKeyJwk {
  if (typeof jwk !== 'object' || jwk === null || Array.isArray(jwk)) throw invalidInput()
  const record = jwk as Record<string, unknown>
  if (record.kty !== 'EC' || record.crv !== P256_CURVE) throw invalidInput()
  if (record.alg !== undefined && record.alg !== P256_ALGORITHM) throw invalidInput()

  const x = decodeJwkCoordinate(record.x)
  const y = decodeJwkCoordinate(record.y)
  const d = decodeJwkCoordinate(record.d)

  const scalar = bytesToBigInt(d)
  if (scalar <= 0n || scalar >= P256_ORDER) throw invalidInput()

  const point = new Uint8Array(P256_POINT_BYTES)
  point[0] = 0x04
  point.set(x, 1)
  point.set(y, 33)
  if (!isValidP256Point(point)) throw invalidInput()

  const spki = p256SpkiFromUncompressedPoint(point)
  const der = base64UrlToBytes(spki)
  const { fp, kid } = fingerprintFromDer(der)
  return { x, y, d, point, spki, fp, kid }
}

/** Normalized JWK shape returned by `exportPrivateKeyJwk` on both providers. */
export function buildP256PrivateKeyJwk(
  x: Uint8Array,
  y: Uint8Array,
  d: Uint8Array,
): P256PrivateKeyJwk {
  if (x.length !== 32 || y.length !== 32 || d.length !== 32) throw invalidInput()
  return {
    kty: 'EC',
    crv: P256_CURVE,
    x: bytesToBase64Url(x),
    y: bytesToBase64Url(y),
    d: bytesToBase64Url(d),
    ext: true,
    key_ops: ['sign'],
    alg: P256_ALGORITHM,
  }
}

/** Strict raw-signature codec: 64 raw bytes, or an 86-char unpadded base64url. */
export function parseP256Signature(signature: unknown): Bytes {
  let raw: Bytes
  if (isUint8Array(signature)) {
    raw = new Uint8Array(signature)
  } else if (typeof signature === 'string') {
    if (!P256_SIGNATURE_BASE64URL_PATTERN.test(signature)) throw invalidInput()
    try {
      raw = base64UrlToBytes(signature)
    } catch {
      throw invalidInput()
    }
  } else {
    throw invalidInput()
  }
  if (raw.length !== P256_SIGNATURE_BYTES) throw invalidInput()
  return raw
}

/** Non-throwing variant for `verify` predicates. */
export function tryParseP256Signature(signature: unknown): Bytes | null {
  try {
    return parseP256Signature(signature)
  } catch {
    return null
  }
}

/** Strict message codec: UTF-8 string or `Uint8Array` (copied). */
export function normalizeP256Message(message: unknown): Bytes {
  if (typeof message === 'string') return utf8ToBytes(message)
  if (isUint8Array(message)) return new Uint8Array(message)
  throw invalidInput()
}

/** Non-throwing variant for `verify` predicates. */
export function tryNormalizeP256Message(message: unknown): Bytes | null {
  try {
    return normalizeP256Message(message)
  } catch {
    return null
  }
}
