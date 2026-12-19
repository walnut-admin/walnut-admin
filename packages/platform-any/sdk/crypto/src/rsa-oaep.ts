import type { Bytes } from './encoding'
import type { CryptoProvider, CryptoProviderInput } from './provider'
import { base64ToBytes, bytesToBase64, isUint8Array, utf8ToBytes } from './encoding'
import { CryptoError, isCryptoError } from './errors'
import { assertSubtleMethod, resolveCryptoProvider } from './provider'

/**
 * RSA-OAEP-SHA256 primitives (v1 profile: 2048-bit modulus, exponent 65537,
 * SHA-256 for both OAEP digest and MGF1, 190-byte plaintext limit).
 *
 * PEM encoding matches the existing admin / server key records byte-for-byte:
 * public = SPKI (`-----BEGIN PUBLIC KEY-----`, 64-char lines),
 * private = PKCS#8 (`-----BEGIN PRIVATE KEY-----`, 64-char lines).
 */

export const RSA_OAEP_MODULUS_LENGTH = 2048
export const RSA_OAEP_SHARED_EXPONENT = 65537
export const RSA_OAEP_HASH = 'SHA-256' as const
/** 2048-bit OAEP-SHA256 max plaintext: 256 - 2*32 - 2 = 190 bytes. */
export const RSA_OAEP_MAX_PLAINTEXT_LENGTH = 190

export interface RsaOaepKeyOptions {
  crypto?: CryptoProviderInput
}

export interface RsaKeyImportOptions extends RsaOaepKeyOptions {
  /**
   * Whether an imported PEM key may be exported again via `exportKeyToPem`.
   * Default `false` (least privilege). The RsaProvider imports public keys as
   * extractable (they are public) and only makes private keys extractable when
   * the caller explicitly asks.
   */
  extractable?: boolean
}

export interface GenerateRsaOaepKeyPairOptions extends RsaOaepKeyOptions {
  /** Default `false` (least privilege). Use `generateRsaOaepKeyPairPem` to export PEM. */
  extractable?: boolean
  /** Default and v1 value: 2048. Smaller moduli are rejected. */
  modulusLength?: number
}

export interface RsaOaepKeyPairPem {
  publicKey: string
  privateKey: string
}

/** Structural key pair (avoids depending on the DOM-only `CryptoKeyPair` global). */
export interface RsaOaepKeyPair {
  publicKey: CryptoKey
  privateKey: CryptoKey
}

interface RsaOaepKeyAlgorithm {
  name?: string
  modulusLength?: number
  hash?: { name?: string }
  publicExponent?: Uint8Array | number[]
}

/**
 * v1 profile invariant: RSA >= 2048-bit and public exponent 65537. Enforced on
 * every CryptoKey that reaches encrypt / decrypt, including imported PEMs and
 * caller-supplied CryptoKeys — not only on generation.
 */
function assertRsaOaepProfile(algorithm: RsaOaepKeyAlgorithm): void {
  if (algorithm.modulusLength !== undefined) {
    if (
      !Number.isInteger(algorithm.modulusLength) ||
      algorithm.modulusLength < RSA_OAEP_MODULUS_LENGTH ||
      algorithm.modulusLength % 8 !== 0
    ) {
      throw new CryptoError('invalid-input', { stage: 'rsa' })
    }
  }
  if (algorithm.publicExponent !== undefined) {
    let exponent: number[]
    try {
      exponent = Array.from(algorithm.publicExponent as ArrayLike<number>)
    } catch {
      throw new CryptoError('invalid-input', { stage: 'rsa' })
    }
    if (exponent.length !== 3 || exponent[0] !== 1 || exponent[1] !== 0 || exponent[2] !== 1) {
      throw new CryptoError('invalid-input', { stage: 'rsa' })
    }
  }
}

function isCryptoKeyLike(value: unknown): value is CryptoKey {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    'algorithm' in value &&
    'usages' in value
  )
}

/**
 * Provider-only helper: validate an existing CryptoKey against the v1
 * RSA-OAEP profile without importing it. Not re-exported from the package
 * entry (internal sharing with `rsa-provider.ts`).
 */
export function assertRsaOaepCryptoKey(key: unknown, type: 'public' | 'private'): void {
  if (!isCryptoKeyLike(key)) throw new CryptoError('key-unavailable', { stage: 'rsa' })
  assertRsaOaepKey(key, type)
}

function assertRsaOaepKey(key: CryptoKey, type: 'public' | 'private'): RsaOaepKeyAlgorithm {
  const algorithm = key.algorithm as unknown as RsaOaepKeyAlgorithm
  if (
    key.type !== type ||
    algorithm.name !== 'RSA-OAEP' ||
    (algorithm.hash?.name !== undefined && algorithm.hash.name !== RSA_OAEP_HASH)
  ) {
    throw new CryptoError('invalid-input', { stage: 'rsa' })
  }
  assertRsaOaepProfile(algorithm)
  return algorithm
}

