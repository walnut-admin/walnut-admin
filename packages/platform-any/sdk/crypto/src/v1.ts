import type { CipherEnvelope, CipherResponseEnvelope } from '@walnut/contract/crypto-wire'
import type { Bytes } from './encoding'
import type { CryptoProviderInput } from './provider'
import type { RsaPrivateKeyInput, RsaProvider } from './rsa-provider'
import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
import { aesGcmDecrypt, aesGcmEncrypt, exportAesKeyToRaw, generateAes256Key } from './aes-gcm'
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  concatBytes,
  isUint8Array,
  utf8ToBytes,
} from './encoding'
import { CryptoError } from './errors'
import { randomBytes, resolveCryptoProvider } from './provider'
import { rsaOaepDecrypt, rsaOaepEncrypt } from './rsa-oaep'

/**
 * Legacy v1 wire codecs — byte-for-byte compatible with existing admin + server:
 * request  = base64(JSON{ enc:'AES_256_GCM', key, iv, ct, tag }) — key=RSA-OAEP-SHA256(32B AES key)
 * response = base64(JSON{ cipher, key }) — key=RSA-OAEP-SHA256(key(32)|iv(12)|tag(16)) 60B blob
 * v1 has exactly these two fixed shapes (no version / AAD); no generic "any envelope" API:
 * `seal = encryptRequestField`, `open = decryptResponseField`; low-level `sealV1Envelope` /
 * `openV1Envelope` are request-shape only. v2 needs a new API + contract + server double-read.
 * Full format / boundary docs: packages/platform-any/sdk/crypto/README.md
 */

export const V1_REQUEST_ENC = 'AES_256_GCM' as const
export const V1_KEY_BLOB_BYTES =
  AES_GCM_WIRE.KEY_LENGTH + AES_GCM_WIRE.IV_LENGTH + AES_GCM_WIRE.TAG_LENGTH

export type V1RequestEnvelope = CipherEnvelope
export type V1ResponseEnvelope = CipherResponseEnvelope

export interface V1KeyMaterial {
  key: Bytes
  iv: Bytes
  tag: Bytes
}

export interface V1CryptoOptions {
  crypto?: CryptoProviderInput
}

/**
 * Client device RSA private-key input for opening response envelopes.
 * `CryptoKey` allows a non-extractable key held in IndexedDB; PEM remains for
 * legacy records. The caller owns which key(s) to try.
 */
export type V1ResponsePrivateKey = CryptoKey | string

export interface SealV1EnvelopeInput extends V1CryptoOptions {
  plaintext: string
  recipientPublicKeyPem: string
}

/**
 * Deterministic-vector input for `sealV1EnvelopeForKAT` ONLY. The ordinary
 * `sealV1Envelope` / `encryptRequestField` APIs have no key/IV override: they
 * always generate a fresh 32-byte AES key and a fresh 12-byte IV per call.
 * Never reuse a supplied key/IV across messages in production.
 */
export interface SealV1EnvelopeKatInput extends V1CryptoOptions {
  plaintext: string
  recipientPublicKeyPem: string
  key: Uint8Array
  iv: Uint8Array
}

function invalid(stage: 'parse' | 'rsa' | 'aes'): CryptoError {
  return new CryptoError('invalid-input', { stage })
}

