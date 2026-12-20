/**
 * `@walnut/device-identity-sdk/key`：设备 RSA 密钥生命周期（记录 / TTL / 生成 / 加载 / 清理 / 换钥候选）。
 * RSA-OAEP-SHA256 2048；`keyCrypto` 端口注入，私钥为不透明句柄（不序列化 / 不打印 / 不导出）。
 * 过期：`ensureKeyPair()` 返回 `expired: true` **但不删旧钥**；root 见过期走旧钥 proof 计划内换钥；
 * 只有显式 `removeLocalKey()` / `resetDeviceIdentity()` 才删旧钥（避免本地 TTL 先于 server 缓存到期）。
 * 损坏记录清掉重建；store 读失败不删。单飞 / 串行；`generateCandidate()` 只生成，server 接受后才提交。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md
 */
import type { DeviceIdentityErrorNormalizer, DeviceIdentityOperation } from './errors'
import type {
  DeviceClockPort,
  DeviceCryptoProviderInput,
  DeviceKeyCryptoPort,
  DeviceKeyStorePort,
  DeviceRandomPort,
  DeviceRsaKeyRecord,
  DeviceRsaPrivateKeyHandle,
  DeviceRsaProviderPort,
  DeviceV1AesGcmPort,
} from './ports'
import {
  base64ToBytes,
  bytesToUtf8,
  decryptResponseField,
  decryptResponseFieldWithProvider,
  exportKeyToPem,
  generateRsaOaepKeyPair,
  rsaOaepDecrypt,
} from '@walnut/crypto-sdk'
import {
  DeviceIdentityError,
  deviceIdentityError,
  isDeviceIdentityError,
  toDeviceIdentityError,
} from './errors'
import {
  defaultDeviceRandomBytes,
  isBytes,
  isPlainRecord,
  looksLikeSpkiPem,
  normalizePublicKeyPem,
  resolveDeviceNow,
} from './util'

/** 本地记录合同版本（磁盘 schema 由 adapter 映射；Web 现有 v2 / native v1 不强制统一）。 */
export const DEVICE_RSA_KEY_RECORD_VERSION = 1
/** 与 server 设备公钥缓存 TTL（30 天）同量级的本地提示；服务端缓存才是权威。 */
export const DEVICE_RSA_KEY_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** SDK 生成候选的本地 kid 前缀（`dk1-<16hex>`；仅本地诊断 / CAS，不进 wire）。 */
export const DEVICE_RSA_KEY_KID_PREFIX = 'dk1-'

const KID_PATTERN = /^[\w.:-]{1,128}$/

/** 脱敏密钥视图（绝不含 `privateKey` 句柄）；`expired` 按当前时钟计算。 */
export interface DeviceRsaKeyInfo {
  readonly kid?: string
  readonly publicKeyPem: string
  readonly createdAt: number
  readonly expiresAt: number
  /** `now >= expiresAt`；本地 TTL 提示，服务端缓存才是权威。 */
  readonly expired: boolean
}

export interface DeviceRsaKeyInspection<K = DeviceRsaPrivateKeyHandle> {
  readonly info: DeviceRsaKeyInfo
  readonly record: DeviceRsaKeyRecord<K>
}

/**
 * 记录形状校验（不校验私钥内容 —— 那由 crypto port / 平台 adapter 负责）。
 * 必需：`v === 1`、SPKI 公钥 PEM、非空私钥句柄、有限 `createdAt` / `expiresAt`（`expiresAt > createdAt`）。
 */
export function isValidDeviceRsaKeyRecord<K = DeviceRsaPrivateKeyHandle>(
  value: unknown,
): value is DeviceRsaKeyRecord<K> {
  if (!isPlainRecord(value)) return false
  if (value.v !== DEVICE_RSA_KEY_RECORD_VERSION) return false
  if (!looksLikeSpkiPem(value.publicKeyPem)) return false
  if (value.privateKey === null || value.privateKey === undefined) return false
  if (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt)) return false
  if (typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt)) return false
  if (value.expiresAt <= value.createdAt) return false
  if (value.kid !== undefined) {
    if (typeof value.kid !== 'string' || !KID_PATTERN.test(value.kid)) return false
  }
  return true
}

/** 本地 TTL 判据：`now >= expiresAt` 即过期。 */
export function isDeviceRsaKeyRecordExpired(
  record: DeviceRsaKeyRecord<unknown>,
  now: number,
): boolean {
  return now >= record.expiresAt
}

function toKeyInfo(record: DeviceRsaKeyRecord<unknown>, now: number): DeviceRsaKeyInfo {
  return {
    ...(record.kid === undefined ? {} : { kid: record.kid }),
    publicKeyPem: record.publicKeyPem,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    expired: isDeviceRsaKeyRecordExpired(record, now),
  }
}

