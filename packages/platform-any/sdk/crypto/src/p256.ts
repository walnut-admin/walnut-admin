import type { Bytes } from './encoding'
import type {
  CreateP256ProviderOptions,
  P256GenerateKeyPairOptions,
  P256ImportPrivateKeyOptions,
  P256KeyPair,
  P256Message,
  P256PrivateKeyHandle,
  P256PrivateKeyInput,
  P256PrivateKeyJwk,
  P256Provider,
  P256ProviderCapabilities,
  P256PublicKeyHandle,
  P256PublicKeyInput,
  P256SignInput,
  P256VerifyInput,
  P256WebCryptoOptions,
} from './p256-types'
import type { CryptoProvider, CryptoProviderInput } from './provider'
import { bytesToBase64Url, isUint8Array, utf8ToBytes } from './encoding'
import { CryptoError, isCryptoError } from './errors'
import {
  buildP256PrivateKeyJwk,
  normalizeP256Message,
  P256_CURVE,
  P256_SIGNATURE_BYTES,
  p256Fingerprint,
  parseP256PrivateKeyJwk,
  parseP256Spki,
  tryNormalizeP256Message,
  tryParseP256Signature,
} from './p256-common'
import { resolveCryptoProvider } from './provider'

/**
 * `@walnut/crypto-sdk/p256` — ES256 (ECDSA P-256 + SHA-256) over WebCrypto,
 * on the Web and Node 24 (`globalThis.crypto` or injected `crypto.webcrypto`).
 * No pure-JS fallback: missing `subtle` → `CryptoError('unsupported')`; the
 * miniapp path is `@walnut/crypto-sdk/p256-purejs`.
 * Wire: canonical 91-byte SPKI (base64url), fingerprint / kid per ADR 0055,
 * raw 64-byte `r || s` (base64url), high-S accepted. Private keys default
 * non-extractable; `exportPrivateKeyJwk` fails `key-unavailable` for them.
 */

export {
  isP256Spki,
  P256_ALGORITHM,
  P256_CURVE,
  P256_FINGERPRINT_HEX_LENGTH,
  P256_FINGERPRINT_PATTERN,
  P256_KID_BYTES,
  P256_KID_LENGTH,
  P256_KID_PATTERN,
  P256_KID_PREFIX,
  P256_POINT_BYTES,
  P256_SIGNATURE_BASE64URL_LENGTH,
  P256_SIGNATURE_BASE64URL_PATTERN,
  P256_SIGNATURE_BYTES,
  P256_SPKI_BYTES,
  p256Fingerprint,
  publicKeyFingerprint,
} from './p256-common'
export type { P256PublicKeyFingerprint } from './p256-common'
export type {
  CreateP256ProviderOptions,
  P256GenerateKeyPairOptions,
  P256ImportPrivateKeyOptions,
  P256KeyPair,
  P256Message,
  P256PrivateKeyHandle,
  P256PrivateKeyInput,
  P256PrivateKeyJwk,
  P256Provider,
  P256ProviderCapabilities,
  P256ProviderKind,
  P256PublicKeyHandle,
  P256PublicKeyInput,
  P256SignInput,
  P256VerifyInput,
  P256WebCryptoOptions,
} from './p256-types'

const WEB_CRYPTO_P256_METHODS = ['generateKey', 'importKey', 'exportKey', 'sign', 'verify'] as const
const ECDSA_ALGORITHM = { name: 'ECDSA', namedCurve: P256_CURVE } as const
const ECDSA_SIGN_PARAMS = { name: 'ECDSA', hash: 'SHA-256' } as const
const JWK_IMPORT_SELF_CHECK = 'walnut-crypto-sdk:p256:jwk-import-check'

function invalidInput(): CryptoError {
  return new CryptoError('invalid-input', { stage: 'p256' })
}

function unsupported(): CryptoError {
  return new CryptoError('unsupported', { stage: 'p256' })
}