function parseJsonObject(encoded: unknown): Record<string, unknown> {
  if (typeof encoded !== 'string' || encoded.length === 0) throw invalid('parse')
  let text: string
  try {
    text = bytesToUtf8(base64ToBytes(encoded))
  } catch {
    throw invalid('parse')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw invalid('parse')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw invalid('parse')
  return parsed as Record<string, unknown>
}

interface ParsedRequestEnvelope {
  envelope: CipherEnvelope
  wrappedKeyBytes: Bytes
  ivBytes: Bytes
  ctBytes: Bytes
  tagBytes: Bytes
}

function parseRequestEnvelopeObject(record: Record<string, unknown>): ParsedRequestEnvelope {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    throw invalid('parse')
  }
  const { enc, key, iv, ct, tag } = record
  if (
    enc !== V1_REQUEST_ENC ||
    typeof key !== 'string' ||
    key.length === 0 ||
    typeof iv !== 'string' ||
    iv.length === 0 ||
    typeof ct !== 'string' ||
    typeof tag !== 'string' ||
    tag.length === 0
  ) {
    throw invalid('parse')
  }

  let wrappedKeyBytes: Bytes
  let ivBytes: Bytes
  let ctBytes: Bytes
  let tagBytes: Bytes
  try {
    wrappedKeyBytes = base64ToBytes(key)
    ivBytes = base64ToBytes(iv)
    ctBytes = base64ToBytes(ct)
    tagBytes = base64ToBytes(tag)
  } catch {
    throw invalid('parse')
  }

  if (
    wrappedKeyBytes.length === 0 ||
    ivBytes.length !== AES_GCM_WIRE.IV_LENGTH ||
    tagBytes.length !== AES_GCM_WIRE.TAG_LENGTH
  ) {
    throw invalid('parse')
  }

  return {
    envelope: { enc: V1_REQUEST_ENC, key, iv, ct, tag },
    wrappedKeyBytes,
    ivBytes,
    ctBytes,
    tagBytes,
  }
}

interface ParsedResponseEnvelope {
  envelope: CipherResponseEnvelope
  cipherBytes: Bytes
  wrappedKeyBytes: Bytes
}

function parseResponseEnvelopeObject(record: Record<string, unknown>): ParsedResponseEnvelope {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    throw invalid('parse')
  }
  const { cipher, key } = record
  if (typeof cipher !== 'string' || typeof key !== 'string' || key.length === 0) {
    throw invalid('parse')
  }

  let cipherBytes: Bytes
  let wrappedKeyBytes: Bytes
  try {
    cipherBytes = base64ToBytes(cipher)
    wrappedKeyBytes = base64ToBytes(key)
  } catch {
    throw invalid('parse')
  }
  if (wrappedKeyBytes.length === 0) throw invalid('parse')

  return { envelope: { cipher, key }, cipherBytes, wrappedKeyBytes }
}

/** Encode a request envelope exactly like the existing admin code (`btoa(JSON.stringify(...))`). */
export function encodeV1RequestEnvelope(envelope: CipherEnvelope): string {
  if (
    typeof envelope !== 'object' ||
    envelope === null ||
    envelope.enc !== V1_REQUEST_ENC ||
    typeof envelope.key !== 'string' ||
    typeof envelope.iv !== 'string' ||
    typeof envelope.ct !== 'string' ||
    typeof envelope.tag !== 'string'
  ) {
    throw invalid('parse')
  }
  const canonical: CipherEnvelope = {
    enc: envelope.enc,
    key: envelope.key,
    iv: envelope.iv,
    ct: envelope.ct,
    tag: envelope.tag,
  }
  return bytesToBase64(utf8ToBytes(JSON.stringify(canonical)))
}

/** Decode + validate a v1 request envelope (server -> client direction also works). */
export function decodeV1RequestEnvelope(encoded: string): CipherEnvelope {
  return parseRequestEnvelopeObject(parseJsonObject(encoded)).envelope
}

/** Encode a response envelope exactly like the server (`base64(JSON.stringify({cipher,key}))`). */
export function encodeV1ResponseEnvelope(envelope: CipherResponseEnvelope): string {
  if (
    typeof envelope !== 'object' ||
    envelope === null ||
    typeof envelope.cipher !== 'string' ||
    typeof envelope.key !== 'string'
  ) {
    throw invalid('parse')
  }
  return bytesToBase64(utf8ToBytes(JSON.stringify({ cipher: envelope.cipher, key: envelope.key })))
}

/** Decode + validate a v1 response envelope. */
export function decodeV1ResponseEnvelope(encoded: string): CipherResponseEnvelope {
  return parseResponseEnvelopeObject(parseJsonObject(encoded)).envelope
}

function splitKeyBlob(blob: Uint8Array): V1KeyMaterial {
  if (!isUint8Array(blob) || blob.length !== V1_KEY_BLOB_BYTES) {
    throw new CryptoError('decrypt-failed', { stage: 'aes' })
  }
  const keyEnd = AES_GCM_WIRE.KEY_LENGTH
  const ivEnd = keyEnd + AES_GCM_WIRE.IV_LENGTH
  return {
    key: blob.slice(0, keyEnd),
    iv: blob.slice(keyEnd, ivEnd),
    tag: blob.slice(ivEnd),
  }
}