/** 把记录转成脱敏视图（不含 `privateKey`；`expired` 按传入时钟计算）。 */
export function toDeviceRsaKeyInfo(
  record: DeviceRsaKeyRecord<unknown>,
  now: number,
): DeviceRsaKeyInfo {
  return toKeyInfo(record, now)
}

function isStoreLike<K>(value: unknown): value is DeviceKeyStorePort<K> {
  if (!isPlainRecord(value)) return false
  return (
    typeof value.load === 'function' &&
    typeof value.createIfAbsent === 'function' &&
    typeof value.remove === 'function'
  )
}

function isCryptoPortLike<K>(value: unknown): value is DeviceKeyCryptoPort<K> {
  if (!isPlainRecord(value)) return false
  return typeof value.generateKeyPair === 'function' && typeof value.decryptChallenge === 'function'
}

/** 内存 key store（测试 / 单标签内存态；`peek()` 只给测试 / 诊断，不暴露给 root 门面）。 */
export interface MemoryDeviceKeyStore<K = DeviceRsaPrivateKeyHandle> extends DeviceKeyStorePort<K> {
  peek: () => DeviceRsaKeyRecord<K> | null
}

export function createMemoryDeviceKeyStore<K = DeviceRsaPrivateKeyHandle>(
  initial: DeviceRsaKeyRecord<K> | null = null,
): MemoryDeviceKeyStore<K> {
  let current: DeviceRsaKeyRecord<K> | null = initial
  return {
    peek: () => current,
    async load() {
      return current
    },
    async createIfAbsent(candidate) {
      if (current === null) current = candidate
      return current
    },
    async remove(kid) {
      if (current === null) return
      if (kid !== undefined && current.kid !== kid) return
      current = null
    },
  }
}

export interface DeviceKeyManagerOptions<K = DeviceRsaPrivateKeyHandle> {
  keyStore: DeviceKeyStorePort<K>
  keyCrypto: DeviceKeyCryptoPort<K>
  clock?: DeviceClockPort | (() => number)
  /** 本地 kid 的 CSPRNG；缺省 `globalThis.crypto.getRandomValues`。 */
  random?: DeviceRandomPort
  /** 本地 TTL 提示；缺省 30 天（必须为正有限数）。 */
  keyTtlMs?: number
  normalizeError?: DeviceIdentityErrorNormalizer
}

export interface DeviceKeyManager<K = DeviceRsaPrivateKeyHandle> {
  /**
   * 加载当前记录（含已过期，返回 `info.expired`）；缺失 / 损坏则生成新钥并 `createIfAbsent` 落盘。
   * 并发单飞；**不会**因过期删钥（由 root 换钥 / 宿主显式 `removeLocalKey` 处理）。
   */
  ensureKeyPair: () => Promise<DeviceRsaKeyInfo>
  /** 从 store 重新读取并校验当前记录（不删过期记录）；损坏则清掉返回 null。 */
  inspectStoredKey: () => Promise<DeviceRsaKeyInspection<K> | null>
  /** 已加载记录的脱敏视图（不触达 store；`expired` 按当前时钟重算）。 */
  peekKeyInfo: () => DeviceRsaKeyInfo | null
  /** 已加载记录的不透明私钥句柄（字段解密 adapter 用；不导出 / 不打印）。未加载 → null。 */
  getActivePrivateKey: () => K | null
  /** 生成新候选（不落盘）：RSA-OAEP 2048 + 本地 kid + TTL。失败 → crypto/random-unavailable。 */
  generateCandidate: () => Promise<DeviceRsaKeyRecord<K>>
  /**
   * 提交已获服务端接受的新候选：remove(旧) → createIfAbsent(新) → 校验返回的是候选本身。
   * 失败文案 / reason：`key-remove-failed` / `key-commit-failed` / `key-commit-conflict`。
   */
  commitCandidate: (
    candidate: DeviceRsaKeyRecord<K>,
    previous: DeviceRsaKeyRecord<K> | null,
  ) => Promise<DeviceRsaKeyInfo>
  /** 删本地记录（可选 kid CAS）+ 清内存缓存；store 失败抛 `store-unavailable`（缓存仍清空）。 */
  removeLocalKey: (kid?: string) => Promise<void>
  /**
   * 只丢内存里的密钥缓存（onHide / 内存-only 关闭；磁盘记录、deviceId、进行中的 store 不动）。
   * 下次 `ensureKeyPair` / `inspectStoredKey` 重新读盘；不删任何持久数据。
   */
  forgetCachedKey: () => void
}