function keyUnavailable(): CryptoError {
  return new CryptoError('key-unavailable', { stage: 'p256' })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPlainObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCryptoKeyLike(value: unknown): value is CryptoKey {
  return isRecord(value) && 'type' in value && 'algorithm' in value && 'usages' in value
}

function isPublicKeyHandle(value: unknown): value is P256PublicKeyHandle {
  return isRecord(value) && typeof value.kind === 'string' && value.type === 'public'
}

function isPrivateKeyHandle(value: unknown): value is P256PrivateKeyHandle {
  return isRecord(value) && typeof value.kind === 'string' && value.type === 'private'
}

/**
 * Runtime-strict ECDSA P-256 key check. Rejects other curves (P-384 / P-521 /
 * Ed25519 / RSA), wrong key types, and keys without the required usage.
 */
function assertP256CryptoKey(value: unknown, type: 'public' | 'private'): CryptoKey {
  if (!isCryptoKeyLike(value)) throw keyUnavailable()
  const algorithm = value.algorithm as unknown as { name?: unknown; namedCurve?: unknown }
  if (value.type !== type || algorithm.name !== 'ECDSA' || algorithm.namedCurve !== P256_CURVE) {
    throw invalidInput()
  }
  const usages = value.usages as unknown
  const required = type === 'private' ? 'sign' : 'verify'
  if (!Array.isArray(usages) || !usages.includes(required)) throw invalidInput()
  return value
}

/**
 * Capability probe for the WebCrypto P-256 backend. Checks the ECDSA
 * operations this provider actually needs plus `getRandomValues` and
 * `TextEncoder`. An insecure browser context without `subtle` is rejected.
 */
export function detectWebCryptoP256(crypto?: CryptoProviderInput): boolean {
  try {
    const host = globalThis as {
      crypto?: unknown
      isSecureContext?: boolean
      TextEncoder?: unknown
    }
    if (crypto === undefined && host.isSecureContext === false) return false
    if (typeof host.TextEncoder !== 'function') return false

    const candidate = (crypto as unknown) ?? host.crypto
    if (candidate === null || typeof candidate !== 'object') return false
    const record = candidate as { getRandomValues?: unknown; subtle?: unknown }
    if (typeof record.getRandomValues !== 'function') return false
    const subtle = record.subtle
    if (subtle === null || typeof subtle !== 'object') return false
    const methods = subtle as Record<string, unknown>
    return WEB_CRYPTO_P256_METHODS.every((method) => typeof methods[method] === 'function')
  } catch {
    return false
  }
}

function createWebCryptoP256Provider(provider: CryptoProvider): P256Provider {
  const kind = 'webcrypto' as const
  const capabilities: P256ProviderCapabilities = {
    keygen: true,
    es256: true,
    nonExportable: true,
    privateKeyJwkImport: true,
    spkiBase64Url: true,
  }

  async function exportSpkiDer(cryptoKey: CryptoKey): Promise<Bytes> {
    let raw: unknown
    try {
      raw = await provider.subtle.exportKey('spki', cryptoKey)
    } catch {
      throw keyUnavailable()
    }
    if (raw === null || typeof raw !== 'object' || !('byteLength' in raw)) throw keyUnavailable()
    return new Uint8Array(raw as ArrayBuffer)
  }

  async function importPublicCryptoKey(der: Bytes, extractable: boolean): Promise<CryptoKey> {
    try {
      const imported = await provider.subtle.importKey('spki', der, ECDSA_ALGORITHM, extractable, [
        'verify',
      ])
      return assertP256CryptoKey(imported, 'public')
    } catch (error) {
      if (isCryptoError(error)) throw error
      throw invalidInput()
    }
  }

  function makePublicHandle(
    cryptoKey: CryptoKey,
    spki: string,
    fp: string,
    kid: string,
  ): P256PublicKeyHandle {
    return { kind, type: 'public', key: cryptoKey, spki, fp, kid }
  }

  function resolvePrivateKey(input: unknown): CryptoKey {
    if (isPrivateKeyHandle(input)) {
      if (input.kind !== kind) throw invalidInput()
      return assertP256CryptoKey(input.key, 'private')
    }
    if (isCryptoKeyLike(input)) return assertP256CryptoKey(input, 'private')
    throw invalidInput()
  }

  async function resolvePublicKeyForVerify(input: unknown): Promise<CryptoKey> {
    if (typeof input === 'string' || isUint8Array(input)) {
      const parsed = parseP256Spki(input)
      return importPublicCryptoKey(parsed.der, false)
    }
    if (isPublicKeyHandle(input)) {
      if (input.kind !== kind) throw invalidInput()
      return assertP256CryptoKey(input.key, 'public')
    }
    if (isCryptoKeyLike(input)) return assertP256CryptoKey(input, 'public')
    throw invalidInput()
  }

  async function importPublicKey(key: unknown): Promise<P256PublicKeyHandle> {
    if (typeof key === 'string' || isUint8Array(key)) {
      const parsed = parseP256Spki(key)
      const cryptoKey = await importPublicCryptoKey(parsed.der, true)
      const { fp, kid } = p256Fingerprint(parsed.der)
      return makePublicHandle(cryptoKey, parsed.spki, fp, kid)
    }
    if (isPublicKeyHandle(key)) {
      if (key.kind !== kind) throw invalidInput()
      assertP256CryptoKey(key.key, 'public')
      return key
    }
    if (isCryptoKeyLike(key)) {
      const cryptoKey = assertP256CryptoKey(key, 'public')
      const parsed = parseP256Spki(await exportSpkiDer(cryptoKey))
      const { fp, kid } = p256Fingerprint(parsed.der)
      return makePublicHandle(cryptoKey, parsed.spki, fp, kid)
    }
    throw invalidInput()
  }

  async function generateKeyPair(options: P256GenerateKeyPairOptions = {}): Promise<P256KeyPair> {
    if (!isPlainObject(options)) throw invalidInput()
    const extractablePrivate = options.extractablePrivate ?? false
    if (typeof extractablePrivate !== 'boolean') throw invalidInput()

    let generated: unknown
    try {
      generated = await provider.subtle.generateKey(ECDSA_ALGORITHM, extractablePrivate, [
        'sign',
        'verify',
      ])
    } catch {
      throw unsupported()
    }
    if (!isRecord(generated) || !('publicKey' in generated) || !('privateKey' in generated)) {
      throw unsupported()
    }
    const publicCryptoKey = assertP256CryptoKey(generated.publicKey, 'public')
    const privateCryptoKey = assertP256CryptoKey(generated.privateKey, 'private')
    // Fail closed: never hand back an exportable private key when the caller
    // asked for a non-extractable one.
    if (extractablePrivate === false && privateCryptoKey.extractable !== false) {
      throw unsupported()
    }

    const parsed = parseP256Spki(await exportSpkiDer(publicCryptoKey))
    const { fp, kid } = p256Fingerprint(parsed.der)
    const publicKey = makePublicHandle(publicCryptoKey, parsed.spki, fp, kid)
    const privateKey: P256PrivateKeyHandle = {
      kind,
      type: 'private',
      key: privateCryptoKey,
      extractable: privateCryptoKey.extractable === true,
      publicKey,
    }
    return { publicKey, privateKey, spki: parsed.spki, fp, kid }
  }

  async function importPrivateKeyJwk(
    jwk: unknown,
    options: P256ImportPrivateKeyOptions = {},
  ): Promise<P256PrivateKeyHandle> {
    if (!isPlainObject(options)) throw invalidInput()
    const extractable = options.extractable ?? false
    if (typeof extractable !== 'boolean') throw invalidInput()

    const parsed = parseP256PrivateKeyJwk(jwk)
    const publicKey = await importPublicKey(parsed.spki)
    const publicCryptoKey = assertP256CryptoKey(publicKey.key, 'public')

    let privateCryptoKey: CryptoKey
    try {
      const imported = await provider.subtle.importKey(
        'jwk',
        {
          kty: 'EC',
          crv: P256_CURVE,
          x: bytesToBase64Url(parsed.x),
          y: bytesToBase64Url(parsed.y),
          d: bytesToBase64Url(parsed.d),
        },
        ECDSA_ALGORITHM,
        extractable,
        ['sign'],
      )
      privateCryptoKey = assertP256CryptoKey(imported, 'private')
    } catch (error) {
      if (isCryptoError(error)) throw error
      throw invalidInput()
    }
    if (extractable === false && privateCryptoKey.extractable !== false) throw unsupported()

    // The JWK public point (x, y) is not guaranteed by WebCrypto to match `d`.
    // Prove the pair with a self-check before accepting it as a signing handle.
    try {
      const challenge = utf8ToBytes(JWK_IMPORT_SELF_CHECK)
      const signature = await provider.subtle.sign(ECDSA_SIGN_PARAMS, privateCryptoKey, challenge)
      const verified = await provider.subtle.verify(
        ECDSA_SIGN_PARAMS,
        publicCryptoKey,
        signature,
        challenge,
      )
      if (verified !== true) throw invalidInput()
    } catch (error) {
      if (isCryptoError(error)) throw error
      throw invalidInput()
    }

    return {
      kind,
      type: 'private',
      key: privateCryptoKey,
      extractable: privateCryptoKey.extractable === true,
      publicKey,
    }
  }

  async function exportPublicKey(key: unknown): Promise<string> {
    if (typeof key === 'string' || isUint8Array(key)) return parseP256Spki(key).spki
    if (isPublicKeyHandle(key)) {
      if (key.kind !== kind) throw invalidInput()
      return parseP256Spki(key.spki).spki
    }
    if (isCryptoKeyLike(key)) {
      const cryptoKey = assertP256CryptoKey(key, 'public')
      return parseP256Spki(await exportSpkiDer(cryptoKey)).spki
    }
    throw invalidInput()
  }

  async function exportPrivateKeyJwk(key: unknown): Promise<P256PrivateKeyJwk> {
    const privateCryptoKey = resolvePrivateKey(key)
    if (privateCryptoKey.extractable !== true) throw keyUnavailable()
    let exported: unknown
    try {
      exported = await provider.subtle.exportKey('jwk', privateCryptoKey)
    } catch {
      throw keyUnavailable()
    }
    const parsed = parseP256PrivateKeyJwk(exported)
    return buildP256PrivateKeyJwk(parsed.x, parsed.y, parsed.d)
  }

  async function signBytes(input: P256SignInput): Promise<Bytes> {
    if (!isRecord(input)) throw invalidInput()
    const privateCryptoKey = resolvePrivateKey(input.privateKey)
    const message = normalizeP256Message(input.message)
    let raw: unknown
    try {
      raw = await provider.subtle.sign(ECDSA_SIGN_PARAMS, privateCryptoKey, message)
    } catch {
      throw unsupported()
    }
    if (raw === null || typeof raw !== 'object' || !('byteLength' in raw)) throw unsupported()
    const signature = new Uint8Array(raw as ArrayBuffer)
    if (signature.length !== P256_SIGNATURE_BYTES) throw unsupported()
    return signature
  }

  async function sign(input: P256SignInput): Promise<string> {
    return bytesToBase64Url(await signBytes(input))
  }

  async function verify(input: P256VerifyInput): Promise<boolean> {
    try {
      if (!isRecord(input)) return false
      const signature = tryParseP256Signature(input.signature)
      if (signature === null) return false
      const message = tryNormalizeP256Message(input.message)
      if (message === null) return false
      const publicCryptoKey = await resolvePublicKeyForVerify(input.publicKey)
      const verified = await provider.subtle.verify(
        ECDSA_SIGN_PARAMS,
        publicCryptoKey,
        signature,
        message,
      )
      return verified === true
    } catch {
      return false
    }
  }

  return {
    kind,
    capabilities,
    generateKeyPair,
    importPublicKey,
    importPrivateKeyJwk,
    exportPublicKey,
    exportPrivateKeyJwk,
    sign,
    signBytes,
    verify,
  }
}

/**
 * Create a WebCrypto P-256 provider. Throws `CryptoError('unsupported', {
 * stage: 'p256' })` when `crypto.subtle` lacks the ECDSA operations or a
 * CSPRNG. There is no automatic pure-JS fallback: import
 * `@walnut/crypto-sdk/p256-purejs` explicitly if the endpoint needs it.
 */
export function createP256Provider(options: CreateP256ProviderOptions = {}): P256Provider {
  if (!isPlainObject(options)) throw invalidInput()
  if (!detectWebCryptoP256(options.crypto)) throw unsupported()
  let provider: CryptoProvider
  try {
    provider = resolveCryptoProvider(options.crypto)
  } catch {
    throw unsupported()
  }
  return createWebCryptoP256Provider(provider)
}

/** Generate an ES256 key pair on WebCrypto (private key non-extractable by default). */
export async function generateP256KeyPair(
  options: P256WebCryptoOptions & P256GenerateKeyPairOptions = {},
): Promise<P256KeyPair> {
  if (!isPlainObject(options)) throw invalidInput()
  return createP256Provider({ crypto: options.crypto }).generateKeyPair({
    extractablePrivate: options.extractablePrivate,
  })
}

/** Import canonical P-256 SPKI (base64url string / DER bytes / CryptoKey / handle). */
export async function importP256Spki(
  spki: P256PublicKeyInput,
  options: P256WebCryptoOptions = {},
): Promise<P256PublicKeyHandle> {
  if (!isPlainObject(options)) throw invalidInput()
  return createP256Provider({ crypto: options.crypto }).importPublicKey(spki)
}

/** Export canonical P-256 SPKI DER as unpadded base64url. */
export async function exportP256Spki(
  publicKey: P256PublicKeyInput,
  options: P256WebCryptoOptions = {},
): Promise<string> {
  if (!isPlainObject(options)) throw invalidInput()
  return createP256Provider({ crypto: options.crypto }).exportPublicKey(publicKey)
}

/** ES256 sign → unpadded base64url of the raw 64-byte `r || s`. */
export async function signP256Sha256(
  privateKey: P256PrivateKeyInput,
  message: P256Message,
  options: P256WebCryptoOptions = {},
): Promise<string> {
  if (!isPlainObject(options)) throw invalidInput()
  return createP256Provider({ crypto: options.crypto }).sign({ privateKey, message })
}

/** ES256 sign → raw 64-byte `r || s` (IEEE P1363). */
export async function signP256Sha256Bytes(
  privateKey: P256PrivateKeyInput,
  message: P256Message,
  options: P256WebCryptoOptions = {},
): Promise<Bytes> {
  if (!isPlainObject(options)) throw invalidInput()
  return createP256Provider({ crypto: options.crypto }).signBytes({ privateKey, message })
}

/**
 * ES256 verify predicate (base64url SPKI / DER / handle / CryptoKey; raw or
 * base64url signature). Never throws: malformed SPKI, non-P-256 keys, wrong
 * lengths / padding, tampering, wrong keys and missing WebCrypto → `false`.
 */
export async function verifyP256Sha256(
  publicKey: P256PublicKeyInput,
  message: P256Message,
  signature: Uint8Array | string,
  options: P256WebCryptoOptions = {},
): Promise<boolean> {
  try {
    if (!isPlainObject(options)) return false
    return await createP256Provider({ crypto: options.crypto }).verify({
      publicKey,
      message,
      signature,
    })
  } catch {
    return false
  }
}
