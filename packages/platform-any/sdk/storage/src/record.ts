import type { AesGcmKeyInput, Bytes, CryptoProviderInput } from '@walnut/crypto-sdk'
import type { StorageErrorOperation } from './errors'
import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  isCryptoError,
  utf8ToBytes,
} from '@walnut/crypto-sdk'
import { StorageError } from './errors'

/**
 * Storage record v2: `walnut-storage:v2:` + JSON `{ v, alg, kid, ns, iv, ct, tag, exp? }`.
 * The prefix tells v2 apart from legacy `base64(iv|ct|tag)`; unknown fields are rejected.
 * AAD = ['walnut-storage-record-v2', ns, recordKey, kid, v, alg, exp ?? null], binding
 * namespace + record key + kid + version + alg + expiry. `ns` is stored so clear()/keys()
 * can scope to one namespace. Details: README.md §2.
 */

export const STORAGE_RECORD_VERSION = 2
export const STORAGE_RECORD_ALG = 'AES-256-GCM'
export const STORAGE_RECORD_PREFIX = 'walnut-storage:v2:'
export const STORAGE_RECORD_AAD_DOMAIN = 'walnut-storage-record-v2'

export const STORAGE_KEY_BYTES = 32
export const STORAGE_IV_BYTES = 12
export const STORAGE_TAG_BYTES = 16

/** Serialized record limit (characters); sized for sync string KV stores with a few-MB quota. */
export const MAX_RECORD_CHARS = 1_500_000
/** Plaintext limit (UTF-8 bytes) per value. */
export const MAX_PLAINTEXT_BYTES = 512 * 1024

const KID_PATTERN = /^[A-Z0-9][\w.:-]{0,63}$/i
const NAMESPACE_PATTERN = /^[A-Z0-9][\w.:-]{0,127}$/i
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/
const ALLOWED_FIELDS = new Set(['v', 'alg', 'kid', 'ns', 'iv', 'ct', 'tag', 'exp'])
const REQUIRED_FIELDS = ['v', 'alg', 'kid', 'ns', 'iv', 'ct', 'tag'] as const

export interface StorageRecordV2 {
  v: 2
  alg: typeof STORAGE_RECORD_ALG
  kid: string
  ns: string
  /** base64 (12-byte IV) */
  iv: string
  /** base64 ciphertext (may be empty for the empty plaintext) */
  ct: string
  /** base64 (16-byte GCM tag) */
  tag: string
  /** Absolute expiry (epoch ms) or null. Bound into the AAD. */
  exp: number | null
}

export interface BuildRecordAadInput {
  namespace: string
  recordKey: string
  kid: string
  version?: number
  alg?: string
  exp?: number | null
}

export interface SealRecordInput {
  /** AES-256-GCM key: Web `CryptoKey` or raw 32-byte key (adapter-injected `crypto`). */
  key: AesGcmKeyInput
  kid: string
  namespace: string
  recordKey: string
  plaintext: string
  exp?: number | null
  crypto?: CryptoProviderInput
  maxPlaintextBytes?: number
}

export interface OpenRecordInput {
  encoded: string
  namespace: string
  recordKey: string
  /** AES-256-GCM key: Web `CryptoKey` or raw 32-byte key (adapter-injected `crypto`). */
  key: AesGcmKeyInput
  crypto?: CryptoProviderInput
}

/**
 * Synchronous AES-256-GCM primitive for platforms without WebCrypto (the
 * WeChat miniapp has only a pure-JS AES-GCM). The record layer owns
 * serialization / AAD / sizes / expiry; the platform injects the cipher.
 * `open` returns null on authentication failure (never a partial plaintext).
 */
export interface SyncRecordCipher {
  seal: (input: { key: Uint8Array; plaintext: string; iv: Uint8Array; aad: Uint8Array }) => {
    ct: Uint8Array
    tag: Uint8Array
  }
  open: (input: {
    key: Uint8Array
    iv: Uint8Array
    ct: Uint8Array
    tag: Uint8Array
    aad: Uint8Array
  }) => string | null
}