export function createDeviceKeyManager<K = DeviceRsaPrivateKeyHandle>(
  options: DeviceKeyManagerOptions<K>,
): DeviceKeyManager<K> {
  if (!isPlainRecord(options)) {
    throw deviceIdentityError('invalid-input', 'ensure-key', { reason: 'invalid-options' })
  }
  if (!isStoreLike<K>(options.keyStore)) {
    throw deviceIdentityError('invalid-input', 'ensure-key', { reason: 'invalid-key-store' })
  }
  if (!isCryptoPortLike<K>(options.keyCrypto)) {
    throw deviceIdentityError('invalid-input', 'ensure-key', { reason: 'invalid-key-crypto' })
  }
  const keyStore = options.keyStore
  const keyCrypto = options.keyCrypto
  const normalize = options.normalizeError
  const now = resolveDeviceNow(options.clock)
  const ttlMs = options.keyTtlMs ?? DEVICE_RSA_KEY_TTL_MS
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw deviceIdentityError('invalid-input', 'ensure-key', { reason: 'invalid-key-ttl' })
  }
  const randomBytes = (length: number): Uint8Array | Promise<Uint8Array> =>
    options.random === undefined
      ? defaultDeviceRandomBytes(length)
      : options.random.randomBytes(length)

  let cached: DeviceRsaKeyInspection<K> | null = null
  let ensureInFlight: Promise<DeviceRsaKeyInfo> | null = null
  let queue: Promise<unknown> = Promise.resolve()
  let cacheEpoch = 0

  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function currentTime(operation: DeviceIdentityOperation): number {
    const value = now()
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw deviceIdentityError('invalid-input', operation, { reason: 'invalid-clock' })
    }
    return value
  }

  function storeFailure(
    error: unknown,
    operation: DeviceIdentityOperation,
    reason: string,
  ): DeviceIdentityError {
    if (isDeviceIdentityError(error)) return error
    const normalized = toDeviceIdentityError(error, operation, 'store-unavailable', normalize)
    if (normalized.code === 'store-unavailable' && normalized.reason === undefined) {
      return new DeviceIdentityError('store-unavailable', undefined, {
        operation,
        reason,
        cause: error,
      })
    }
    return normalized
  }

  async function loadFromStore(): Promise<DeviceRsaKeyInspection<K> | null> {
    const epoch = cacheEpoch
    let raw: unknown
    try {
      raw = await keyStore.load()
    } catch (error) {
      throw storeFailure(error, 'load-key', 'key-load-failed')
    }
    if (raw === null || raw === undefined) {
      if (epoch === cacheEpoch) cached = null
      return null
    }
    if (!isValidDeviceRsaKeyRecord<K>(raw)) {
      // 损坏记录无法使用：清掉后由 ensureKeyPair 重建（不把瞬时 store 失败当损坏）。
      try {
        await keyStore.remove()
      } catch (error) {
        throw storeFailure(error, 'load-key', 'corrupt-key-remove-failed')
      }
      if (epoch === cacheEpoch) cached = null
      return null
    }
    const inspection: DeviceRsaKeyInspection<K> = {
      info: toKeyInfo(raw, currentTime('load-key')),
      record: raw,
    }
    if (epoch === cacheEpoch) cached = inspection
    return inspection
  }

  function generateCandidate(): Promise<DeviceRsaKeyRecord<K>> {
    return (async () => {
      let kid: string
      try {
        const bytes = await randomBytes(8)
        if (!isBytes(bytes) || bytes.length !== 8) {
          throw new Error('random port returned invalid bytes')
        }
        let hex = ''
        for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
        kid = `${DEVICE_RSA_KEY_KID_PREFIX}${hex}`
      } catch (error) {
        if (isDeviceIdentityError(error)) throw error
        throw new DeviceIdentityError('random-unavailable', undefined, {
          operation: 'generate-key',
          reason: 'random-bytes-unavailable',
          cause: error,
        })
      }

      let generated: { publicKeyPem: string; privateKey: K }
      try {
        generated = await keyCrypto.generateKeyPair()
      } catch (error) {
        if (isDeviceIdentityError(error)) throw error
        throw new DeviceIdentityError('crypto-unavailable', undefined, {
          operation: 'generate-key',
          reason: 'keygen-failed',
          cause: error,
        })
      }
      if (
        !isPlainRecord(generated) ||
        !looksLikeSpkiPem(generated.publicKeyPem) ||
        generated.privateKey === null ||
        generated.privateKey === undefined
      ) {
        throw deviceIdentityError('crypto-unavailable', 'generate-key', {
          reason: 'invalid-keypair',
        })
      }
      const createdAt = currentTime('generate-key')
      return {
        v: DEVICE_RSA_KEY_RECORD_VERSION,
        kid,
        publicKeyPem: normalizePublicKeyPem(generated.publicKeyPem),
        privateKey: generated.privateKey,
        createdAt,
        expiresAt: createdAt + ttlMs,
      }
    })()
  }

  function ensureKeyPair(): Promise<DeviceRsaKeyInfo> {
    if (ensureInFlight !== null) return ensureInFlight
    const flight = exclusive(async () => {
      const epoch = cacheEpoch
      const found = await loadFromStore()
      if (found !== null) return toKeyInfo(found.record, currentTime('ensure-key'))
      const candidate = await generateCandidate()
      let stored: unknown
      try {
        stored = await keyStore.createIfAbsent(candidate)
      } catch (error) {
        throw storeFailure(error, 'ensure-key', 'key-persist-failed')
      }
      if (!isValidDeviceRsaKeyRecord<K>(stored)) {
        throw deviceIdentityError('store-unavailable', 'ensure-key', {
          reason: 'store-returned-invalid-key',
        })
      }
      const inspection: DeviceRsaKeyInspection<K> = {
        info: toKeyInfo(stored, currentTime('ensure-key')),
        record: stored,
      }
      if (epoch === cacheEpoch) cached = inspection
      return inspection.info
    })
    ensureInFlight = flight
    flight.then(
      () => {
        if (ensureInFlight === flight) ensureInFlight = null
      },
      () => {
        if (ensureInFlight === flight) ensureInFlight = null
      },
    )
    return flight
  }

  function inspectStoredKey(): Promise<DeviceRsaKeyInspection<K> | null> {
    return exclusive(loadFromStore)
  }

  function commitCandidate(
    candidate: DeviceRsaKeyRecord<K>,
    previous: DeviceRsaKeyRecord<K> | null,
  ): Promise<DeviceRsaKeyInfo> {
    return exclusive(async () => {
      const epoch = cacheEpoch
      if (!isValidDeviceRsaKeyRecord<K>(candidate)) {
        throw deviceIdentityError('invalid-input', 'commit-key', { reason: 'invalid-candidate' })
      }
      if (previous !== null) {
        try {
          await keyStore.remove(previous.kid)
        } catch (error) {
          throw storeFailure(error, 'commit-key', 'key-remove-failed')
        }
      }
      let stored: unknown
      try {
        stored = await keyStore.createIfAbsent(candidate)
      } catch (error) {
        throw storeFailure(error, 'commit-key', 'key-commit-failed')
      }
      if (!isValidDeviceRsaKeyRecord<K>(stored)) {
        throw deviceIdentityError('store-unavailable', 'commit-key', {
          reason: 'store-returned-invalid-key',
        })
      }
      if (
        normalizePublicKeyPem(stored.publicKeyPem) !== normalizePublicKeyPem(candidate.publicKeyPem)
      ) {
        throw deviceIdentityError('store-unavailable', 'commit-key', {
          reason: 'key-commit-conflict',
        })
      }
      const inspection: DeviceRsaKeyInspection<K> = {
        info: toKeyInfo(stored, currentTime('commit-key')),
        record: stored,
      }
      if (epoch === cacheEpoch) cached = inspection
      return inspection.info
    })
  }

  function removeLocalKey(kid?: string): Promise<void> {
    return exclusive(async () => {
      const targetKid = kid ?? cached?.record.kid
      try {
        await keyStore.remove(targetKid)
      } catch (error) {
        throw storeFailure(error, 'remove-key', 'key-remove-failed')
      } finally {
        cached = null
      }
    })
  }

  function peekKeyInfo(): DeviceRsaKeyInfo | null {
    if (cached === null) return null
    return toKeyInfo(cached.record, currentTime('load-key'))
  }

  function getActivePrivateKey(): K | null {
    return cached === null ? null : cached.record.privateKey
  }

  function forgetCachedKey(): void {
    cacheEpoch += 1
    cached = null
  }

  return {
    ensureKeyPair,
    inspectStoredKey,
    peekKeyInfo,
    getActivePrivateKey,
    generateCandidate,
    commitCandidate,
    removeLocalKey,
    forgetCachedKey,
  }
}

