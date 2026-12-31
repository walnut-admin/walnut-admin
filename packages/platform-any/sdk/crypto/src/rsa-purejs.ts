import type { NodeRSAOptions } from 'node-rsa'
import type { Bytes } from './encoding'
import type {
  RsaGenerateKeyPairOptions,
  RsaImportPrivateKeyOptions,
  RsaKeyPair,
  RsaOaepDecryptInput,
  RsaOaepEncryptInput,
  RsaPrivateKeyHandle,
  RsaPrivateKeyInput,
  RsaProvider,
  RsaProviderCapabilities,
  RsaPssSignInput,
  RsaPssVerifyInput,
  RsaPublicKeyHandle,
  RsaPublicKeyInput,
} from './rsa-provider'
import NodeRSA from 'node-rsa'
import { isUint8Array, utf8ToBytes } from './encoding'
import { CryptoError, isCryptoError } from './errors'
import {
  RSA_OAEP_MAX_PLAINTEXT_LENGTH,
  RSA_OAEP_MODULUS_LENGTH,
  RSA_OAEP_SHARED_EXPONENT,
} from './rsa-oaep'

/**
 * Pure-JS RSA fallback for endpoints without `crypto.subtle` (miniapp / old
 * WebViews). The ONLY module importing `node-rsa`; exposed only as a separate
 * `@walnut/crypto-sdk/rsa-purejs` entry (never re-exported / auto-loaded).
 * Explicit OAEP sha256 + PSS SHA-256/salt32, 190B/256B pre-checks, SPKI/PKCS#8
 * PEM only. Needs TextEncoder/TextDecoder/atob/btoa BEFORE import + a CSPRNG
 * (`globalThis.crypto.getRandomValues` or injected `random`; never Math.random).
 * Pure-JS keys are JS-resident and exportable (`nonExportable=false`); profile,
 * shims and threat model: README §2.6.
 */

/**
 * Suggested RSA-dedicated random pool size. node-rsa's prime search consumes
 * RNG per candidate and retries the whole p/q pair when the modulus is one
 * bit short (`n.bitLength() < 2048`), so keygen usage has an unbounded
 * geometric tail: 200 Node samples had p50 ~35 KiB / p99 ~194 KiB, and the
 * v0.4.5 release CI hit 339,633 B (> the former 256 KiB pool). 512 KiB is a
 * much safer engineering margin, NOT a hard upper bound — a pool that still
 * runs dry must keep failing closed.
 */
export const PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES = 512 * 1024
/**
 * Random bytes to reserve before a 2048-bit pure-JS keygen: the full
 * recommended pool, so callers with a smaller dedicated pool fail closed
 * before keygen rather than mid-way through a heavy-tail search.
 */
export const PURE_JS_RSA_KEYGEN_RANDOM_BYTES = PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES
/** PSS salt length used on sign/verify (WebCrypto/Node default-compatible v1 profile). */
export const PURE_JS_RSA_PSS_SALT_LENGTH = 32

const OAEP_HASH = 'sha256'
const PSS_HASH = 'sha256'

/**
 * Explicit schemes — never rely on node-rsa defaults (OAEP hash defaults to
 * sha1; PSS salt defaults to 20). Swapping either silently breaks interop
 * with WebCrypto / the server while still "succeeding".
 */
const SCHEME_OPTIONS: NodeRSAOptions = {
  encryptionScheme: { scheme: 'pkcs1_oaep', hash: OAEP_HASH },
  signingScheme: { scheme: 'pss', hash: PSS_HASH, saltLength: PURE_JS_RSA_PSS_SALT_LENGTH },
}

/**
 * Endpoint-injected CSPRNG (e.g. the miniapp wx pool's `createSyncRandomSource`).
 * `fillRandom` MUST be synchronous and MUST throw when unavailable/exhausted;
 * never fall back to math randomness. `ensureCapacity` is awaited before keygen
 * (2048-bit keygen usage is heavy-tailed: ~35 KiB median, 339,633 B observed;
 * see `PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES`).
 */
