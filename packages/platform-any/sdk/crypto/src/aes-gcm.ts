import type { Bytes } from './encoding'
import type { CryptoProvider, CryptoProviderInput } from './provider'
import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
import { concatBytes, utf8ToBytes } from './encoding'
import { CryptoError } from './errors'
import { assertSubtleMethod, randomBytes, resolveCryptoProvider } from './provider'

/**
 * AES-256-GCM primitives (12-byte IV, 16-byte tag, optional AAD).
 *
 * Wire v1 uses no AAD; the optional AAD path is for callers that need it
 * (storage v2 etc.) and never mutates v1 output.
 */

export interface AesGcmKeyOptions {
  crypto?: CryptoProviderInput
}

export interface GenerateAes256KeyOptions extends AesGcmKeyOptions {
  /**
   * Default `false` (least privilege). Request one-time keys that must be
   * wrapped with RSA pass `extractable: true` explicitly.
   */
  extractable?: boolean
}

export interface AesGcmParts {
  iv: Bytes
  ct: Bytes
  tag: Bytes
}

export type AesGcmKeyInput = Uint8Array | CryptoKey

export interface AesGcmEncryptInput extends AesGcmKeyOptions {
  key: AesGcmKeyInput
  plaintext: string | Uint8Array
  /** 12 bytes; random when omitted. Supplying it is only for KAT/vector tests. */
  iv?: Uint8Array
  /** `string` is UTF-8 encoded; any other runtime type is `invalid-input` (never silently empty). */
  aad?: Uint8Array | string
}