/** 可选：`createDeviceKeyCryptoPort` 的 v1 响应字段解包注入。 */
export interface CreateDeviceKeyCryptoPortOptions {
  /**
   * 覆盖 v1 响应字段解包（`/aes-key` 的 `aesKey`）。缺省由本 helper 用
   * `crypto-sdk` 的 `decryptResponseFieldWithProvider` 自动桥接：WebCrypto 与 pure-JS 的
   * `RsaPrivateKeyHandle` / `CryptoKey` 句柄都走同一个 `RsaProvider` 入口。仅测试 / 特殊宿主需注入。
   */
  decryptResponseField?: (encoded: string, privateKey: DeviceRsaPrivateKeyHandle) => Promise<string>
  /**
   * 纯 JS AES-256-GCM 端口（无 WebCrypto 的宿主：miniapp / mobile pure-js 模式）。缺省走
   * WebCrypto `aesGcmDecrypt`（`crypto` 或 globalThis.crypto）。
   */
  aesGcm?: DeviceV1AesGcmPort
  /** WebCrypto 桥接解包时使用的 crypto provider（缺省 `globalThis.crypto`）。 */
  crypto?: DeviceCryptoProviderInput
}

/**
 * 把 `@walnut/crypto-sdk` 的 `RsaProvider` 包成 `DeviceKeyCryptoPort<RsaPrivateKeyHandle>`：
 * 生成 `extractablePrivate:false`（WebCrypto non-extractable / pure-JS best-effort）→ 导出 SPKI PEM；
 * challenge 解密走 `provider.decryptOaep`；响应字段解包走注入函数（或 WebCrypto `CryptoKey` 桥接）。
 */