export interface PureJsRsaRandomSource {
  ensureCapacity?: (neededBytes: number) => Promise<void>
  fillRandom: (target: Uint8Array) => void
}

export interface CreatePureJsRsaProviderOptions {
  /** Optional CSPRNG injection; when omitted the browser entry uses globalThis.crypto. */
  random?: PureJsRsaRandomSource
}

interface PureJsKeyMaterial {
  readonly nodeRsa: NodeRSA
  readonly pem: string
}

type RsaRunResult<T> = { ok: true; value: T } | { ok: false; randomFailed: boolean }

interface WebApiHost {
  TextEncoder?: unknown
  TextDecoder?: unknown
  atob?: unknown
  btoa?: unknown
  crypto?: { getRandomValues?: unknown } | null
}

function webHost(): WebApiHost {
  return globalThis as unknown as WebApiHost
}

function invalidInput(stage: 'rsa' | 'key' = 'rsa'): CryptoError {
  return new CryptoError('invalid-input', { stage })
}

function unsupported(stage: 'rsa' | 'key' = 'rsa'): CryptoError {
  return new CryptoError('unsupported', { stage })
}

function assertWebApis(stage: 'rsa' | 'key'): void {
  const host = webHost()
  if (
    typeof host.TextEncoder !== 'function' ||
    typeof host.TextDecoder !== 'function' ||
    typeof host.atob !== 'function' ||
    typeof host.btoa !== 'function'
  ) {
    throw unsupported(stage)
  }
}

function hasWebCryptoRandom(): boolean {
  const candidate = webHost().crypto
  return (
    candidate !== null && candidate !== undefined && typeof candidate.getRandomValues === 'function'
  )
}

function schemeOptions(useInjectedRandom: boolean): NodeRSAOptions {
  // Injected random source => select the pure-JS engine even on Node's entry
  // (Node's default would use native keygen and bypass the injected source).
  // Prefer native BigInt when present; node-rsa falls back to jsbn by itself.
  return useInjectedRandom
    ? { ...SCHEME_OPTIONS, environment: 'browser', bigIntImpl: 'native' }
    : SCHEME_OPTIONS
}

/** Normalize PEM line endings and re-wrap the body at 64 columns (no trailing newline). */
function normalizePem(pem: string): string {
  const normalized = pem.replace(/\r\n?/g, '\n').trim()
  const lines = normalized.split('\n')
  if (lines.length < 3) return normalized
  const header = lines[0] ?? ''
  const footer = lines[lines.length - 1] ?? ''
  const match = /^-----BEGIN ([A-Z0-9 ]+)-----$/.exec(header)
  if (match === null || footer !== `-----END ${match[1]}-----`) return normalized
  const body = lines.slice(1, -1).join('').replace(/\s+/g, '')
  const wrapped = body.match(/.{1,64}/g)?.join('\n') ?? ''
  return `${header}\n${wrapped}\n${footer}`
}

function pemHeaderType(pem: string): 'public' | 'private' | null {
  if (pem.startsWith('-----BEGIN PUBLIC KEY-----') && pem.endsWith('-----END PUBLIC KEY-----')) {
    return 'public'
  }
  if (pem.startsWith('-----BEGIN PRIVATE KEY-----') && pem.endsWith('-----END PRIVATE KEY-----')) {
    return 'private'
  }
  return null
}

function assertProfile(key: NodeRSA): void {
  const bits = key.getKeySize()
  if (!Number.isInteger(bits) || bits < RSA_OAEP_MODULUS_LENGTH || bits % 8 !== 0) {
    throw invalidInput()
  }
  if (key.keyPair.e !== RSA_OAEP_SHARED_EXPONENT) throw invalidInput()
}

function isKeyHandle(value: unknown): value is RsaPublicKeyHandle | RsaPrivateKeyHandle {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    'type' in value &&
    'key' in value
  )
}