/**
 * Single-step handshake wrap: RSA-OAEP-SHA256(client public key, key|iv|tag) -> base64.
 * This is the `key` field of a v1 response envelope (60-byte blob).
 */
export async function wrapV1KeyMaterial(
  material: V1KeyMaterial,
  publicKeyPem: string,
  options: V1CryptoOptions = {},
): Promise<string> {
  if (
    !isUint8Array(material.key) ||
    material.key.length !== AES_GCM_WIRE.KEY_LENGTH ||
    !isUint8Array(material.iv) ||
    material.iv.length !== AES_GCM_WIRE.IV_LENGTH ||
    !isUint8Array(material.tag) ||
    material.tag.length !== AES_GCM_WIRE.TAG_LENGTH
  ) {
    throw invalid('aes')
  }
  const blob = concatBytes(material.key, material.iv, material.tag)
  const wrapped = await rsaOaepEncrypt(publicKeyPem, blob, { crypto: options.crypto })
  return bytesToBase64(wrapped)
}

/**
 * Single-step handshake unwrap: base64 -> RSA-OAEP-SHA256 -> 60-byte key|iv|tag.
 * Length mismatch after RSA open is `decrypt-failed` at the `aes` stage.
 */
export async function unwrapV1KeyMaterial(
  wrappedKeyBase64: string,
  privateKeyPem: V1ResponsePrivateKey,
  options: V1CryptoOptions = {},
): Promise<V1KeyMaterial> {
  if (typeof wrappedKeyBase64 !== 'string' || wrappedKeyBase64.length === 0) {
    throw invalid('rsa')
  }
  let wrappedBytes: Bytes
  try {
    wrappedBytes = base64ToBytes(wrappedKeyBase64)
  } catch {
    throw invalid('rsa')
  }
  if (wrappedBytes.length === 0) throw invalid('rsa')
  const blob = await rsaOaepDecrypt(privateKeyPem, wrappedBytes, { crypto: options.crypto })
  return splitKeyBlob(blob)
}

interface SealOverrides {
  key?: Uint8Array
  iv?: Uint8Array
}

/**
 * Shared seal body. `sealV1Envelope` never supplies overrides (fresh key + IV
 * every call); only `sealV1EnvelopeForKAT` passes deterministic key/IV.
 * The raw one-time AES key is best-effort zeroized in `finally`.
 */
async function sealV1EnvelopeInternal(
  input: SealV1EnvelopeInput,
  overrides: SealOverrides = {},
): Promise<CipherEnvelope> {
  const provider = resolveCryptoProvider(input.crypto)
  if (typeof input.plaintext !== 'string') throw invalid('aes')

  let rawKey: Bytes | undefined
  try {
    if (overrides.key !== undefined) {
      if (!isUint8Array(overrides.key) || overrides.key.length !== AES_GCM_WIRE.KEY_LENGTH) {
        throw invalid('aes')
      }
      rawKey = new Uint8Array(overrides.key)
    } else {
      const aesKey = await generateAes256Key({ extractable: true, crypto: provider })
      rawKey = await exportAesKeyToRaw(aesKey, { crypto: provider })
    }

    const { iv, ct, tag } = await aesGcmEncrypt({
      key: rawKey,
      plaintext: input.plaintext,
      iv: overrides.iv,
      crypto: provider,
    })
    const wrapped = await rsaOaepEncrypt(input.recipientPublicKeyPem, rawKey, {
      crypto: provider,
    })

    return {
      enc: V1_REQUEST_ENC,
      key: bytesToBase64(wrapped),
      iv: bytesToBase64(iv),
      ct: bytesToBase64(ct),
      tag: bytesToBase64(tag),
    }
  } finally {
    rawKey?.fill(0)
  }
}

/**
 * Low-level seal for the v1 request envelope object. Always generates a fresh
 * AES-256 key + 12B IV per call. Deterministic vectors go through the separate
 * `sealV1EnvelopeForKAT` API; passing `key` / `iv` here is rejected.
 */
export async function sealV1Envelope(input: SealV1EnvelopeInput): Promise<CipherEnvelope> {
  if (typeof input !== 'object' || input === null) throw invalid('aes')
  if ('key' in input || 'iv' in input) throw invalid('aes')
  return sealV1EnvelopeInternal(input)
}

