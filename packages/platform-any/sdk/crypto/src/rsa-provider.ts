import type { Bytes } from './encoding'
import type { CryptoProvider, CryptoProviderInput } from './provider'
import type { RsaOaepKeyPairPem } from './rsa-oaep'
import { CryptoError, isCryptoError } from './errors'
import { resolveCryptoProvider } from './provider'
import {
  assertRsaOaepCryptoKey,
  exportKeyToPem,
  generateRsaOaepKeyPair,
  generateRsaOaepKeyPairPem,
  importRsaPrivateKey,
  importRsaPublicKey,
  rsaOaepDecrypt,
  rsaOaepEncrypt,
} from './rsa-oaep'

/**
 * RSA provider: WebCrypto first, pure-JS fallback only when the endpoint
 * injects one. This module never imports node-rsa; `@walnut/crypto-sdk/rsa-purejs`
 * is a separate entry passed through `createRsaProvider({ fallback })`.
 * Fail-closed: the backend is fixed at creation; a failed WebCrypto operation
 * is thrown as a typed `CryptoError` and never retried on the fallback.
 */

export type RsaProviderKind = 'webcrypto' | 'pure-js'

export interface RsaProviderCapabilities {
  /** 2048-bit / e=65537 key generation. */
  readonly keygen: boolean
  /** RSA-OAEP-SHA256 encrypt + decrypt (MGF1-SHA-256, empty label). */
  readonly oaepSha256: boolean
  /** RSA-PSS-SHA256 sign + verify with saltLength 32. Pure JS only today. */
  readonly pssSha256: boolean
  /** RSA-PKCS#1-v1.5 SHA-256 sign + verify (not implemented in this round). */
  readonly pkcs1Sha256: boolean
  /** SPKI public PEM + PKCS#8 private PEM import/export. */
  readonly pemSpkiPkcs8: boolean
  /**
   * `true` only when the backend can keep a private key unexportable (WebCrypto
   * `extractable: false`). JS-resident pure-JS keys are always exportable in
   * memory, so the honest value there is `false`.
   */
  readonly nonExportable: boolean
}

/**
 * Opaque public-key handle. WebCrypto handles hold a `CryptoKey` in `key`;
 * pure-JS handles hold backend-private material. Callers pass them back to the
 * same provider and must not inspect `key`.
 */
export interface RsaPublicKeyHandle {
  readonly kind: RsaProviderKind
  readonly type: 'public'
  readonly key: unknown
}

/** Opaque private-key handle. See `RsaPublicKeyHandle`. */
export interface RsaPrivateKeyHandle {
  readonly kind: RsaProviderKind
  readonly type: 'private'
  readonly key: unknown
  /** Whether `exportPrivateKeyPem` can succeed for this handle. */
  readonly extractable: boolean
}

export type RsaPublicKeyInput = RsaPublicKeyHandle | CryptoKey | string
export type RsaPrivateKeyInput = RsaPrivateKeyHandle | CryptoKey | string

export interface RsaKeyPair {
  publicKey: RsaPublicKeyHandle
  privateKey: RsaPrivateKeyHandle
}

export type RsaProviderKeyPairPem = RsaOaepKeyPairPem

export interface RsaGenerateKeyPairOptions {
  /**
   * WebCrypto: default `false` → the private half is non-extractable. (Whether
   * the public half is extractable is backend-defined; Node keeps public keys
   * exportable.) Pure JS: best-effort only; a JS-resident private key is always
   * exportable (`capabilities.nonExportable === false`). Use
   * `generateKeyPairPem()` when PEM records are the desired output.
   */
  extractablePrivate?: boolean
}

export interface RsaImportPrivateKeyOptions {
  /** WebCrypto only: import the PKCS#8 key as extractable (default `false`). */
  extractable?: boolean
}

export interface RsaOaepEncryptInput {
  publicKey: RsaPublicKeyInput
  plaintext: Uint8Array | string
}

export interface RsaOaepDecryptInput {
  privateKey: RsaPrivateKeyInput
  ciphertext: Uint8Array
}