export interface SealRecordSyncInput {
  cipher: SyncRecordCipher
  /** Raw 32-byte key from a sync keyring (miniapp: wx file keyring). */
  key: Uint8Array
  kid: string
  namespace: string
  recordKey: string
  plaintext: string
  /** Caller-provided fresh 12-byte IV (sync path cannot await WebCrypto RNG). */
  iv: Uint8Array
  exp?: number | null
  maxPlaintextBytes?: number
}

export interface OpenRecordSyncInput {
  cipher: SyncRecordCipher
  encoded: string
  namespace: string
  recordKey: string
  key: Uint8Array
}

export function assertNamespace(
  namespace: string,
  operation: StorageErrorOperation = 'record-seal',
): string {
  if (typeof namespace !== 'string' || !NAMESPACE_PATTERN.test(namespace)) {
    throw new StorageError('invalid-input', { operation, reason: 'invalid-namespace' })
  }
  return namespace
}

export function assertRecordKey(
  recordKey: string,
  operation: StorageErrorOperation = 'record-seal',
): string {
  if (
    typeof recordKey !== 'string' ||
    recordKey.length === 0 ||
    recordKey.length > 256 ||
    CONTROL_CHARS.test(recordKey)
  ) {
    throw new StorageError('invalid-input', { operation, reason: 'invalid-record-key' })
  }
  return recordKey
}

export function assertKid(kid: string): string {
  if (typeof kid !== 'string' || !KID_PATTERN.test(kid)) {
    throw new StorageError('invalid-input', { operation: 'record-seal', reason: 'invalid-kid' })
  }
  return kid
}

/** Validate an absolute expiry. `undefined` / `null` mean "no expiry". */
export function normalizeExpiration(exp: unknown): number | null {
  if (exp === undefined || exp === null) return null
  if (typeof exp !== 'number' || !Number.isSafeInteger(exp) || exp <= 0) {
    throw new StorageError('invalid-input', { operation: 'record-seal', reason: 'invalid-exp' })
  }
  return exp
}

/** Canonical AAD bytes for a v2 record (domain separated JSON array). */
export function buildRecordAad(input: BuildRecordAadInput): Bytes {
  const namespace = assertNamespace(input.namespace)
  const recordKey = assertRecordKey(input.recordKey)
  const kid = assertKid(input.kid)
  const version = input.version ?? STORAGE_RECORD_VERSION
  const alg = input.alg ?? STORAGE_RECORD_ALG
  return utf8ToBytes(
    JSON.stringify([
      STORAGE_RECORD_AAD_DOMAIN,
      namespace,
      recordKey,
      kid,
      version,
      alg,
      input.exp ?? null,
    ]),
  )
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value) as unknown
  return prototype === Object.prototype || prototype === null
}

function decodeBase64Field(
  value: unknown,
  field: 'iv' | 'ct' | 'tag',
  expectedLength: number | null,
): Bytes {
  if (typeof value !== 'string') {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: `invalid-${field}` })
  }
  let bytes: Bytes
  try {
    bytes = base64ToBytes(value)
  } catch {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: `invalid-${field}` })
  }
  if (
    expectedLength !== null ? bytes.length !== expectedLength : bytes.length > MAX_PLAINTEXT_BYTES
  ) {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: `invalid-${field}` })
  }
  return bytes
}

/**
 * Strictly decode and validate a serialized v2 record. Never returns a record
 * for a non-v2 / unknown-version / unknown-algorithm / malformed value.
 */