/**
 * KAT / deterministic-vector-only seal. Uses a caller-supplied 32-byte AES key
 * and 12-byte IV; NEVER call this with production plaintext or a reused IV.
 * Ordinary flows must use `sealV1Envelope` / `encryptRequestField`.
 */
export async function sealV1EnvelopeForKAT(input: SealV1EnvelopeKatInput): Promise<CipherEnvelope> {
  if (typeof input !== 'object' || input === null) throw invalid('aes')
  if (!isUint8Array(input.key) || input.key.length !== AES_GCM_WIRE.KEY_LENGTH) {
    throw invalid('aes')
  }
  if (!isUint8Array(input.iv) || input.iv.length !== AES_GCM_WIRE.IV_LENGTH) {
    throw invalid('aes')
  }
  return sealV1EnvelopeInternal(input, { key: input.key, iv: input.iv })
}

/** Low-level open for the v1 request envelope object (inverse of `sealV1Envelope`). */
export async function openV1Envelope(
  envelope: CipherEnvelope,
  recipientPrivateKeyPem: string,
  options: V1CryptoOptions = {},
): Promise<string> {
  if (typeof recipientPrivateKeyPem !== 'string' || recipientPrivateKeyPem.trim() === '') {
    throw new CryptoError('key-unavailable', { stage: 'rsa' })
  }
  const parsed = parseRequestEnvelopeObject(envelope as unknown as Record<string, unknown>)
  const rawKey = await rsaOaepDecrypt(recipientPrivateKeyPem, parsed.wrappedKeyBytes, {
    crypto: options.crypto,
  })
  if (rawKey.length !== AES_GCM_WIRE.KEY_LENGTH) {
    throw new CryptoError('decrypt-failed', { stage: 'aes' })
  }
  const plaintext = await aesGcmDecrypt({
    key: rawKey,
    iv: parsed.ivBytes,
    ct: parsed.ctBytes,
    tag: parsed.tagBytes,
    crypto: options.crypto,
  })
  return bytesToUtf8(plaintext)
}

/**
 * v1 request field seal (admin `encryptRequestValue` equivalent).
 * Returns `base64(JSON{enc,key,iv,ct,tag})`; fresh AES key + IV every call.
 */
export async function encryptRequestField(
  plaintext: string,
  serverPublicKeyPem: string,
  options: V1CryptoOptions = {},
): Promise<string> {
  const envelope = await sealV1Envelope({
    plaintext,
    recipientPublicKeyPem: serverPublicKeyPem,
    crypto: options.crypto,
  })
  return encodeV1RequestEnvelope(envelope)
}

/**
 * v1 response field open (admin `decryptResponseValue` equivalent).
 * Accepts base64(JSON{cipher,key}), opens the 60-byte key|iv|tag blob with the
 * client RSA private key, then AES-256-GCM decrypts `cipher`. Any failure is a
 * typed `CryptoError` (never `null`); `stage` is `parse` | `rsa` | `aes`.
 */
export async function decryptResponseField(
  encoded: string,
  clientPrivateKeyPem: V1ResponsePrivateKey,
  options: V1CryptoOptions = {},
): Promise<string> {
  if (
    (typeof clientPrivateKeyPem === 'string' && clientPrivateKeyPem.trim() === '') ||
    clientPrivateKeyPem === null ||
    clientPrivateKeyPem === undefined
  ) {
    throw new CryptoError('key-unavailable', { stage: 'rsa' })
  }

  const parsed = parseResponseEnvelopeObject(parseJsonObject(encoded))
  const blob = await rsaOaepDecrypt(clientPrivateKeyPem, parsed.wrappedKeyBytes, {
    crypto: options.crypto,
  })
  const material = splitKeyBlob(blob)
  const plaintext = await aesGcmDecrypt({
    key: material.key,
    iv: material.iv,
    ct: parsed.cipherBytes,
    tag: material.tag,
    crypto: options.crypto,
  })
  return bytesToUtf8(plaintext)
}

/**
 * AES-256-GCM 分段端口（无 WebCrypto 的宿主注入自己的纯 JS 实现；v1 固定无 AAD、12B IV、
 * 16B tag）。`decrypt` 认证失败返回 `null`（由本模块归一成 `decrypt-failed` / `aes`）。
 */