function maxOaepPlaintextLength(algorithm: RsaOaepKeyAlgorithm): number {
  const modulusLength = algorithm.modulusLength ?? RSA_OAEP_MODULUS_LENGTH
  return Math.floor(modulusLength / 8) - 2 * 32 - 2
}

async function importPemKey(
  pem: string,
  type: 'public' | 'private',
  provider: CryptoProvider,
  extractable = false,
): Promise<CryptoKey> {
  if (typeof pem !== 'string' || pem.trim() === '') {
    throw new CryptoError('key-unavailable', { stage: 'rsa' })
  }

  const header = type === 'public' ? 'PUBLIC KEY' : 'PRIVATE KEY'
  const prefix = `-----BEGIN ${header}-----`
  const suffix = `-----END ${header}-----`
  const start = pem.indexOf(prefix)
  const end = pem.indexOf(suffix)

  if (start < 0 || end < 0 || end <= start) {
    throw new CryptoError('invalid-input', { stage: 'rsa' })
  }

  const body = pem.slice(start + prefix.length, end).replace(/\s+/g, '')
  let der: Bytes
  try {
    der = base64ToBytes(body)
  } catch {
    throw new CryptoError('invalid-input', { stage: 'rsa' })
  }
  if (der.length === 0) throw new CryptoError('invalid-input', { stage: 'rsa' })

  const format = type === 'public' ? 'spki' : 'pkcs8'
  const usages: Array<'encrypt' | 'decrypt'> = type === 'public' ? ['encrypt'] : ['decrypt']

  assertSubtleMethod(provider, 'importKey')
  try {
    const imported = await provider.subtle.importKey(
      format,
      der,
      { name: 'RSA-OAEP', hash: RSA_OAEP_HASH },
      extractable,
      usages,
    )
    // A structurally valid PEM can still be a weak key (1024-bit) or use a
    // non-65537 exponent; both violate the v1 profile → invalid-input.
    assertRsaOaepKey(imported, type)
    return imported
  } catch (error) {
    if (isCryptoError(error)) throw error
    throw new CryptoError('invalid-input', { stage: 'rsa' })
  }
}

/**
 * Import an RSA public key from SPKI PEM. Non-extractable by default (usage
 * `encrypt`); `extractable: true` is only for callers that must re-export PEM.
 */
export async function importRsaPublicKey(
  pem: string,
  options: RsaKeyImportOptions = {},
): Promise<CryptoKey> {
  const provider = resolveCryptoProvider(options.crypto)
  return importPemKey(pem, 'public', provider, options.extractable ?? false)
}

/**
 * Import an RSA private key from PKCS#8 PEM. Non-extractable by default (usage
 * `decrypt`); `extractable: true` is for explicit PEM export / re-import flows.
 */
export async function importRsaPrivateKey(
  pem: string,
  options: RsaKeyImportOptions = {},
): Promise<CryptoKey> {
  const provider = resolveCryptoProvider(options.crypto)
  return importPemKey(pem, 'private', provider, options.extractable ?? false)
}

/** Import a PEM pair produced by `generateRsaOaepKeyPairPem` / the legacy admin store. */
export async function importRsaKeyPairPem(
  keyPair: RsaOaepKeyPairPem,
  options: RsaOaepKeyOptions = {},
): Promise<{ publicKey: CryptoKey; privateKey: CryptoKey }> {
  const provider = resolveCryptoProvider(options.crypto)
  const [publicKey, privateKey] = await Promise.all([
    importPemKey(keyPair.publicKey, 'public', provider),
    importPemKey(keyPair.privateKey, 'private', provider),
  ])
  return { publicKey, privateKey }
}

/** Export a CryptoKey to SPKI / PKCS#8 PEM, byte-compatible with existing admin records. */
export async function exportKeyToPem(
  key: CryptoKey,
  type: 'public' | 'private',
  options: RsaOaepKeyOptions = {},
): Promise<string> {
  const provider = resolveCryptoProvider(options.crypto)
  assertSubtleMethod(provider, 'exportKey')
  const format = type === 'public' ? 'spki' : 'pkcs8'
  let exported: ArrayBuffer
  try {
    exported = await provider.subtle.exportKey(format, key)
  } catch {
    throw new CryptoError('key-unavailable', { stage: 'rsa' })
  }

  const base64 = bytesToBase64(new Uint8Array(exported))
  const body = base64.match(/.{1,64}/g)?.join('\n') ?? ''
  const header = type === 'public' ? 'PUBLIC KEY' : 'PRIVATE KEY'
  return `-----BEGIN ${header}-----\n${body}\n-----END ${header}-----`
}

/**
 * Generate an RSA-OAEP-SHA256 key pair. 2048-bit is the default and minimum;
 * non-extractable by default. `extractable: true` is required if the caller
 * will export PEM itself (see `generateRsaOaepKeyPairPem`).
 */