export function parseRecord(encoded: string): StorageRecordV2 {
  if (typeof encoded !== 'string') {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: 'not-a-string' })
  }
  if (encoded.length > MAX_RECORD_CHARS) {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: 'too-large' })
  }
  if (!encoded.startsWith(STORAGE_RECORD_PREFIX)) {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: 'missing-prefix' })
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(encoded.slice(STORAGE_RECORD_PREFIX.length))
  } catch {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: 'malformed-json' })
  }
  if (!isPlainObject(parsed)) {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: 'not-an-object' })
  }

  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_FIELDS.has(key)) {
      throw new StorageError('corrupt', { operation: 'record-parse', reason: 'unknown-field' })
    }
  }
  for (const field of REQUIRED_FIELDS) {
    if (!(field in parsed)) {
      throw new StorageError('corrupt', { operation: 'record-parse', reason: 'missing-field' })
    }
  }

  if (typeof parsed.v !== 'number' || !Number.isInteger(parsed.v)) {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: 'invalid-version' })
  }
  if (parsed.v !== STORAGE_RECORD_VERSION) {
    throw new StorageError('version', { operation: 'record-parse', reason: 'unsupported-version' })
  }
  if (typeof parsed.alg !== 'string') {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: 'invalid-alg' })
  }
  if (parsed.alg !== STORAGE_RECORD_ALG) {
    throw new StorageError('unsupported', { operation: 'record-parse', reason: 'unsupported-alg' })
  }
  if (typeof parsed.kid !== 'string' || !KID_PATTERN.test(parsed.kid)) {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: 'invalid-kid' })
  }
  if (typeof parsed.ns !== 'string' || !NAMESPACE_PATTERN.test(parsed.ns)) {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: 'invalid-ns' })
  }

  const iv = decodeBase64Field(parsed.iv, 'iv', STORAGE_IV_BYTES)
  const ct = decodeBase64Field(parsed.ct, 'ct', null)
  const tag = decodeBase64Field(parsed.tag, 'tag', STORAGE_TAG_BYTES)

  let exp: number | null = null
  if ('exp' in parsed && parsed.exp !== null && parsed.exp !== undefined) {
    if (typeof parsed.exp !== 'number' || !Number.isSafeInteger(parsed.exp) || parsed.exp <= 0) {
      throw new StorageError('corrupt', { operation: 'record-parse', reason: 'invalid-exp' })
    }
    exp = parsed.exp
  }

  // Round-trip through the strict base64 encoder so non-canonical encodings
  // (different padding / alternate text) are rejected instead of accepted.
  if (
    bytesToBase64(iv) !== parsed.iv ||
    bytesToBase64(ct) !== parsed.ct ||
    bytesToBase64(tag) !== parsed.tag
  ) {
    throw new StorageError('corrupt', { operation: 'record-parse', reason: 'non-canonical-base64' })
  }

  return {
    v: STORAGE_RECORD_VERSION,
    alg: STORAGE_RECORD_ALG,
    kid: parsed.kid,
    ns: parsed.ns,
    iv: parsed.iv,
    ct: parsed.ct,
    tag: parsed.tag,
    exp,
  }
}

/** Serialize a v2 record (canonical field order; `exp` omitted when null). */
export function encodeRecord(record: StorageRecordV2): string {
  const body: Record<string, unknown> = {
    v: record.v,
    alg: record.alg,
    kid: record.kid,
    ns: record.ns,
    iv: record.iv,
    ct: record.ct,
    tag: record.tag,
  }
  if (record.exp !== null) body.exp = record.exp
  const encoded = STORAGE_RECORD_PREFIX + JSON.stringify(body)
  if (encoded.length > MAX_RECORD_CHARS) {
    throw new StorageError('payload-too-large', {
      operation: 'record-seal',
      reason: 'record-too-large',
    })
  }
  return encoded
}

export function isEncodedRecord(value: string): boolean {
  return typeof value === 'string' && value.startsWith(STORAGE_RECORD_PREFIX)
}

function readMaxPlaintextBytes(value: number | undefined): number {
  // parseRecord 的 ct 硬上限固定为 MAX_PLAINTEXT_BYTES（512KiB）。若允许 seal 调高上限，
  // 会产出自己永远读不回的记录；只能调低（maxPlaintextBytes 是收紧而非放宽）。
  const maxPlaintextBytes = value ?? MAX_PLAINTEXT_BYTES
  if (
    !Number.isSafeInteger(maxPlaintextBytes) ||
    maxPlaintextBytes < 0 ||
    maxPlaintextBytes > MAX_PLAINTEXT_BYTES
  ) {
    throw new StorageError('invalid-input', {
      operation: 'record-seal',
      reason: 'invalid-max-plaintext-bytes',
    })
  }
  return maxPlaintextBytes
}