export interface V1AesGcmPort {
  encrypt: (input: {
    key: Uint8Array
    iv: Uint8Array
    plaintext: Uint8Array
  }) => { ct: Uint8Array; tag: Uint8Array } | Promise<{ ct: Uint8Array; tag: Uint8Array }>
  decrypt: (input: {
    key: Uint8Array
    iv: Uint8Array
    ct: Uint8Array
    tag: Uint8Array
  }) => Uint8Array | null | Promise<Uint8Array | null>
}

/**
 * `RsaProvider` 句柄版 v1 封包 / 解包选项（miniapp / mobile 无 WebCrypto 或私钥为非导出句柄时）：
 * RSA 段全部走 provider（`encryptOaep` / `decryptOaep`，句柄由 provider 解析）；AES 段缺省走
 * WebCrypto `aesGcmEncrypt` / `aesGcmDecrypt`（需宿主提供 `crypto`），无 WebCrypto 时注入
 * `aesGcm`（如端侧纯 JS AES-256-GCM）。`random` 只在封包时用于 fresh AES key / IV。
 */
export interface V1ProviderCryptoOptions {
  rsaProvider: RsaProvider
  /** 纯 JS AES-256-GCM 端口；缺省走 WebCrypto（`crypto` / globalThis.crypto）。 */
  aesGcm?: V1AesGcmPort
  /** 封包用 CSPRNG（如 miniapp wx 随机池）；缺省 `provider.randomBytes`（WebCrypto）。 */
  random?: (length: number) => Uint8Array | Promise<Uint8Array>
  /** 缺省 AES 段使用的 WebCrypto provider。 */
  crypto?: CryptoProviderInput
}

function invalidProviderOptions(): CryptoError {
  return new CryptoError('invalid-input', { stage: 'rsa' })
}

function assertProviderCryptoOptions(value: unknown): V1ProviderCryptoOptions {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidProviderOptions()
  }
  const record = value as Partial<V1ProviderCryptoOptions>
  const provider = record.rsaProvider
  if (
    provider === null ||
    typeof provider !== 'object' ||
    typeof provider.encryptOaep !== 'function' ||
    typeof provider.decryptOaep !== 'function'
  ) {
    throw invalidProviderOptions()
  }
  if (record.random !== undefined && typeof record.random !== 'function') {
    throw invalidProviderOptions()
  }
  const aesGcm = record.aesGcm
  if (aesGcm !== undefined) {
    if (
      aesGcm === null ||
      typeof aesGcm !== 'object' ||
      typeof aesGcm.encrypt !== 'function' ||
      typeof aesGcm.decrypt !== 'function'
    ) {
      throw new CryptoError('invalid-input', { stage: 'aes' })
    }
  }
  return value as V1ProviderCryptoOptions
}

async function freshV1RandomBytes(
  length: number,
  options: V1ProviderCryptoOptions,
): Promise<Bytes> {
  if (options.random === undefined) {
    return randomBytes(length, options.crypto === undefined ? {} : { crypto: options.crypto })
  }
  let bytes: unknown
  try {
    bytes = await options.random(length)
  } catch {
    throw new CryptoError('unsupported')
  }
  if (!isUint8Array(bytes) || bytes.length !== length) {
    throw new CryptoError('unsupported')
  }
  return new Uint8Array(bytes)
}

/**
 * Provider 版 v1 请求字段封包（`encryptRequestField` 的句柄 / 纯 JS 对应入口）。
 * 输出与既有 v1 逐字节同形：`base64(JSON{enc:'AES_256_GCM',key,iv,ct,tag})`，`key` =
 * RSA-OAEP-SHA256(serverPub, 32B fresh AES key)。失败均为 typed `CryptoError`。
 */