function asMaterial(value: unknown): PureJsKeyMaterial {
  if (typeof value !== 'object' || value === null) throw invalidInput()
  const candidate = value as { nodeRsa?: { encrypt?: unknown; decrypt?: unknown }; pem?: unknown }
  if (
    typeof candidate.nodeRsa?.encrypt !== 'function' ||
    typeof candidate.nodeRsa?.decrypt !== 'function' ||
    typeof candidate.pem !== 'string'
  ) {
    throw invalidInput()
  }
  return value as PureJsKeyMaterial
}

function normalizePlaintext(plaintext: unknown): Bytes {
  if (typeof plaintext === 'string') return new Uint8Array(utf8ToBytes(plaintext))
  if (isUint8Array(plaintext)) return new Uint8Array(plaintext)
  throw invalidInput()
}

/**
 * Create a pure-JS `RsaProvider` backed by node-rsa@2.1.0. No auto-load:
 * `createRsaProvider({ prefer: 'auto', fallback: () => createPureJsRsaProvider({ random }) })`.
 */
export function createPureJsRsaProvider(options: CreatePureJsRsaProviderOptions = {}): RsaProvider {
  if (typeof options !== 'object' || options === null) throw invalidInput('key')
  const randomSource = options.random
  if (randomSource !== undefined) {
    if (
      typeof randomSource !== 'object' ||
      randomSource === null ||
      typeof randomSource.fillRandom !== 'function' ||
      (randomSource.ensureCapacity !== undefined &&
        typeof randomSource.ensureCapacity !== 'function')
    ) {
      throw invalidInput('key')
    }
  }
  const useInjectedRandom = randomSource !== undefined

  const kind = 'pure-js' as const
  const capabilities: RsaProviderCapabilities = {
    keygen: true,
    oaepSha256: true,
    pssSha256: true,
    pkcs1Sha256: false,
    pemSpkiPkcs8: true,
    nonExportable: false,
  }

  function assertRuntime(key: NodeRSA, stage: 'rsa' | 'key'): void {
    assertWebApis(stage)
    if (
      randomSource === undefined &&
      key.$options.environment === 'browser' &&
      !hasWebCryptoRandom()
    ) {
      throw unsupported(stage)
    }
  }

  /**
   * Run one synchronous node-rsa operation. When a random source is injected,
   * node-rsa's backend randomBytes is temporarily pointed at it (restored in
   * `finally`). `randomFailed` records source failure even when the library
   * wraps the exception in a generic error.
   */
  function runWithRandomSource<T>(key: NodeRSA, run: () => T): RsaRunResult<T> {
    const random = randomSource
    if (random === undefined) {
      try {
        return { ok: true, value: run() }
      } catch {
        return { ok: false, randomFailed: false }
      }
    }
    const backend = key.keyPair.backend as unknown as {
      randomBytes?: (length: number) => Uint8Array
    }
    const original = backend.randomBytes
    if (typeof original !== 'function') return { ok: false, randomFailed: true }
    let randomFailed = false
    backend.randomBytes = (length: number): Uint8Array => {
      const target = new Uint8Array(length)
      try {
        random.fillRandom(target)
      } catch (error) {
        randomFailed = true
        throw error
      }
      return target
    }
    try {
      return { ok: true, value: run() }
    } catch {
      return { ok: false, randomFailed }
    } finally {
      backend.randomBytes = original
    }
  }

  function importKeyMaterial(pem: unknown, type: 'public' | 'private'): PureJsKeyMaterial {
    if (typeof pem !== 'string') throw invalidInput()
    if (pem.trim() === '') throw new CryptoError('key-unavailable', { stage: 'rsa' })
    const normalized = normalizePem(pem)
    if (pemHeaderType(normalized) !== type) throw invalidInput()
    const format = type === 'public' ? 'pkcs8-public-pem' : 'pkcs8-private-pem'
    let nodeRsa: NodeRSA
    try {
      nodeRsa = new NodeRSA(normalized, format, schemeOptions(useInjectedRandom))
      if (type === 'public' ? !nodeRsa.isPublic(true) : !nodeRsa.isPrivate()) {
        throw new Error('key type mismatch')
      }
    } catch {
      throw invalidInput()
    }
    assertProfile(nodeRsa)
    return { nodeRsa, pem: normalized }
  }

  function resolvePublicMaterial(input: RsaPublicKeyInput): PureJsKeyMaterial {
    if (typeof input === 'string') return importKeyMaterial(input, 'public')
    if (isKeyHandle(input)) {
      if (input.kind !== kind || input.type !== 'public') throw invalidInput()
      return asMaterial(input.key)
    }
    // WebCrypto CryptoKey handles cannot cross into the pure-JS provider.
    throw invalidInput()
  }

  function resolvePrivateMaterial(input: RsaPrivateKeyInput): PureJsKeyMaterial {
    if (typeof input === 'string') return importKeyMaterial(input, 'private')
    if (isKeyHandle(input)) {
      if (input.kind !== kind || input.type !== 'private') throw invalidInput()
      return asMaterial(input.key)
    }
    throw invalidInput()
  }

  function publicHandle(material: PureJsKeyMaterial): RsaPublicKeyHandle {
    return { kind, type: 'public', key: material }
  }

  function privateHandle(material: PureJsKeyMaterial): RsaPrivateKeyHandle {
    // Honest: JS-resident private material is always exportable.
    return { kind, type: 'private', key: material, extractable: true }
  }

  async function generateRawKeyPair(): Promise<{ publicKey: string; privateKey: string }> {
    if (randomSource?.ensureCapacity !== undefined) {
      try {
        await randomSource.ensureCapacity(PURE_JS_RSA_KEYGEN_RANDOM_BYTES)
      } catch {
        throw unsupported('key')
      }
    }
    let nodeRsa: NodeRSA
    try {
      nodeRsa = new NodeRSA()
      nodeRsa.setOptions(schemeOptions(useInjectedRandom))
      assertRuntime(nodeRsa, 'key')
    } catch (error) {
      if (isCryptoError(error)) throw error
      throw unsupported('key')
    }
    const generated = runWithRandomSource(nodeRsa, () =>
      nodeRsa.generateKeyPair(RSA_OAEP_MODULUS_LENGTH, RSA_OAEP_SHARED_EXPONENT),
    )
    if (!generated.ok) throw unsupported('key')
    try {
      assertProfile(nodeRsa)
      return {
        publicKey: normalizePem(nodeRsa.exportKey('pkcs8-public-pem') as string),
        privateKey: normalizePem(nodeRsa.exportKey('pkcs8-private-pem') as string),
      }
    } catch (error) {
      if (isCryptoError(error)) throw error
      throw unsupported('key')
    }
  }

  async function generateKeyPair(options: RsaGenerateKeyPairOptions = {}): Promise<RsaKeyPair> {
    if (typeof options !== 'object' || options === null) throw invalidInput('key')
    if (
      options.extractablePrivate !== undefined &&
      typeof options.extractablePrivate !== 'boolean'
    ) {
      throw invalidInput('key')
    }
    const pems = await generateRawKeyPair()
    // Separate public/private instances: a public handle must never carry
    // private components. `extractablePrivate` is advisory only in pure JS.
    const publicKey = publicHandle(importKeyMaterial(pems.publicKey, 'public'))
    const privateKey = privateHandle(importKeyMaterial(pems.privateKey, 'private'))
    return { publicKey, privateKey }
  }

  async function generateKeyPairPem(): Promise<{ publicKey: string; privateKey: string }> {
    return generateRawKeyPair()
  }

  async function importPublicKey(key: string | CryptoKey): Promise<RsaPublicKeyHandle> {
    return publicHandle(importKeyMaterial(key, 'public'))
  }

  async function importPrivateKey(
    key: string | CryptoKey,
    options: RsaImportPrivateKeyOptions = {},
  ): Promise<RsaPrivateKeyHandle> {
    if (typeof options !== 'object' || options === null) throw invalidInput()
    if (options.extractable !== undefined && typeof options.extractable !== 'boolean') {
      throw invalidInput()
    }
    return privateHandle(importKeyMaterial(key, 'private'))
  }

  async function exportPublicKeyPem(key: RsaPublicKeyInput): Promise<string> {
    const material = resolvePublicMaterial(key)
    try {
      return normalizePem(material.nodeRsa.exportKey('pkcs8-public-pem') as string)
    } catch {
      throw new CryptoError('key-unavailable', { stage: 'rsa' })
    }
  }

  async function exportPrivateKeyPem(key: RsaPrivateKeyInput): Promise<string> {
    const material = resolvePrivateMaterial(key)
    try {
      return normalizePem(material.nodeRsa.exportKey('pkcs8-private-pem') as string)
    } catch {
      throw new CryptoError('key-unavailable', { stage: 'rsa' })
    }
  }

  async function encryptOaep(input: RsaOaepEncryptInput): Promise<Bytes> {
    if (typeof input !== 'object' || input === null) throw invalidInput()
    const material = resolvePublicMaterial(input.publicKey)
    assertRuntime(material.nodeRsa, 'rsa')
    const plaintext = normalizePlaintext(input.plaintext)
    // Pre-check BEFORE node-rsa: >190B would silently produce a 512B
    // multi-block ciphertext instead of failing.
    if (plaintext.length > RSA_OAEP_MAX_PLAINTEXT_LENGTH) {
      throw new CryptoError('payload-too-large', { stage: 'rsa' })
    }
    const result = runWithRandomSource(material.nodeRsa, () =>
      material.nodeRsa.encrypt(plaintext, 'buffer'),
    )
    if (!result.ok)
      throw new CryptoError(result.randomFailed ? 'unsupported' : 'invalid-input', { stage: 'rsa' })
    return new Uint8Array(result.value)
  }

  async function decryptOaep(input: RsaOaepDecryptInput): Promise<Bytes> {
    if (typeof input !== 'object' || input === null) throw invalidInput()
    const material = resolvePrivateMaterial(input.privateKey)
    assertRuntime(material.nodeRsa, 'rsa')
    if (!isUint8Array(input.ciphertext) || input.ciphertext.length === 0) throw invalidInput()
    const expectedLength = material.nodeRsa.getKeySize() / 8
    if (
      !Number.isInteger(expectedLength) ||
      expectedLength <= 0 ||
      input.ciphertext.length !== expectedLength
    ) {
      throw new CryptoError('decrypt-failed', { stage: 'rsa' })
    }
    const ciphertext = new Uint8Array(input.ciphertext)
    const result = runWithRandomSource(material.nodeRsa, () =>
      material.nodeRsa.decrypt(ciphertext, 'buffer'),
    )
    if (!result.ok) {
      throw new CryptoError(result.randomFailed ? 'unsupported' : 'decrypt-failed', {
        stage: 'rsa',
      })
    }
    return new Uint8Array(result.value)
  }

  async function signPss(input: RsaPssSignInput): Promise<Bytes> {
    if (typeof input !== 'object' || input === null) throw invalidInput()
    const material = resolvePrivateMaterial(input.privateKey)
    assertRuntime(material.nodeRsa, 'rsa')
    const message = normalizePlaintext(input.message)
    const result = runWithRandomSource(material.nodeRsa, () =>
      material.nodeRsa.sign(message, 'buffer'),
    )
    if (!result.ok)
      throw new CryptoError(result.randomFailed ? 'unsupported' : 'invalid-input', { stage: 'rsa' })
    return new Uint8Array(result.value)
  }

  async function verifyPss(input: RsaPssVerifyInput): Promise<boolean> {
    // Verification is a predicate: malformed signatures / wrong keys / bad
    // encodings are `false`, never a thrown library error.
    try {
      if (typeof input !== 'object' || input === null) return false
      const material = resolvePublicMaterial(input.publicKey)
      const message = normalizePlaintext(input.message)
      if (!isUint8Array(input.signature)) return false
      const expectedLength = material.nodeRsa.getKeySize() / 8
      if (!Number.isInteger(expectedLength) || input.signature.length !== expectedLength) {
        return false
      }
      return material.nodeRsa.verify(message, new Uint8Array(input.signature)) === true
    } catch {
      return false
    }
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
    signPss,
    verifyPss,
  }
}