function assertPlaintextWithinLimit(
  plaintext: string,
  maxPlaintextBytes: number,
  recordKey: string,
): void {
  if (utf8ToBytes(plaintext).length > maxPlaintextBytes) {
    throw new StorageError('payload-too-large', {
      operation: 'record-seal',
      reason: 'plaintext-too-large',
      recordKey,
    })
  }
}

function toStorageError(error: unknown, operation: 'record-seal' | 'record-open'): StorageError {
  if (error instanceof StorageError) return error
  if (isCryptoError(error)) {
    switch (error.code) {
      case 'decrypt-failed':
        return new StorageError('corrupt', { operation, reason: 'authentication-failed' })
      case 'key-unavailable':
        return new StorageError('missing-key', { operation })
      case 'unsupported':
        return new StorageError('unsupported', { operation })
      case 'payload-too-large':
        return new StorageError('payload-too-large', { operation })
      default:
        return new StorageError('invalid-input', { operation })
    }
  }
  return new StorageError('unsupported', { operation })
}

/**
 * Encrypt a string into a serialized v2 record. A fresh 12-byte IV is always
 * generated by crypto-sdk (no caller-supplied nonce in this API).
 */
export async function sealRecord(input: SealRecordInput): Promise<string> {
  const namespace = assertNamespace(input.namespace)
  const recordKey = assertRecordKey(input.recordKey)
  const kid = assertKid(input.kid)
  const exp = normalizeExpiration(input.exp)

  if (typeof input.plaintext !== 'string') {
    throw new StorageError('invalid-input', {
      operation: 'record-seal',
      reason: 'invalid-plaintext',
    })
  }
  const maxPlaintextBytes = readMaxPlaintextBytes(input.maxPlaintextBytes)
  const plaintext = utf8ToBytes(input.plaintext)
  assertPlaintextWithinLimit(input.plaintext, maxPlaintextBytes, recordKey)

  const aad = buildRecordAad({ namespace, recordKey, kid, exp })
  try {
    const parts = await aesGcmEncrypt({
      key: input.key,
      plaintext,
      aad,
      crypto: input.crypto,
    })
    return encodeRecord({
      v: STORAGE_RECORD_VERSION,
      alg: STORAGE_RECORD_ALG,
      kid,
      ns: namespace,
      iv: bytesToBase64(parts.iv),
      ct: bytesToBase64(parts.ct),
      tag: bytesToBase64(parts.tag),
      exp,
    })
  } catch (error) {
    throw toStorageError(error, 'record-seal')
  }
}

/**
 * Authenticate + decrypt a serialized v2 record. The caller's namespace and
 * record key are checked against the record's own `ns` and bound into the AAD;
 * a record copied from another namespace / key or with edited metadata is
 * rejected. Never returns null, never falls back to plaintext.
 */
export async function openRecord(input: OpenRecordInput): Promise<string> {
  const record = parseRecord(input.encoded)
  const namespace = assertNamespace(input.namespace)
  const recordKey = assertRecordKey(input.recordKey)

  if (record.ns !== namespace) {
    throw new StorageError('corrupt', {
      operation: 'record-open',
      reason: 'namespace-mismatch',
      recordKey,
      kid: record.kid,
    })
  }

  const aad = buildRecordAad({
    namespace,
    recordKey,
    kid: record.kid,
    version: record.v,
    alg: record.alg,
    exp: record.exp,
  })

  try {
    const plaintext = await aesGcmDecrypt({
      key: input.key,
      iv: base64ToBytes(record.iv),
      ct: base64ToBytes(record.ct),
      tag: base64ToBytes(record.tag),
      aad,
      crypto: input.crypto,
    })
    return bytesToUtf8(plaintext)
  } catch (error) {
    throw toStorageError(error, 'record-open')
  }
}