export async function encryptRequestFieldWithProvider(
  plaintext: string,
  serverPublicKeyPem: string,
  options: V1ProviderCryptoOptions,
): Promise<string> {
  const opts = assertProviderCryptoOptions(options)
  if (typeof plaintext !== 'string') throw invalid('aes')
  if (typeof serverPublicKeyPem !== 'string' || serverPublicKeyPem.trim() === '') {
    throw invalid('rsa')
  }
  const key = await freshV1RandomBytes(AES_GCM_WIRE.KEY_LENGTH, opts)
  const iv = await freshV1RandomBytes(AES_GCM_WIRE.IV_LENGTH, opts)

  try {
    let ct: Bytes
    let tag: Bytes
    if (opts.aesGcm !== undefined) {
      const sealed = await opts.aesGcm.encrypt({ key, iv, plaintext: utf8ToBytes(plaintext) })
      if (
        sealed === null ||
        typeof sealed !== 'object' ||
        !isUint8Array(sealed.ct) ||
        !isUint8Array(sealed.tag) ||
        sealed.tag.length !== AES_GCM_WIRE.TAG_LENGTH
      ) {
        throw new CryptoError('invalid-input', { stage: 'aes' })
      }
      ct = new Uint8Array(sealed.ct)
      tag = new Uint8Array(sealed.tag)
    } else {
      const sealed = await aesGcmEncrypt({
        key,
        plaintext,
        iv,
        ...(opts.crypto === undefined ? {} : { crypto: opts.crypto }),
      })
      ct = sealed.ct
      tag = sealed.tag
    }

    let wrapped: Bytes
    try {
      wrapped = await opts.rsaProvider.encryptOaep({
        publicKey: serverPublicKeyPem,
        plaintext: key,
      })
    } catch (error) {
      if (error instanceof CryptoError) throw error
      throw new CryptoError('decrypt-failed', { stage: 'rsa' })
    }

    return encodeV1RequestEnvelope({
      enc: V1_REQUEST_ENC,
      key: bytesToBase64(wrapped),
      iv: bytesToBase64(iv),
      ct: bytesToBase64(ct),
      tag: bytesToBase64(tag),
    })
  } finally {
    key.fill(0)
  }
}

/**
 * Provider 版 v1 响应字段解包（`decryptResponseField` 的 RsaProvider 句柄入口）：
 * `base64(JSON{cipher,key})` → provider `decryptOaep(privateKey, key)` 得 60B `key32|iv12|tag16`
 * → AES-256-GCM（缺省 WebCrypto；无 WebCrypto 注入 `aesGcm`）→ UTF-8 明文。
 * 任何失败抛 typed `CryptoError`（`parse` → `rsa` → `aes`），不返回半成品。
 */
export async function decryptResponseFieldWithProvider(
  encoded: string,
  clientPrivateKey: RsaPrivateKeyInput,
  options: V1ProviderCryptoOptions,
): Promise<string> {
  const opts = assertProviderCryptoOptions(options)
  if (
    clientPrivateKey === null ||
    clientPrivateKey === undefined ||
    (typeof clientPrivateKey === 'string' && clientPrivateKey.trim() === '')
  ) {
    throw new CryptoError('key-unavailable', { stage: 'rsa' })
  }

  const parsed = parseResponseEnvelopeObject(parseJsonObject(encoded))
  let blob: Bytes
  try {
    blob = new Uint8Array(
      await opts.rsaProvider.decryptOaep({
        privateKey: clientPrivateKey,
        ciphertext: parsed.wrappedKeyBytes,
      }),
    )
  } catch (error) {
    if (error instanceof CryptoError) throw error
    throw new CryptoError('decrypt-failed', { stage: 'rsa' })
  }
  const material = splitKeyBlob(blob)

  let plaintext: Bytes
  if (opts.aesGcm !== undefined) {
    let opened: Uint8Array | null
    try {
      opened = await opts.aesGcm.decrypt({
        key: material.key,
        iv: material.iv,
        ct: parsed.cipherBytes,
        tag: material.tag,
      })
    } catch (error) {
      if (error instanceof CryptoError) throw error
      throw new CryptoError('decrypt-failed', { stage: 'aes' })
    }
    if (!isUint8Array(opened)) {
      throw new CryptoError('decrypt-failed', { stage: 'aes' })
    }
    plaintext = new Uint8Array(opened)
  } else {
    plaintext = await aesGcmDecrypt({
      key: material.key,
      iv: material.iv,
      ct: parsed.cipherBytes,
      tag: material.tag,
      ...(opts.crypto === undefined ? {} : { crypto: opts.crypto }),
    })
  }
  return bytesToUtf8(plaintext)
}