export interface RsaPssSignInput {
  privateKey: RsaPrivateKeyInput
  message: Uint8Array | string
}

export interface RsaPssVerifyInput {
  publicKey: RsaPublicKeyInput
  message: Uint8Array | string
  signature: Uint8Array
}

export interface RsaProvider {
  readonly kind: RsaProviderKind
  readonly capabilities: RsaProviderCapabilities
  generateKeyPair: (options?: RsaGenerateKeyPairOptions) => Promise<RsaKeyPair>
  /** Generate 2048/e=65537 and return SPKI + PKCS#8 PEM records (v1 profile). */
  generateKeyPairPem: () => Promise<RsaProviderKeyPairPem>
  /** Import an SPKI public PEM or wrap an existing RSA-OAEP `CryptoKey`. */
  importPublicKey: (key: string | CryptoKey) => Promise<RsaPublicKeyHandle>
  /** Import a PKCS#8 private PEM or wrap an existing RSA-OAEP `CryptoKey`. */
  importPrivateKey: (
    key: string | CryptoKey,
    options?: RsaImportPrivateKeyOptions,
  ) => Promise<RsaPrivateKeyHandle>
  /** Export SPKI PEM. Fails `key-unavailable` if a WebCrypto key is non-extractable. */
  exportPublicKeyPem: (key: RsaPublicKeyInput) => Promise<string>
  /** Export PKCS#8 PEM. Fails `key-unavailable` if a WebCrypto key is non-extractable. */
  exportPrivateKeyPem: (key: RsaPrivateKeyInput) => Promise<string>
  /** RSA-OAEP-SHA256 encrypt; >190B for 2048-bit keys → `payload-too-large`. */
  encryptOaep: (input: RsaOaepEncryptInput) => Promise<Bytes>
  /** RSA-OAEP-SHA256 decrypt; tamper / wrong key / wrong length → `decrypt-failed`. */
  decryptOaep: (input: RsaOaepDecryptInput) => Promise<Bytes>
  /** Optional capability: RSA-PSS-SHA256, saltLength 32. Present on pure JS only. */
  signPss?: (input: RsaPssSignInput) => Promise<Bytes>
  /** Optional capability: RSA-PSS-SHA256, saltLength 32. Always `false` on bad input. */
  verifyPss?: (input: RsaPssVerifyInput) => Promise<boolean>
}

export type RsaProviderFactory = () => RsaProvider
export type RsaProviderFallback = RsaProvider | RsaProviderFactory

export interface CreateRsaProviderOptions {
  /**
   * `auto` (default): WebCrypto when usable, otherwise the injected fallback.
   * `webcrypto`: require WebCrypto (never falls back). `pure-js`: require the
   * injected fallback even if WebCrypto is available.
   */
  prefer?: 'auto' | 'webcrypto' | 'pure-js'
  /** Optional WebCrypto injection (tests / non-global hosts). */
  crypto?: CryptoProviderInput
  /**
   * Endpoint-owned fallback, e.g. `() => createPureJsRsaProvider(...)` from
   * `@walnut/crypto-sdk/rsa-purejs`, or a test double. It is only invoked when
   * the chosen policy needs it; the SDK never imports it automatically.
   */
  fallback?: RsaProviderFallback
}

const WEB_CRYPTO_RSA_METHODS = [
  'encrypt',
  'decrypt',
  'exportKey',
  'generateKey',
  'importKey',
] as const

/**
 * Capability probe for the WebCrypto RSA backend. Checks the operations the
 * provider actually needs (generate/import/export/encrypt/decrypt + CSPRNG).
 * Insecure browser contexts lack `crypto.subtle` entirely; `isSecureContext
 * === false` is an extra cheap signal for ambient detection only.
 */
