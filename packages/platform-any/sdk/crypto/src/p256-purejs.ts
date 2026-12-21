import type { ECDSA } from '@noble/curves/abstract/weierstrass.js'
import type { Bytes } from './encoding'
import type {
  CreatePureJsP256ProviderOptions,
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
  P256PureJsOptions,
  P256SignInput,
  P256VerifyInput,
  PureJsP256RandomSource,
} from './p256-types'
import { ecdsa } from '@noble/curves/abstract/weierstrass.js'
import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToBase64Url, isUint8Array } from './encoding'
import { CryptoError } from './errors'
import {
  buildP256PrivateKeyJwk,
  equalP256Bytes,
  normalizeP256Message,
  P256_SIGNATURE_BYTES,
  p256Fingerprint,
  p256SpkiFromUncompressedPoint,
  parseP256PrivateKeyJwk,
  parseP256Spki,
  tryNormalizeP256Message,
  tryParseP256Signature,
} from './p256-common'

/**
 * `@walnut/crypto-sdk/p256-purejs` — ES256 over `@noble/curves` P-256 for
 * hosts without `crypto.subtle` (miniapp / old WebViews). The ONLY module
 * importing `@noble/curves`; never re-exported from the root entry or main
 * IIFE. Inject a CSPRNG source (`random`) on miniapp; missing/exhausted RNG
 * fails closed (`unsupported`), never `Math.random`.
 * Scalar stays in a module-private WeakMap keyed by the opaque handle, never
 * on the handle. JS-resident keys are exportable in memory (`nonExportable:
 * false`); `exportPrivateKeyJwk` is only for sealing into encrypted storage.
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
  CreatePureJsP256ProviderOptions,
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
  P256PureJsOptions,
  P256SignInput,
  P256VerifyInput,
  PureJsP256RandomSource,
} from './p256-types'

/** Random bytes reserved before pure-JS keygen (construction + keygen measured: 96 B). */
export const PURE_JS_P256_KEYGEN_RANDOM_BYTES = 256
/** Random bytes reserved before each pure-JS signature (construction + sign measured: 96 B first, 48 B after). */
export const PURE_JS_P256_SIGN_RANDOM_BYTES = 128
/** Suggested dedicated random pool size for the miniapp / mobile pure-JS adapter. */
export const PURE_JS_P256_RECOMMENDED_RANDOM_POOL_BYTES = 4096
/** Random bytes noble's scalar blinding requests per call (measured; internal). */
const PURE_JS_P256_RANDOM_CALL_BYTES = 48

interface PureJsPrivateKeyState {
  readonly scalar: Uint8Array
  readonly point: Bytes
  readonly publicKey: P256PublicKeyHandle
}

/**
 * Module-private scalar registry. Keyed by the handle object, shared across
 * provider instances so stateless helpers accept handles created elsewhere.
 * Nothing here is reachable from `JSON.stringify(handle)` or handle keys.
 */
const PRIVATE_KEY_STATES = new WeakMap<P256PrivateKeyHandle, PureJsPrivateKeyState>()

function invalidInput(): CryptoError {
  return new CryptoError('invalid-input', { stage: 'p256' })
}

function unsupported(): CryptoError {
  return new CryptoError('unsupported', { stage: 'p256' })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPlainObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPublicKeyHandle(value: unknown): value is P256PublicKeyHandle {
  return isRecord(value) && typeof value.kind === 'string' && value.type === 'public'
}

function isPrivateKeyHandle(value: unknown): value is P256PrivateKeyHandle {
  return isRecord(value) && typeof value.kind === 'string' && value.type === 'private'
}

function validateRandomSource(value: unknown): PureJsP256RandomSource | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value) || typeof value.fillRandom !== 'function') throw invalidInput()
  if (value.ensureCapacity !== undefined && typeof value.ensureCapacity !== 'function') {
    throw invalidInput()
  }
  return value as unknown as PureJsP256RandomSource
}

/** Ambient WebCrypto CSPRNG (Node / browser / mobile WebView); null when absent. */
function ambientRandomSource(): PureJsP256RandomSource | null {
  try {
    const host = globalThis as {
      crypto?: { getRandomValues?: (target: Uint8Array) => Uint8Array } | null
    }
    const cryptoApi = host.crypto
    if (
      cryptoApi === undefined ||
      cryptoApi === null ||
      typeof cryptoApi.getRandomValues !== 'function'
    ) {
      return null
    }
    const fillRandom = cryptoApi.getRandomValues
    return {
      fillRandom(target: Uint8Array): void {
        const chunk = 65_536
        for (let offset = 0; offset < target.length; offset += chunk) {
          fillRandom.call(
            cryptoApi,
            target.subarray(offset, Math.min(target.length, offset + chunk)),
          )
        }
      },
    }
  } catch {
    return null
  }
}