export function createDeviceKeyCryptoPort(
  provider: DeviceRsaProviderPort,
  options: CreateDeviceKeyCryptoPortOptions = {},
): DeviceKeyCryptoPort<DeviceRsaPrivateKeyHandle> {
  if (
    provider === null ||
    typeof provider !== 'object' ||
    typeof provider.generateKeyPair !== 'function' ||
    typeof provider.decryptOaep !== 'function' ||
    typeof provider.exportPublicKeyPem !== 'function'
  ) {
    throw deviceIdentityError('invalid-input', 'ensure-key', { reason: 'invalid-rsa-provider' })
  }
  const injected = options.decryptResponseField
  const providerBridge = async (
    encoded: string,
    privateKey: DeviceRsaPrivateKeyHandle,
  ): Promise<string> =>
    decryptResponseFieldWithProvider(encoded, privateKey, {
      rsaProvider: provider as unknown as Parameters<
        typeof decryptResponseFieldWithProvider
      >[2]['rsaProvider'],
      ...(options.aesGcm === undefined ? {} : { aesGcm: options.aesGcm }),
      ...(options.crypto === undefined ? {} : { crypto: options.crypto }),
    })
  const unwrap = injected ?? providerBridge

  return {
    async generateKeyPair() {
      const pair = await provider.generateKeyPair({ extractablePrivate: false })
      const publicKeyPem = await provider.exportPublicKeyPem(pair.publicKey)
      return { publicKeyPem, privateKey: pair.privateKey }
    },
    async decryptChallenge(privateKey, challengeBase64) {
      const plaintext = await provider.decryptOaep({
        privateKey,
        ciphertext: base64ToBytes(challengeBase64),
      })
      return bytesToUtf8(plaintext)
    },
    ...(unwrap === undefined ? {} : { decryptResponseField: unwrap }),
  }
}

/**
 * 直接 WebCrypto 版 `DeviceKeyCryptoPort<CryptoKey>`：生成保持 `extractable:false` 的 `CryptoKey`
 * （fail-closed：若运行时仍返回可导出私钥则报错），SPKI PEM 导出、OAEP 解密、v1 响应字段解包全部
 * 走 `@walnut/crypto-sdk`。适合 Web 现有 `CryptoKey` 记录槽位（admin / desktop）。
 */
export function createWebCryptoDeviceKeyCryptoPort(
  crypto?: DeviceCryptoProviderInput,
): DeviceKeyCryptoPort<CryptoKey> {
  const withCrypto = crypto === undefined ? {} : { crypto }
  return {
    async generateKeyPair() {
      const pair = await generateRsaOaepKeyPair({ extractable: false, ...withCrypto })
      if (pair.privateKey.extractable !== false) {
        throw new Error('WebCrypto returned an extractable device RSA private key')
      }
      const publicKeyPem = await exportKeyToPem(pair.publicKey, 'public', withCrypto)
      return { publicKeyPem, privateKey: pair.privateKey }
    },
    async decryptChallenge(privateKey, challengeBase64) {
      const plaintext = await rsaOaepDecrypt(privateKey, base64ToBytes(challengeBase64), withCrypto)
      return bytesToUtf8(plaintext)
    },
    async decryptResponseField(encoded, privateKey) {
      return decryptResponseField(encoded, privateKey, withCrypto)
    },
  }
}