export function detectWebCryptoRsa(crypto?: CryptoProviderInput): boolean {
  try {
    const host = globalThis as {
      crypto?: unknown
      isSecureContext?: boolean
      TextEncoder?: unknown
      TextDecoder?: unknown
    }
    if (crypto === undefined && host.isSecureContext === false) return false
    if (typeof host.TextEncoder !== 'function' || typeof host.TextDecoder !== 'function') {
      return false
    }

    const candidate = (crypto as unknown) ?? host.crypto
    if (candidate === null || typeof candidate !== 'object') return false
    const record = candidate as { getRandomValues?: unknown; subtle?: unknown }
    if (typeof record.getRandomValues !== 'function') return false
    const subtle = record.subtle
    if (subtle === null || typeof subtle !== 'object') return false
    const methods = subtle as Record<string, unknown>
    return WEB_CRYPTO_RSA_METHODS.every((method) => typeof methods[method] === 'function')
  } catch {
    return false
  }
}

function isRsaKeyHandle(value: unknown): value is RsaPublicKeyHandle | RsaPrivateKeyHandle {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    'type' in value &&
    'key' in value &&
    (value.kind === 'webcrypto' || value.kind === 'pure-js')
  )
}

function invalidInput(stage: 'rsa' | 'key' = 'rsa'): CryptoError {
  return new CryptoError('invalid-input', { stage })
}

function createWebCryptoRsaProvider(provider: CryptoProvider): RsaProvider {
  const kind = 'webcrypto' as const
  const capabilities: RsaProviderCapabilities = {
    keygen: true,
    oaepSha256: true,
    pssSha256: false,
    pkcs1Sha256: false,
    pemSpkiPkcs8: true,
    nonExportable: true,
  }

  function wrapPublic(key: CryptoKey): RsaPublicKeyHandle {
    return { kind, type: 'public', key }
  }

  function wrapPrivate(key: CryptoKey): RsaPrivateKeyHandle {
    return { kind, type: 'private', key, extractable: key.extractable }
  }

  async function resolvePublicKey(input: RsaPublicKeyInput): Promise<CryptoKey> {
    if (typeof input === 'string') {
      return importRsaPublicKey(input, { crypto: provider })
    }
    if (isRsaKeyHandle(input)) {
      if (input.kind !== kind || input.type !== 'public') throw invalidInput()
      assertRsaOaepCryptoKey(input.key, 'public')
      return input.key as CryptoKey
    }
    assertRsaOaepCryptoKey(input, 'public')
    return input as CryptoKey
  }

  async function resolvePrivateKey(input: RsaPrivateKeyInput): Promise<CryptoKey> {
    if (typeof input === 'string') {
      return importRsaPrivateKey(input, { crypto: provider })
    }
    if (isRsaKeyHandle(input)) {
      if (input.kind !== kind || input.type !== 'private') throw invalidInput()
      assertRsaOaepCryptoKey(input.key, 'private')
      return input.key as CryptoKey
    }
    assertRsaOaepCryptoKey(input, 'private')
    return input as CryptoKey
  }

  async function generateKeyPair(options: RsaGenerateKeyPairOptions = {}): Promise<RsaKeyPair> {
    if (typeof options !== 'object' || options === null) throw invalidInput('key')
    if (
      options.extractablePrivate !== undefined &&
      typeof options.extractablePrivate !== 'boolean'
    ) {
      throw invalidInput('key')
    }
    const pair = await generateRsaOaepKeyPair({
      crypto: provider,
      extractable: options.extractablePrivate ?? false,
    })
    return { publicKey: wrapPublic(pair.publicKey), privateKey: wrapPrivate(pair.privateKey) }
  }

  async function generateKeyPairPem(): Promise<RsaProviderKeyPairPem> {
    return generateRsaOaepKeyPairPem({ crypto: provider })
  }

  async function importPublicKey(key: string | CryptoKey): Promise<RsaPublicKeyHandle> {
    if (typeof key === 'string') {
      // Public material is not secret; importing it extractable lets callers
      // re-export/normalize the SPKI PEM they just imported.
      return wrapPublic(await importRsaPublicKey(key, { crypto: provider, extractable: true }))
    }
    assertRsaOaepCryptoKey(key, 'public')
    return wrapPublic(key)
  }

  async function importPrivateKey(
    key: string | CryptoKey,
    options: RsaImportPrivateKeyOptions = {},
  ): Promise<RsaPrivateKeyHandle> {
    if (typeof options !== 'object' || options === null) throw invalidInput()
    if (options.extractable !== undefined && typeof options.extractable !== 'boolean') {
      throw invalidInput()
    }
    if (typeof key === 'string') {
      return wrapPrivate(
        await importRsaPrivateKey(key, {
          crypto: provider,
          extractable: options.extractable ?? false,
        }),
      )
    }
    assertRsaOaepCryptoKey(key, 'private')
    return wrapPrivate(key)
  }

  async function exportPublicKeyPem(key: RsaPublicKeyInput): Promise<string> {
    const resolved =
      typeof key === 'string'
        ? await importRsaPublicKey(key, { crypto: provider, extractable: true })
        : await resolvePublicKey(key)
    return exportKeyToPem(resolved, 'public', { crypto: provider })
  }

  async function exportPrivateKeyPem(key: RsaPrivateKeyInput): Promise<string> {
    const resolved =
      typeof key === 'string'
        ? await importRsaPrivateKey(key, { crypto: provider, extractable: true })
        : await resolvePrivateKey(key)
    return exportKeyToPem(resolved, 'private', { crypto: provider })
  }

  async function encryptOaep(input: RsaOaepEncryptInput): Promise<Bytes> {
    if (typeof input !== 'object' || input === null) throw invalidInput()
    const publicKey = await resolvePublicKey(input.publicKey)
    return rsaOaepEncrypt(publicKey, input.plaintext, { crypto: provider })
  }

  async function decryptOaep(input: RsaOaepDecryptInput): Promise<Bytes> {
    if (typeof input !== 'object' || input === null) throw invalidInput()
    const privateKey = await resolvePrivateKey(input.privateKey)
    return rsaOaepDecrypt(privateKey, input.ciphertext, { crypto: provider })
  }

  return {
    kind,
    capabilities,
    generateKeyPair,
    generateKeyPairPem,
    importPublicKey,
    importPrivateKey,
    exportPublicKeyPem,
    exportPrivateKeyPem,
    encryptOaep,
    decryptOaep,
  }
}