function createPureJsP256ProviderInternal(options: CreatePureJsP256ProviderOptions): P256Provider {
  if (!isPlainObject(options)) throw invalidInput()
  const injectedRandom = validateRandomSource(options.random)
  if (options.randomBytes !== undefined && typeof options.randomBytes !== 'function') {
    throw invalidInput()
  }
  if (injectedRandom !== undefined && options.randomBytes !== undefined) throw invalidInput()
  const randomBytesOption = options.randomBytes
  const wrappedRandomBytes: PureJsP256RandomSource | undefined =
    randomBytesOption === undefined
      ? undefined
      : {
          fillRandom(target: Uint8Array): void {
            let bytes: unknown
            try {
              bytes = randomBytesOption(target.length)
            } catch {
              throw new Error('random source failed')
            }
            if (!isUint8Array(bytes) || bytes.length !== target.length) {
              throw new Error('random source returned invalid bytes')
            }
            target.set(bytes)
          },
        }
  const injected = injectedRandom ?? wrappedRandomBytes
  let ambient: PureJsP256RandomSource | null | undefined

  const kind = 'pure-js' as const
  const capabilities: P256ProviderCapabilities = {
    keygen: true,
    es256: true,
    nonExportable: false,
    privateKeyJwkImport: true,
    spkiBase64Url: true,
  }

  let signingCurve: ECDSA | null = null
  let signingSource: PureJsP256RandomSource | null = null
  let verifyCurve: ECDSA | null = null
  let randomFailure = false

  function currentRandomSource(): PureJsP256RandomSource | null {
    if (injected !== undefined) return injected
    if (ambient === undefined) ambient = ambientRandomSource()
    return ambient
  }

  async function ensureRandom(needed: number): Promise<PureJsP256RandomSource> {
    const source = currentRandomSource()
    if (source === null) throw unsupported()
    if (source.ensureCapacity !== undefined) {
      try {
        await source.ensureCapacity(needed)
      } catch {
        throw unsupported()
      }
    }
    return source
  }

  function takeRandom(source: PureJsP256RandomSource, length: number): Uint8Array {
    if (!Number.isInteger(length) || length < 1 || length > 65_536) {
      randomFailure = true
      throw new Error('invalid random length')
    }
    const target = new Uint8Array(length)
    try {
      source.fillRandom(target)
    } catch {
      randomFailure = true
      throw new Error('random source failed')
    }
    return target
  }

  /**
   * Lazily construct the noble ECDSA instance bound to the injected CSPRNG.
   * Construction probes the source (48 B); an unusable source fails closed
   * before any key material exists. The probe also enables noble's
   * scalar-blinding path for every subsequent multiply.
   */
  async function getSigningCurve(needed: number): Promise<ECDSA> {
    const source = await ensureRandom(needed)
    if (signingCurve !== null && signingSource === source) return signingCurve

    randomFailure = false
    let created: ECDSA
    try {
      created = ecdsa(p256.Point, sha256, {
        randomBytes: (length = PURE_JS_P256_RANDOM_CALL_BYTES) => takeRandom(source, length),
      })
    } catch {
      throw unsupported()
    }
    if (randomFailure) {
      signingCurve = null
      signingSource = null
      throw unsupported()
    }
    signingCurve = created
    signingSource = source
    return created
  }

  /**
   * Verification uses only public data: a separate curve instance whose
   * randomBytes probe fails (blinding is unnecessary and no CSPRNG is
   * required). This keeps `verify` usable on hosts without any RNG.
   */
  function getVerifyCurve(): ECDSA {
    if (verifyCurve === null) {
      verifyCurve = ecdsa(p256.Point, sha256, {
        randomBytes: () => {
          throw new Error('random unavailable for public verification')
        },
      })
    }
    return verifyCurve
  }

  function makePublicHandle(
    point: Bytes,
    spki: string,
    fp: string,
    kid: string,
  ): P256PublicKeyHandle {
    return { kind, type: 'public', key: point, spki, fp, kid }
  }

  function registerPrivateKey(
    scalar: Uint8Array,
    point: Bytes,
    spki: string,
    fp: string,
    kid: string,
  ): P256PrivateKeyHandle {
    const publicKey = makePublicHandle(point, spki, fp, kid)
    const handle: P256PrivateKeyHandle = {
      kind,
      type: 'private',
      // Opaque non-secret token: only public point bytes. The scalar is in
      // PRIVATE_KEY_STATES, never on the handle.
      key: point,
      extractable: true,
      publicKey,
    }
    PRIVATE_KEY_STATES.set(handle, { scalar: new Uint8Array(scalar), point, publicKey })
    return handle
  }

  function resolvePrivateState(input: unknown): PureJsPrivateKeyState {
    if (!isPrivateKeyHandle(input)) throw invalidInput()
    if (input.kind !== kind || input.type !== 'private') throw invalidInput()
    const state = PRIVATE_KEY_STATES.get(input)
    if (state === undefined) throw invalidInput()
    return state
  }

  function resolvePublicPoint(input: unknown): Bytes {
    if (typeof input === 'string' || isUint8Array(input)) return parseP256Spki(input).point
    if (isPublicKeyHandle(input)) {
      if (input.kind !== kind || input.type !== 'public') throw invalidInput()
      return parseP256Spki(input.spki).point
    }
    // WebCrypto CryptoKey objects cannot cross into the pure-JS provider.
    throw invalidInput()
  }

  async function generateKeyPair(options: P256GenerateKeyPairOptions = {}): Promise<P256KeyPair> {
    if (!isPlainObject(options)) throw invalidInput()
    if (
      options.extractablePrivate !== undefined &&
      typeof options.extractablePrivate !== 'boolean'
    ) {
      throw invalidInput()
    }

    const curve = await getSigningCurve(PURE_JS_P256_KEYGEN_RANDOM_BYTES)
    randomFailure = false
    let secretKey: Uint8Array
    let point: Uint8Array
    try {
      secretKey = curve.utils.randomSecretKey()
      point = curve.getPublicKey(secretKey, false)
    } catch {
      throw unsupported()
    }
    if (randomFailure) throw unsupported()
    if (secretKey.length !== 32 || point.length !== 65) throw unsupported()

    const pointCopy: Bytes = new Uint8Array(point)
    const spki = p256SpkiFromUncompressedPoint(pointCopy)
    const parsed = parseP256Spki(spki)
    const fingerprint = p256Fingerprint(parsed.der)
    const privateKey = registerPrivateKey(
      secretKey,
      pointCopy,
      parsed.spki,
      fingerprint.fp,
      fingerprint.kid,
    )
    return {
      publicKey: privateKey.publicKey,
      privateKey,
      spki: parsed.spki,
      fp: fingerprint.fp,
      kid: fingerprint.kid,
    }
  }

  async function importPublicKey(key: unknown): Promise<P256PublicKeyHandle> {
    if (typeof key === 'string' || isUint8Array(key)) {
      const parsed = parseP256Spki(key)
      const { fp, kid } = p256Fingerprint(parsed.der)
      return makePublicHandle(parsed.point, parsed.spki, fp, kid)
    }
    if (isPublicKeyHandle(key)) {
      if (key.kind !== kind || key.type !== 'public') throw invalidInput()
      const parsed = parseP256Spki(key.spki)
      const { fp, kid } = p256Fingerprint(parsed.der)
      return makePublicHandle(parsed.point, parsed.spki, fp, kid)
    }
    throw invalidInput()
  }

  async function importPrivateKeyJwk(
    jwk: unknown,
    options: P256ImportPrivateKeyOptions = {},
  ): Promise<P256PrivateKeyHandle> {
    if (!isPlainObject(options)) throw invalidInput()
    if (options.extractable !== undefined && typeof options.extractable !== 'boolean') {
      throw invalidInput()
    }
    const parsed = parseP256PrivateKeyJwk(jwk)

    // Derive the public point from `d` and require it to equal the JWK x/y.
    // This also requires a CSPRNG because the secret-scalar multiply is blinded.
    const curve = await getSigningCurve(PURE_JS_P256_SIGN_RANDOM_BYTES)
    randomFailure = false
    let derived: Uint8Array
    try {
      derived = curve.getPublicKey(parsed.d, false)
    } catch {
      throw unsupported()
    }
    if (randomFailure) throw unsupported()
    if (!equalP256Bytes(derived, parsed.point)) throw invalidInput()

    return registerPrivateKey(parsed.d, parsed.point, parsed.spki, parsed.fp, parsed.kid)
  }

  async function exportPublicKey(key: unknown): Promise<string> {
    if (typeof key === 'string' || isUint8Array(key)) return parseP256Spki(key).spki
    if (isPublicKeyHandle(key)) {
      if (key.kind !== kind || key.type !== 'public') throw invalidInput()
      return parseP256Spki(key.spki).spki
    }
    throw invalidInput()
  }

  async function exportPrivateKeyJwk(key: P256PrivateKeyInput): Promise<P256PrivateKeyJwk> {
    const state = resolvePrivateState(key)
    return buildP256PrivateKeyJwk(
      state.point.subarray(1, 33),
      state.point.subarray(33, 65),
      state.scalar,
    )
  }

  async function signBytes(input: P256SignInput): Promise<Bytes> {
    if (!isRecord(input)) throw invalidInput()
    const state = resolvePrivateState(input.privateKey)
    const message = normalizeP256Message(input.message)
    const curve = await getSigningCurve(PURE_JS_P256_SIGN_RANDOM_BYTES)
    randomFailure = false
    let signature: Uint8Array
    try {
      // RFC 6979 deterministic nonce (prehash SHA-256, low-S). The only
      // CSPRNG use is noble's scalar blinding; failure is tracked below.
      signature = curve.sign(message, state.scalar, {
        prehash: true,
        lowS: true,
        format: 'compact',
      })
    } catch {
      throw unsupported()
    }
    if (randomFailure) throw unsupported()
    if (signature.length !== P256_SIGNATURE_BYTES) throw unsupported()
    return new Uint8Array(signature)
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
      const point = resolvePublicPoint(input.publicKey)
      // ADR: no low-S wire rule. WebCrypto / Node crypto accept high-S; noble
      // must be told so explicitly, otherwise it rejects ~half of valid sigs.
      return (
        getVerifyCurve().verify(signature, message, point, {
          prehash: true,
          lowS: false,
          format: 'compact',
        }) === true
      )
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
 * Create a pure-JS P-256 provider backed by `@noble/curves`. Inject
 * `random: { ensureCapacity?, fillRandom }` on miniapp / mobile (CSPRNG only);
 * without it, `globalThis.crypto.getRandomValues` is used when available, and
 * keygen / sign / private-JWK import fail closed when no CSPRNG exists.
 */
export function createPureJsP256Provider(
  options: CreatePureJsP256ProviderOptions = {},
): P256Provider {
  return createPureJsP256ProviderInternal(options)
}

/** Alias of `createPureJsP256Provider` (ADR 0055 §6.3 naming). */
export const createP256PureJsProvider = createPureJsP256Provider

/** Generate a pure-JS P-256 key pair (in-memory scalar behind an opaque handle). */
export async function generateP256KeyPair(
  options: P256PureJsOptions & P256GenerateKeyPairOptions = {},
): Promise<P256KeyPair> {
  if (!isPlainObject(options)) throw invalidInput()
  return createPureJsP256Provider({
    random: options.random,
    randomBytes: options.randomBytes,
  }).generateKeyPair({ extractablePrivate: options.extractablePrivate })
}

/** Import canonical P-256 SPKI (base64url string / DER bytes / pure-JS handle). */
export async function importP256Spki(
  spki: string | Uint8Array,
  options: P256PureJsOptions = {},
): Promise<P256PublicKeyHandle> {
  if (!isPlainObject(options)) throw invalidInput()
  return createPureJsP256Provider({
    random: options.random,
    randomBytes: options.randomBytes,
  }).importPublicKey(spki)
}

/** Export canonical P-256 SPKI DER as unpadded base64url. */
export async function exportP256Spki(
  publicKey: P256PublicKeyInput,
  options: P256PureJsOptions = {},
): Promise<string> {
  if (!isPlainObject(options)) throw invalidInput()
  return createPureJsP256Provider({
    random: options.random,
    randomBytes: options.randomBytes,
  }).exportPublicKey(publicKey)
}

/** ES256 sign (pure JS, RFC 6979) → unpadded base64url of the raw 64-byte `r || s`. */
export async function signP256Sha256(
  privateKey: P256PrivateKeyInput,
  message: P256Message,
  options: P256PureJsOptions = {},
): Promise<string> {
  if (!isPlainObject(options)) throw invalidInput()
  return createPureJsP256Provider({
    random: options.random,
    randomBytes: options.randomBytes,
  }).sign({ privateKey, message })
}

/** ES256 sign (pure JS, RFC 6979) → raw 64-byte `r || s` (IEEE P1363). */
export async function signP256Sha256Bytes(
  privateKey: P256PrivateKeyInput,
  message: P256Message,
  options: P256PureJsOptions = {},
): Promise<Bytes> {
  if (!isPlainObject(options)) throw invalidInput()
  return createPureJsP256Provider({
    random: options.random,
    randomBytes: options.randomBytes,
  }).signBytes({ privateKey, message })
}

/**
 * ES256 verify predicate (pure JS, no WebCrypto required). Accepts base64url
 * SPKI / DER bytes / pure-JS handle and raw 64-byte or base64url signatures.
 * Never throws: malformed input, non-P-256 SPKI, wrong length, padding,
 * tampering and wrong keys all return `false`. High-S signatures are accepted.
 */
export async function verifyP256Sha256(
  publicKey: P256PublicKeyInput,
  message: P256Message,
  signature: Uint8Array | string,
  options: P256PureJsOptions = {},
): Promise<boolean> {
  try {
    if (!isPlainObject(options)) return false
    return await createPureJsP256Provider({
      random: options.random,
      randomBytes: options.randomBytes,
    }).verify({
      publicKey,
      message,
      signature,
    })
  } catch {
    return false
  }
}
