import type { Bytes } from './encoding'
import type { CryptoProviderInput } from './provider'

/**
 * P-256 / ES256 shared types. The WebCrypto provider lives in
 * `@walnut/crypto-sdk/p256`; the pure-JS (noble) provider in
 * `@walnut/crypto-sdk/p256-purejs`. Both implement the same `P256Provider`.
 */

export type P256ProviderKind = 'webcrypto' | 'pure-js'

/** UTF-8 string or raw bytes. Strings are encoded as UTF-8 before SHA-256. */
export type P256Message = Uint8Array | string

export interface P256ProviderCapabilities {
  readonly keygen: boolean
  readonly es256: boolean
  /** `true` only when the backend can keep the private key non-extractable (WebCrypto). */
  readonly nonExportable: boolean
  readonly privateKeyJwkImport: boolean
  readonly spkiBase64Url: boolean
}

/**
 * Opaque public-key handle. WebCrypto handles hold a `CryptoKey` in `key`;
 * pure-JS handles hold the uncompressed public point (public material).
 * `spki` / `fp` / `kid` are always the canonical P-256 values derived from
 * the same SPKI DER bytes.
 */
export interface P256PublicKeyHandle {
  readonly kind: P256ProviderKind
  readonly type: 'public'
  readonly key: unknown
  /** Canonical SPKI DER, base64url without padding. */
  readonly spki: string
  /** `sha256(SPKI DER)` as 64 lowercase hex characters. */
  readonly fp: string
  /** `sk1-` + base64url(sha256(SPKI DER)[0..12]) (20 characters total). */
  readonly kid: string
}

/**
 * Opaque private-key handle. The pure-JS generator keeps the scalar in a
 * module-private WeakMap keyed by this handle object; it is never a property
 * of the handle. `extractable` reports whether `exportPrivateKeyJwk` can
 * succeed (WebCrypto default: `false`; pure-JS: honestly `true` in memory).
 */
export interface P256PrivateKeyHandle {
  readonly kind: P256ProviderKind
  readonly type: 'private'
  readonly key: unknown
  readonly extractable: boolean
  readonly publicKey: P256PublicKeyHandle
}

export type P256PublicKeyInput = P256PublicKeyHandle | CryptoKey | string | Uint8Array
export type P256PrivateKeyInput = P256PrivateKeyHandle | CryptoKey

export interface P256KeyPair {
  readonly publicKey: P256PublicKeyHandle
  readonly privateKey: P256PrivateKeyHandle
  /** Convenience copies of `publicKey.spki` / `.fp` / `.kid`. */
  readonly spki: string
  readonly fp: string
  readonly kid: string
}

export interface P256GenerateKeyPairOptions {
  /**
   * WebCrypto only: default `false` → private key is non-extractable. Passing
   * `false` never degrades to an extractable key; a backend that returns one
   * fails with `CryptoError('unsupported')`. Pure-JS keys are JS-resident and
   * therefore always exportable in memory.
   */
  extractablePrivate?: boolean
}

export interface P256ImportPrivateKeyOptions {
  /** WebCrypto only: import the JWK as extractable (default `false`). */
  extractable?: boolean
}

export interface P256SignInput {
  privateKey: P256PrivateKeyInput
  message: P256Message
}

export interface P256VerifyInput {
  publicKey: P256PublicKeyInput
  message: P256Message
  /** Raw 64-byte `r || s` or its unpadded base64url (86 characters). */
  signature: Uint8Array | string
}

/**
 * Normalized private JWK for sealed persistence (the only way callers should
 * store a pure-JS key). `importPrivateKeyJwk` accepts the same shape; the
 * extra `ext` / `key_ops` / `alg` members are advisory and not trusted on
 * import.
 */
export interface P256PrivateKeyJwk {
  readonly kty: 'EC'
  readonly crv: 'P-256'
  readonly x: string
  readonly y: string
  readonly d: string
  readonly ext: true
  readonly key_ops: readonly 'sign'[]
  readonly alg: 'ES256'
}

export interface P256Provider {
  readonly kind: P256ProviderKind
  readonly capabilities: P256ProviderCapabilities
  generateKeyPair: (options?: P256GenerateKeyPairOptions) => Promise<P256KeyPair>
  /** Import canonical P-256 SPKI (base64url string, DER bytes, or handle). */
  importPublicKey: (key: P256PublicKeyInput) => Promise<P256PublicKeyHandle>
  /**
   * Import a P-256 private JWK. The public point (`x`/`y`) must match the
   * private scalar (`d`); WebCrypto additionally proves the match by a
   * sign/verify self-check before returning.
   */
  importPrivateKeyJwk: (
    jwk: unknown,
    options?: P256ImportPrivateKeyOptions,
  ) => Promise<P256PrivateKeyHandle>
  /** Export SPKI DER as base64url (no padding). */
  exportPublicKey: (key: P256PublicKeyInput) => Promise<string>
  /**
   * Explicit secret-releasing API for sealing into encrypted storage. Fails
   * `key-unavailable` for non-extractable WebCrypto keys and for default
   * WebCrypto-generated keys.
   */
  exportPrivateKeyJwk: (key: P256PrivateKeyInput) => Promise<P256PrivateKeyJwk>
  /** ES256 over `message`; returns unpadded base64url of the 64-byte `r || s`. */
  sign: (input: P256SignInput) => Promise<string>
  /** ES256 over `message`; returns the raw 64-byte `r || s`. */
  signBytes: (input: P256SignInput) => Promise<Bytes>
  /** Predicate: malformed SPKI / signature / wrong key returns `false`, never throws. */
  verify: (input: P256VerifyInput) => Promise<boolean>
}

/**
 * Endpoint-injected synchronous CSPRNG (e.g. the miniapp random pool's
 * `createSyncRandomSource`). `fillRandom` MUST throw when unavailable
 * or exhausted; at least 256 bytes are reserved before keygen and 128 before
 * each sign. Never fall back to math randomness.
 */
export interface PureJsP256RandomSource {
  ensureCapacity?: (neededBytes: number) => Promise<void>
  fillRandom: (target: Uint8Array) => void
}

export interface CreatePureJsP256ProviderOptions {
  random?: PureJsP256RandomSource
  /** ADR §6.3 shape: synchronous CSPRNG returning exactly `length` bytes. */
  randomBytes?: (length: number) => Uint8Array
}

export interface CreateP256ProviderOptions {
  crypto?: CryptoProviderInput
}

/** Stateless WebCrypto helpers accept an explicit provider (tests / non-global hosts). */
export interface P256WebCryptoOptions {
  crypto?: CryptoProviderInput
}

/** Stateless pure-JS helpers accept an explicit CSPRNG source. */
export interface P256PureJsOptions {
  random?: PureJsP256RandomSource
  randomBytes?: (length: number) => Uint8Array
}