function assertRawKeyAndIv(key: unknown, iv?: unknown): void {
  if (!(key instanceof Uint8Array) || key.length !== STORAGE_KEY_BYTES) {
    throw new StorageError('invalid-input', {
      operation: 'record-seal',
      reason: 'invalid-raw-key',
    })
  }
  if (iv !== undefined && (!(iv instanceof Uint8Array) || iv.length !== STORAGE_IV_BYTES)) {
    throw new StorageError('invalid-input', {
      operation: 'record-seal',
      reason: 'invalid-iv',
    })
  }
}

/**
 * Synchronous twin of `sealRecord` for platforms without WebCrypto (miniapp).
 * The caller supplies the AES-GCM primitive + fresh 12-byte IV; validation,
 * AAD construction, base64 encoding and record envelope stay in this module so
 * there is a single v2 format/AAD implementation across Web and miniapp.
 */
export function sealRecordSync(input: SealRecordSyncInput): string {
  const namespace = assertNamespace(input.namespace)
  const recordKey = assertRecordKey(input.recordKey)
  const kid = assertKid(input.kid)
  const exp = normalizeExpiration(input.exp)
  if (typeof input.plaintext !== 'string') {
    throw new StorageError('invalid-input', {
      operation: 'record-seal',
      reason: 'invalid-plaintext',
    })
  }
  const maxPlaintextBytes = readMaxPlaintextBytes(input.maxPlaintextBytes)
  assertPlaintextWithinLimit(input.plaintext, maxPlaintextBytes, recordKey)
  assertRawKeyAndIv(input.key, input.iv)

  const aad = buildRecordAad({ namespace, recordKey, kid, exp })
  let parts: { ct: Uint8Array; tag: Uint8Array }
  try {
    parts = input.cipher.seal({
      key: input.key,
      plaintext: input.plaintext,
      iv: input.iv,
      aad,
    })
  } catch (error) {
    throw toStorageError(error, 'record-seal')
  }
  if (
    !(parts.ct instanceof Uint8Array) ||
    parts.ct.length > MAX_PLAINTEXT_BYTES ||
    !(parts.tag instanceof Uint8Array) ||
    parts.tag.length !== STORAGE_TAG_BYTES
  ) {
    throw new StorageError('unsupported', { operation: 'record-seal' })
  }
  return encodeRecord({
    v: STORAGE_RECORD_VERSION,
    alg: STORAGE_RECORD_ALG,
    kid,
    ns: namespace,
    iv: bytesToBase64(input.iv),
    ct: bytesToBase64(parts.ct),
    tag: bytesToBase64(parts.tag),
    exp,
  })
}

/**
 * Synchronous twin of `openRecord`: same strict parse / namespace / AAD rules,
 * with the AES-GCM open injected as `cipher.open`. Authentication failure
 * (null or throw) is normalized to `corrupt/authentication-failed`.
 */
export function openRecordSync(input: OpenRecordSyncInput): string {
  const record = parseRecord(input.encoded)
  const namespace = assertNamespace(input.namespace)
  const recordKey = assertRecordKey(input.recordKey)
  if (record.ns !== namespace) {
    throw new StorageError('corrupt', {
      operation: 'record-open',
      reason: 'namespace-mismatch',
      recordKey,
      kid: record.kid,
    })
  }
  assertRawKeyAndIv(input.key)

  const aad = buildRecordAad({
    namespace,
    recordKey,
    kid: record.kid,
    version: record.v,
    alg: record.alg,
    exp: record.exp,
  })

  let plaintext: string | null
  try {
    plaintext = input.cipher.open({
      key: input.key,
      iv: base64ToBytes(record.iv),
      ct: base64ToBytes(record.ct),
      tag: base64ToBytes(record.tag),
      aad,
    })
  } catch (error) {
    if (error instanceof StorageError) throw error
    throw new StorageError('corrupt', {
      operation: 'record-open',
      reason: 'authentication-failed',
      recordKey,
      kid: record.kid,
    })
  }
  if (plaintext === null) {
    throw new StorageError('corrupt', {
      operation: 'record-open',
      reason: 'authentication-failed',
      recordKey,
      kid: record.kid,
    })
  }
  return plaintext
}