export async function generateRsaOaepKeyPair(
  options: GenerateRsaOaepKeyPairOptions = {},
): Promise<RsaOaepKeyPair> {
  const provider = resolveCryptoProvider(options.crypto)
  const modulusLength = options.modulusLength ?? RSA_OAEP_MODULUS_LENGTH

  if (
    !Number.isInteger(modulusLength) ||
    modulusLength < RSA_OAEP_MODULUS_LENGTH ||
    modulusLength % 8 !== 0
  ) {
    throw new CryptoError('invalid-input', { stage: 'key' })
  }

  assertSubtleMethod(provider, 'generateKey')
  try {
    const result = await provider.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength,
        publicExponent: new Uint8Array([0x01, 0x00, 0x01]),
        hash: RSA_OAEP_HASH,
      },
      options.extractable ?? false,
      ['encrypt', 'decrypt'],
    )
    if (!('publicKey' in result)) throw new CryptoError('unsupported', { stage: 'key' })
    return result as RsaOaepKeyPair
  } catch (error) {
    if (isCryptoError(error)) throw error
    throw new CryptoError('unsupported', { stage: 'key' })
  }
}

/**
 * Single-step device key generation command used by the admin handshake:
 * generate a 2048-bit RSA-OAEP pair and export it to the existing PEM record
 * shape (`{ publicKey, privateKey }`). No storage / network / registration.
 */
export async function generateRsaOaepKeyPairPem(
  options: RsaOaepKeyOptions = {},
): Promise<RsaOaepKeyPairPem> {
  const provider = resolveCryptoProvider(options.crypto)
  const keyPair = await generateRsaOaepKeyPair({
    extractable: true,
    crypto: provider,
  })
  const [publicKey, privateKey] = await Promise.all([
    exportKeyToPem(keyPair.publicKey, 'public', { crypto: provider }),
    exportKeyToPem(keyPair.privateKey, 'private', { crypto: provider }),
  ])
  return { publicKey, privateKey }
}

/**
 * Runtime-strict plaintext: only `string` (UTF-8) or `Uint8Array`. `null` /
 * `undefined` / numbers used to be coerced to an empty or zero-filled buffer.
 */
function normalizeRsaPlaintext(plaintext: string | Uint8Array): Bytes {
  if (typeof plaintext === 'string') return utf8ToBytes(plaintext)
  if (isUint8Array(plaintext)) return new Uint8Array(plaintext)
  throw new CryptoError('invalid-input', { stage: 'rsa' })
}

/**
 * RSA-OAEP-SHA256 encrypt. Accepts a CryptoKey or a SPKI PEM string. Rejects
 * plaintext longer than the OAEP limit for the key (190 bytes for 2048-bit)
 * with `payload-too-large` before calling WebCrypto.
 */
export async function rsaOaepEncrypt(
  publicKey: CryptoKey | string,
  plaintext: Uint8Array | string,
  options: RsaOaepKeyOptions = {},
): Promise<Bytes> {
  const provider = resolveCryptoProvider(options.crypto)
  const key =
    typeof publicKey === 'string'
      ? await importRsaPublicKey(publicKey, { crypto: provider })
      : publicKey
  if (!isCryptoKeyLike(key)) throw new CryptoError('key-unavailable', { stage: 'rsa' })
  const algorithm = assertRsaOaepKey(key, 'public')
  assertSubtleMethod(provider, 'encrypt')

  const data = normalizeRsaPlaintext(plaintext)
  if (data.length > maxOaepPlaintextLength(algorithm)) {
    throw new CryptoError('payload-too-large', { stage: 'rsa' })
  }

  try {
    return new Uint8Array(await provider.subtle.encrypt({ name: 'RSA-OAEP' }, key, data))
  } catch {
    throw new CryptoError('invalid-input', { stage: 'rsa' })
  }
}

/**
 * RSA-OAEP-SHA256 decrypt. Accepts a CryptoKey or a PKCS#8 PEM string. Any
 * authentication failure is `decrypt-failed`; a missing/empty key is
 * `key-unavailable` — both keep `stage: 'rsa'`.
 */
export async function rsaOaepDecrypt(
  privateKey: CryptoKey | string,
  ciphertext: Uint8Array,
  options: RsaOaepKeyOptions = {},
): Promise<Bytes> {
  const provider = resolveCryptoProvider(options.crypto)
  const key =
    typeof privateKey === 'string'
      ? await importRsaPrivateKey(privateKey, { crypto: provider })
      : privateKey
  if (!isCryptoKeyLike(key)) throw new CryptoError('key-unavailable', { stage: 'rsa' })
  const algorithm = assertRsaOaepKey(key, 'private')
  assertSubtleMethod(provider, 'decrypt')

  if (!isUint8Array(ciphertext) || ciphertext.length === 0) {
    throw new CryptoError('invalid-input', { stage: 'rsa' })
  }

  const modulusLength = algorithm.modulusLength
  if (modulusLength !== undefined && ciphertext.length !== Math.floor(modulusLength / 8)) {
    throw new CryptoError('decrypt-failed', { stage: 'rsa' })
  }

  try {
    const ciphertextBytes = new Uint8Array(ciphertext)
    return new Uint8Array(await provider.subtle.decrypt({ name: 'RSA-OAEP' }, key, ciphertextBytes))
  } catch {
    throw new CryptoError('decrypt-failed', { stage: 'rsa' })
  }
}