function instantiateFallback(fallback: RsaProviderFallback | undefined): RsaProvider {
  if (fallback === undefined) throw new CryptoError('unsupported')
  let provider: RsaProvider
  try {
    provider = typeof fallback === 'function' ? fallback() : fallback
  } catch (error) {
    if (isCryptoError(error)) throw error
    throw new CryptoError('unsupported')
  }
  if (
    provider === null ||
    typeof provider !== 'object' ||
    typeof provider.encryptOaep !== 'function' ||
    typeof provider.decryptOaep !== 'function'
  ) {
    throw new CryptoError('invalid-input')
  }
  return provider
}

/**
 * Create the RSA provider for an endpoint. `auto` picks WebCrypto first and
 * only falls back when WebCrypto is unusable; operations never switch backend
 * (fail-closed). With no usable backend this throws `CryptoError('unsupported')`.
 */
export function createRsaProvider(options: CreateRsaProviderOptions = {}): RsaProvider {
  if (typeof options !== 'object' || options === null) throw invalidInput()
  const prefer = options.prefer ?? 'auto'
  if (prefer !== 'auto' && prefer !== 'webcrypto' && prefer !== 'pure-js') {
    throw invalidInput()
  }

  if (prefer === 'pure-js') return instantiateFallback(options.fallback)

  const webcryptoAvailable = detectWebCryptoRsa(options.crypto)
  if (prefer === 'webcrypto') {
    if (!webcryptoAvailable) throw new CryptoError('unsupported')
    return createWebCryptoRsaProvider(resolveCryptoProvider(options.crypto))
  }

  if (webcryptoAvailable) {
    return createWebCryptoRsaProvider(resolveCryptoProvider(options.crypto))
  }
  return instantiateFallback(options.fallback)
}