export interface AesGcmDecryptInput extends AesGcmKeyOptions {
  key: AesGcmKeyInput
  iv: Uint8Array
  ct: Uint8Array
  tag: Uint8Array
  aad?: Uint8Array | string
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

function assertAesGcmKey(key: CryptoKey): void {
  const algorithm = key.algorithm as { name?: string; length?: number }
  if (
    key.type !== 'secret' ||
    algorithm.name !== 'AES-GCM' ||
    (algorithm.length !== undefined && algorithm.length !== 256)
  ) {
    throw new CryptoError('invalid-input', { stage: 'aes' })
  }
}

async function resolveAesKey(key: AesGcmKeyInput, provider: CryptoProvider): Promise<CryptoKey> {
  if (key instanceof Uint8Array) {
    return importAesGcmKey(key, { crypto: provider })
  }
  if (isCryptoKeyLike(key)) {
    assertAesGcmKey(key)
    return key
  }
  throw new CryptoError('invalid-input', { stage: 'aes' })
}

function assertIv(iv: Uint8Array): void {
  if (iv.length !== AES_GCM_WIRE.IV_LENGTH) {
    throw new CryptoError('invalid-input', { stage: 'aes' })
  }
}

function assertTag(tag: Uint8Array): void {
  if (tag.length !== AES_GCM_WIRE.TAG_LENGTH) {
    throw new CryptoError('invalid-input', { stage: 'aes' })
  }
}

/**
 * Runtime-strict plaintext: only `string` (UTF-8) or `Uint8Array` is accepted.
 * `null` / `undefined` / numbers / arrays are rejected instead of being coerced
 * to an empty or zero-filled plaintext.
 */
function normalizePlaintext(plaintext: string | Uint8Array): Bytes {
  if (typeof plaintext === 'string') return utf8ToBytes(plaintext)
  if (plaintext instanceof Uint8Array) return new Uint8Array(plaintext)
  throw new CryptoError('invalid-input', { stage: 'aes' })
}

/**
 * Runtime-strict AAD: `undefined`, `Uint8Array` or `string` (UTF-8) only.
 * A wrong-typed value used to become an empty `Uint8Array` (AAD silently
 * dropped); now it is rejected with `invalid-input`.
 */
function normalizeAad(aad: Uint8Array | string | undefined): Bytes | undefined {
  if (aad === undefined) return undefined
  if (typeof aad === 'string') return utf8ToBytes(aad)
  if (aad instanceof Uint8Array) return new Uint8Array(aad)
  throw new CryptoError('invalid-input', { stage: 'aes' })
}

/** Generate an AES-256-GCM key. Non-extractable by default. */
export async function generateAes256Key(
  options: GenerateAes256KeyOptions = {},
): Promise<CryptoKey> {
  const provider = resolveCryptoProvider(options.crypto)
  assertSubtleMethod(provider, 'generateKey')
  try {
    return (await provider.subtle.generateKey(
      { name: 'AES-GCM', length: AES_GCM_WIRE.KEY_LENGTH * 8 },
      options.extractable ?? false,
      ['encrypt', 'decrypt'],
    )) as CryptoKey
  } catch {
    throw new CryptoError('unsupported', { stage: 'key' })
  }
}

/** Export raw 32-byte AES key material (requires an extractable key). */
export async function exportAesKeyToRaw(
  key: CryptoKey,
  options: AesGcmKeyOptions = {},
): Promise<Bytes> {
  const provider = resolveCryptoProvider(options.crypto)
  assertSubtleMethod(provider, 'exportKey')
  try {
    return new Uint8Array(await provider.subtle.exportKey('raw', key))
  } catch {
    throw new CryptoError('key-unavailable', { stage: 'key' })
  }
}

/** Import raw 32-byte AES key material. Non-extractable by default. */
export async function importAesGcmKey(
  rawKey: Uint8Array,
  options: GenerateAes256KeyOptions = {},
): Promise<CryptoKey> {
  if (!(rawKey instanceof Uint8Array) || rawKey.length !== AES_GCM_WIRE.KEY_LENGTH) {
    throw new CryptoError('invalid-input', { stage: 'aes' })
  }
  const provider = resolveCryptoProvider(options.crypto)
  assertSubtleMethod(provider, 'importKey')
  const keyData = new Uint8Array(rawKey)
  try {
    return await provider.subtle.importKey(
      'raw',
      keyData,
      { name: 'AES-GCM', length: AES_GCM_WIRE.KEY_LENGTH * 8 },
      options.extractable ?? false,
      ['encrypt', 'decrypt'],
    )
  } catch {
    throw new CryptoError('invalid-input', { stage: 'aes' })
  }
}

/** Encrypt and return `{ iv, ct, tag }` (split parts; tag is NOT appended to ct). */
export async function aesGcmEncrypt(input: AesGcmEncryptInput): Promise<AesGcmParts> {
  const provider = resolveCryptoProvider(input.crypto)
  const key = await resolveAesKey(input.key, provider)
  assertSubtleMethod(provider, 'encrypt')

  let iv: Bytes
  if (input.iv === undefined) {
    iv = randomBytes(AES_GCM_WIRE.IV_LENGTH, { crypto: provider })
  } else if (input.iv instanceof Uint8Array) {
    iv = new Uint8Array(input.iv)
  } else {
    throw new CryptoError('invalid-input', { stage: 'aes' })
  }
  assertIv(iv)

  const plaintext = normalizePlaintext(input.plaintext)
  const aad = normalizeAad(input.aad)

  try {
    const params = {
      name: 'AES-GCM' as const,
      iv,
      tagLength: AES_GCM_WIRE.TAG_LENGTH * 8,
      ...(aad !== undefined && aad.length > 0 ? { additionalData: aad } : {}),
    }
    const cipherWithTag = new Uint8Array(await provider.subtle.encrypt(params, key, plaintext))
    if (cipherWithTag.length < AES_GCM_WIRE.TAG_LENGTH) {
      throw new CryptoError('unsupported', { stage: 'aes' })
    }
    const ctLength = cipherWithTag.length - AES_GCM_WIRE.TAG_LENGTH
    return {
      iv: new Uint8Array(iv),
      ct: cipherWithTag.slice(0, ctLength),
      tag: cipherWithTag.slice(ctLength),
    }
  } catch (error) {
    if (error instanceof CryptoError) throw error
    throw new CryptoError('invalid-input', { stage: 'aes' })
  }
}

/**
 * Decrypt `{ iv, ct, tag }`. Any authentication failure (wrong key / IV / tag /
 * AAD, tampered ciphertext) throws `CryptoError('decrypt-failed', { stage: 'aes' })`
 * — never returns `null` and never mutates caller buffers.
 */
export async function aesGcmDecrypt(input: AesGcmDecryptInput): Promise<Bytes> {
  const provider = resolveCryptoProvider(input.crypto)
  const key = await resolveAesKey(input.key, provider)
  assertSubtleMethod(provider, 'decrypt')

  if (
    !(input.iv instanceof Uint8Array) ||
    !(input.ct instanceof Uint8Array) ||
    !(input.tag instanceof Uint8Array)
  ) {
    throw new CryptoError('invalid-input', { stage: 'aes' })
  }
  assertIv(input.iv)
  assertTag(input.tag)

  const iv = new Uint8Array(input.iv)
  const aad = normalizeAad(input.aad)
  const cipherWithTag = concatBytes(input.ct, input.tag)

  try {
    const params = {
      name: 'AES-GCM' as const,
      iv,
      tagLength: AES_GCM_WIRE.TAG_LENGTH * 8,
      ...(aad !== undefined && aad.length > 0 ? { additionalData: aad } : {}),
    }
    return new Uint8Array(await provider.subtle.decrypt(params, key, cipherWithTag))
  } catch {
    throw new CryptoError('decrypt-failed', { stage: 'aes' })
  }
}

/** Combined format: `iv(12) | ct | tag(16)`. */
export function concatAesGcmParts(parts: AesGcmParts): Bytes {
  assertIv(parts.iv)
  assertTag(parts.tag)
  return concatBytes(parts.iv, parts.ct, parts.tag)
}

/** Split combined `iv(12) | ct | tag(16)` bytes. Length < 28 is invalid input. */
export function splitAesGcmPayload(payload: Uint8Array): AesGcmParts {
  if (!(payload instanceof Uint8Array) || payload.length < AES_GCM_WIRE.MIN_PAYLOAD_LENGTH) {
    throw new CryptoError('invalid-input', { stage: 'aes' })
  }
  const iv = payload.slice(0, AES_GCM_WIRE.IV_LENGTH)
  const tag = payload.slice(payload.length - AES_GCM_WIRE.TAG_LENGTH)
  const ct = payload.slice(AES_GCM_WIRE.IV_LENGTH, payload.length - AES_GCM_WIRE.TAG_LENGTH)
  return { iv, ct, tag }
}

/** Encrypt and return combined `iv | ct | tag` bytes. */
export async function aesGcmEncryptCombined(input: AesGcmEncryptInput): Promise<Bytes> {
  return concatAesGcmParts(await aesGcmEncrypt(input))
}

/** Decrypt combined `iv | ct | tag` bytes. */
export async function aesGcmDecryptCombined(input: {
  key: AesGcmKeyInput
  payload: Uint8Array
  aad?: Uint8Array
  crypto?: CryptoProviderInput
}): Promise<Bytes> {
  const parts = splitAesGcmPayload(input.payload)
  return aesGcmDecrypt({
    key: input.key,
    ...parts,
    aad: input.aad,
    crypto: input.crypto,
  })
}
