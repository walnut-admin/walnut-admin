import type { RsaPrivateKeyHandle, RsaProvider, RsaProviderKeyPairPem } from '@walnut/crypto-sdk'
import type {
  DeviceHandshakeTransport,
  DeviceIdentity,
  DeviceIdPort,
  DeviceKeyCryptoPort,
  DeviceKeyStorePort,
} from '@walnut/device-identity-sdk'
import type { SyncRandomSource, WxRandomHost } from './random-pool'
import { SecurityRoutes } from '@walnut/contract'
import { createRsaProvider } from '@walnut/crypto-sdk'
import {
  createPureJsRsaProvider,
  PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES,
} from '@walnut/crypto-sdk/rsa-purejs'
import {
  createDeviceIdentity,
  createDeviceKeyCryptoPort,
  createMemoryDeviceKeyStore,
  DeviceIdentityError,
} from '@walnut/device-identity-sdk'
import { miniAppAesGcmPort } from './device-v1'
import { createSyncRandomSource } from './random-pool'
import { wxStorage } from './storage'
import { DEVICE_RSA_STORAGE_KEY, prepareStorageVault, wxEncryptedStorage } from './storage-crypto'
import { createWxRandomHost } from './wx-random-pool'
// 必须排在 crypto-sdk 子路径之前：node-rsa browser 入口在**模块求值期**就读
// TextEncoder/TextDecoder/atob/btoa（微信 AppService 原生没有这些全局）。
import '@/utils/wx-web-polyfills'

export { DEVICE_RSA_STORAGE_KEY } from './storage-crypto'

/**
 * 小程序设备身份 **平台 adapter**（**不是**第二套状态机）：Device ID 在 `api/device.ts`（SDK
 * `createDeviceIdManager`）；设备 RSA 生命周期 / PoP / `aesKey` 解包在 `@walnut/device-identity-sdk`
 * （`getMiniAppDeviceIdentity`）。本文件只提供 wx 端口：
 * - 存储：`wxEncryptedStorage` v2 密文槽（含 PKCS#8 PEM；best-effort）↔ SDK `DeviceKeyStorePort`；
 * - 密码学：纯 JS `RsaProvider`（node-rsa）+ 纯 JS AES 端口 → `DeviceKeyCryptoPort`；
 * - RNG：512 KiB 专用 wx 随机池（keygen 前 `ensureCapacity(524288)`，耗尽 fail-closed）；测试
 *   替身 `configureMiniAppSignDevice`；onHide `closeDeviceRsaMemory()` 只丢内存（SDK `forgetCachedKey`）。
 */
export const DEVICE_RSA_KEY_BITS = 2048
export const DEVICE_RSA_SHARED_EXPONENT = 65537
/** 与 server 客户端公钥 cache TTL（30 天）对齐。 */
export const DEVICE_RSA_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** 与 SDK 推荐值对齐的 512 KiB 专用池；256 KiB 会被纯 JS keygen 的长尾消耗超越。 */
export const DEVICE_RSA_RANDOM_POOL_BYTES = PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES
/** keygen 前显式 ensureCapacity 的值：要求整个推荐池到位，避免同步 keygen 中途耗尽。 */
export const DEVICE_RSA_KEYGEN_RANDOM_BYTES = DEVICE_RSA_RANDOM_POOL_BYTES
const RSA_RANDOM_LOW_WATER_BYTES = 32 * 1024

export type DeviceRsaErrorCode =
  | 'storage-unavailable'
  | 'keygen-failed'
  | 'persist-failed'
  | 'invalid-storage'
  | 'random-unavailable'

export class DeviceRsaError extends Error {
  readonly code: DeviceRsaErrorCode

  constructor(code: DeviceRsaErrorCode, message: string) {
    super(message)
    this.name = 'DeviceRsaError'
    this.code = code
  }
}

export interface StoredDeviceRsaRecord {
  readonly v: 1
  readonly createdAt: number
  readonly expiresAt: number
  readonly publicKeyPem: string
  readonly privateKeyPem: string
}

/** `ensureDeviceRsa()` 返回的会话（字段解密 / transforms / 兼容调用方用）。 */
export interface MiniAppDeviceRsaSession {
  readonly publicKeyPem: string
  readonly privateKey: RsaPrivateKeyHandle
  readonly provider: RsaProvider
  readonly createdAt: number
  readonly expiresAt: number
}

/** 测试注入的假设备端口（不跑真实 keygen；解密由替身完成）。 */
export interface MiniAppSignDeviceSession {
  readonly publicKeyPem: string
  decryptChallenge: (challengeBase64: string) => Promise<string>
  decryptResponseField: (encoded: string) => Promise<string>
}

export interface MiniAppSignDevicePort {
  ensure: () => Promise<MiniAppSignDeviceSession>
}

export interface MiniAppDeviceTransport {
  post: (config: { url: string; data?: unknown }) => Promise<unknown>
}

const PUBLIC_PEM_HEADER = '-----BEGIN PUBLIC KEY-----'
const PRIVATE_PEM_HEADER = '-----BEGIN PRIVATE KEY-----'

let randomSource: SyncRandomSource | null = null
let providerRef: RsaProvider | null = null
let post: MiniAppDeviceTransport['post'] | null = null
let devicePortOverride: MiniAppSignDevicePort | null = null
let identityRef: DeviceIdentity<RsaPrivateKeyHandle> | null = null
let identityUsesOverride = false

/** 当前 RSA/keygen 状态（加载 / keygen 单飞由 SDK 拥有；这里只保留旧的 SDK 之外的诊断面）。 */
export type DeviceRsaStatus = 'idle' | 'loading' | 'ready' | 'error'

function setStatus(_next: DeviceRsaStatus): void {
  // 兼容旧导出：状态订阅已退役（sign-handshake 维护自己的 status）；保留空实现避免误用。
}

/**
 * 专用 512 KiB 随机池（与 OPAQUE 8 KiB 池分开；一次 `wx.getRandomValues` 可取满——微信单次
 * 上限 1 MiB——低水位补池）。
 * 有 `wx` 时只走 `wx.getRandomValues`（**不用** wevu webRuntime 可能是 `Math.random` 的 crypto shim）。
 * 完全没有 `wx` 的宿主（Node 单测）才用 `globalThis.crypto.getRandomValues`（CSPRNG）。
 */
function createDeviceRandomHost(): WxRandomHost {
  if (typeof wx !== 'undefined') return createWxRandomHost()
  return {
    async getRandomValues(length: number): Promise<Uint8Array | null> {
      // eslint-disable-next-line mini-program/no-implicit-runtime-polyfill -- 仅无 wx 的 Node 单测宿主
      const cryptoApi = globalThis.crypto
      if (cryptoApi === undefined || typeof cryptoApi.getRandomValues !== 'function') return null
      const bytes = new Uint8Array(length)
      const chunk = 65_536
      for (let offset = 0; offset < length; offset += chunk) {
        cryptoApi.getRandomValues(bytes.subarray(offset, Math.min(length, offset + chunk)))
      }
      return bytes
    },
  }
}

function getRsaRandomSource(): SyncRandomSource {
  randomSource ??= createSyncRandomSource(createDeviceRandomHost(), {
    poolSize: DEVICE_RSA_RANDOM_POOL_BYTES,
    lowWater: RSA_RANDOM_LOW_WATER_BYTES,
  })
  return randomSource
}

/** 从 wx 随机池取 `length` 字节（nonce / v1 字段加密 IV 等也用；CSPRNG，绝不 Math.random）。 */
export async function fillDeviceRandomBytes(length: number): Promise<Uint8Array> {
  const count = Math.max(0, Math.floor(length))
  if (count === 0) return new Uint8Array(0)
  const source = getRsaRandomSource()
  try {
    await source.ensureCapacity(count)
    const target = new Uint8Array(count)
    source.fillRandom(target)
    return target
  } catch {
    throw new DeviceRsaError('random-unavailable', '[miniapp] wx random pool unavailable')
  }
}

/**
 * 共享的设备级同步随机源（设备 RSA keygen / 会话 P-256 keygen+sign 的 noble scalar blinding）。
 * 与 `fillDeviceRandomBytes` 同一个 wx CSPRNG 池：`ensureCapacity` 异步补池、`fillRandom` 同步消费，
 * 耗尽 / 不可用直接抛错（fail-closed，绝不 `Math.random`）。调用方必须先在异步边界 `await
 * ensureCapacity(needed)`，再在同步签名路径里 `fillRandom`。
 */
export function getDeviceRandomSource(): SyncRandomSource {
  return getRsaRandomSource()
}

/** 唯一的纯 JS provider（静态注入 node-rsa；`prefer:'pure-js'`，不依赖 WebCrypto）。 */
export function getDeviceRsaProvider(): RsaProvider {
  providerRef ??= createRsaProvider({
    prefer: 'pure-js',
    fallback: () =>
      createPureJsRsaProvider({
        random: {
          ensureCapacity: (needed: number) => getRsaRandomSource().ensureCapacity(needed),
          fillRandom: (target: Uint8Array) => getRsaRandomSource().fillRandom(target),
        },
      }),
  })
  return providerRef
}

function toRecord(value: unknown): StoredDeviceRsaRecord | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as Partial<StoredDeviceRsaRecord>
  if (
    candidate.v !== 1 ||
    typeof candidate.createdAt !== 'number' ||
    !Number.isFinite(candidate.createdAt) ||
    typeof candidate.expiresAt !== 'number' ||
    !Number.isFinite(candidate.expiresAt) ||
    candidate.expiresAt <= candidate.createdAt ||
    typeof candidate.publicKeyPem !== 'string' ||
    !candidate.publicKeyPem.startsWith(PUBLIC_PEM_HEADER) ||
    !candidate.publicKeyPem.endsWith('-----END PUBLIC KEY-----') ||
    typeof candidate.privateKeyPem !== 'string' ||
    !candidate.privateKeyPem.startsWith(PRIVATE_PEM_HEADER) ||
    !candidate.privateKeyPem.endsWith('-----END PRIVATE KEY-----')
  ) {
    return null
  }
  return candidate as StoredDeviceRsaRecord
}

/**
 * wx 加密槽 → SDK `DeviceKeyStorePort<RsaPrivateKeyHandle>`：`load` vault 未就绪 → 抛（SDK 归
 * store-unavailable，不当损坏 keygen）；密文缺 / 坏 / 非法 → 清槽返回 null；**过期记录保留**（TTL
 * 续期 = 旧钥 proof，SDK 编排）；`createIfAbsent` 导出 PKCS#8 PEM 写 v2 密文；`remove` 清槽。
 */
function createWxDeviceKeyStore(): DeviceKeyStorePort<RsaPrivateKeyHandle> {
  function removeRaw(): void {
    try {
      wxEncryptedStorage.removeItem(DEVICE_RSA_STORAGE_KEY)
    } catch {
      // best-effort；随后重建写入会再次暴露存储问题。
    }
  }

  return {
    async load() {
      const ready = await prepareStorageVault()
      if (!ready) {
        throw new DeviceRsaError(
          'storage-unavailable',
          '[miniapp] device RSA storage vault is not available',
        )
      }
      const raw = wxStorage.getItem(DEVICE_RSA_STORAGE_KEY)
      const plain = wxEncryptedStorage.getItem(DEVICE_RSA_STORAGE_KEY)
      if (plain === null) {
        if (raw !== null) removeRaw()
        return null
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(plain)
      } catch {
        removeRaw()
        return null
      }
      const record = toRecord(parsed)
      if (record === null) {
        removeRaw()
        return null
      }
      let privateKey: RsaPrivateKeyHandle
      try {
        privateKey = await getDeviceRsaProvider().importPrivateKey(record.privateKeyPem)
      } catch {
        removeRaw()
        return null
      }
      return {
        v: 1,
        publicKeyPem: record.publicKeyPem,
        privateKey,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      }
    },

    async createIfAbsent(candidate) {
      let privateKeyPem: string
      try {
        privateKeyPem = await getDeviceRsaProvider().exportPrivateKeyPem(candidate.privateKey)
      } catch {
        throw new DeviceRsaError(
          'persist-failed',
          '[miniapp] device RSA key could not be exported for persistence',
        )
      }
      const stored: StoredDeviceRsaRecord = {
        v: 1,
        createdAt: candidate.createdAt,
        expiresAt: candidate.expiresAt,
        publicKeyPem: candidate.publicKeyPem,
        privateKeyPem,
      }
      const written = wxEncryptedStorage.setItem(DEVICE_RSA_STORAGE_KEY, JSON.stringify(stored))
      if (!written) {
        throw new DeviceRsaError(
          'persist-failed',
          '[miniapp] device RSA key could not be persisted',
        )
      }
      return candidate
    },

    async remove() {
      removeRaw()
    },
  }
}

let baseKeyCrypto: DeviceKeyCryptoPort<RsaPrivateKeyHandle> | null = null

function getBaseKeyCrypto(): DeviceKeyCryptoPort<RsaPrivateKeyHandle> {
  baseKeyCrypto ??= createDeviceKeyCryptoPort(getDeviceRsaProvider(), {
    aesGcm: miniAppAesGcmPort,
  })
  return baseKeyCrypto
}

/** 真实设备 RSA 密码学端口：纯 JS provider + 纯 JS AES；keygen 前预热 512 KiB 随机池。 */
function createRealKeyCrypto(): DeviceKeyCryptoPort<RsaPrivateKeyHandle> {
  return {
    async generateKeyPair() {
      try {
        await getRsaRandomSource().ensureCapacity(DEVICE_RSA_KEYGEN_RANDOM_BYTES)
      } catch {
        throw new DeviceIdentityError('random-unavailable', undefined, {
          operation: 'generate-key',
          reason: 'random-pool-unavailable',
        })
      }
      return await getBaseKeyCrypto().generateKeyPair()
    },
    decryptChallenge: (privateKey, challengeBase64) =>
      getBaseKeyCrypto().decryptChallenge(privateKey, challengeBase64),
    decryptResponseField: (encoded, privateKey) =>
      getBaseKeyCrypto().decryptResponseField!(encoded, privateKey),
  }
}

/** 测试替身 → `DeviceKeyCryptoPort`（假 RSA 句柄只承载会话；解密由替身完成）。 */
function createOverrideKeyCrypto(
  port: MiniAppSignDevicePort,
): DeviceKeyCryptoPort<RsaPrivateKeyHandle> {
  return {
    async generateKeyPair() {
      const session = await port.ensure()
      return {
        publicKeyPem: session.publicKeyPem,
        privateKey: {
          kind: 'pure-js',
          type: 'private',
          key: session,
          extractable: false,
        } as RsaPrivateKeyHandle,
      }
    },
    async decryptChallenge(_privateKey, challengeBase64) {
      const session = await port.ensure()
      return await session.decryptChallenge(challengeBase64)
    },
    async decryptResponseField(encoded) {
      const session = await port.ensure()
      return await session.decryptResponseField(encoded)
    },
  }
}

/** 未使用的 DeviceIdPort（signing identity 不负责 Device ID；`api/device.ts` 有自己的 manager）。 */
const signingOnlyDeviceIdPort: DeviceIdPort = {
  read: () => null,
  write: () => undefined,
  clear: () => undefined,
  register: async () => {
    throw new Error('[miniapp] device id is managed by api/device.ts')
  },
}

function requirePost(): MiniAppDeviceTransport['post'] {
  if (post === null) {
    throw new Error('[miniapp] sign handshake transport is not configured')
  }
  return post
}

function createHandshakeTransport(): DeviceHandshakeTransport {
  return {
    async challenge(input) {
      const caller = requirePost()
      return await caller({
        url: SecurityRoutes.SIGN_CHALLENGE,
        data: {
          rsaPubKey: input.rsaPubKey,
          force: input.force,
          ...(input.extra ?? {}),
        },
      })
    },
    async initial(input) {
      const caller = requirePost()
      return await caller({
        url: SecurityRoutes.SIGN_INITIAL,
        data: {
          rsaPubKey: input.rsaPubKey,
          force: input.force,
          challengeId: input.challengeId,
          nonce: input.nonce,
          ...(input.previousNonce === undefined ? {} : { previousNonce: input.previousNonce }),
          ...(input.extra ?? {}),
        },
      })
    },
    async aesKey() {
      const caller = requirePost()
      return await caller({ url: SecurityRoutes.SIGN_AES_KEY })
    },
    async reset(input) {
      const caller = requirePost()
      return await caller({ url: SecurityRoutes.SIGN_RESET, data: input })
    },
  }
}

function createMiniAppIdentity(): DeviceIdentity<RsaPrivateKeyHandle> {
  if (devicePortOverride !== null) {
    identityUsesOverride = true
    return createDeviceIdentity<RsaPrivateKeyHandle>({
      deviceId: signingOnlyDeviceIdPort,
      keyStore: createMemoryDeviceKeyStore<RsaPrivateKeyHandle>(),
      keyCrypto: createOverrideKeyCrypto(devicePortOverride),
      transport: createHandshakeTransport(),
      hkdfInfoFallback: 'walnut-admin-api-sign-v1',
    })
  }
  identityUsesOverride = false
  return createDeviceIdentity<RsaPrivateKeyHandle>({
    deviceId: signingOnlyDeviceIdPort,
    keyStore: createWxDeviceKeyStore(),
    keyCrypto: createRealKeyCrypto(),
    transport: createHandshakeTransport(),
    random: { randomBytes: (length) => fillDeviceRandomBytes(length) },
    hkdfInfoFallback: 'walnut-admin-api-sign-v1',
  })
}

/** 取小程序设备身份实例（懒创建；compose root 只持有一个）。 */
export function getMiniAppDeviceIdentity(): DeviceIdentity<RsaPrivateKeyHandle> {
  identityRef ??= createMiniAppIdentity()
  return identityRef
}

/** 当前是否使用测试替身（诊断 / 测试用）。 */
export function isMiniAppDeviceIdentityOverridden(): boolean {
  return identityUsesOverride
}

/**
 * 组合根 / 单测配置：注入 axios 传输 `post`，或注入假 `devicePort`（替身）。任一字段更新都会
 * 重建设备身份实例（缓存 / 单飞状态丢弃；不是业务状态）。
 */
export function configureMiniAppSignDevice(next: {
  post?: MiniAppDeviceTransport['post']
  devicePort?: MiniAppSignDevicePort
}): void {
  if (next.post !== undefined) post = next.post
  if (next.devicePort !== undefined) devicePortOverride = next.devicePort
  identityRef = null
  identityUsesOverride = false
}

/** 当前是否已配置 transport（sign-handshake 在触达 SDK 前用它给出 `transport-not-configured`）。 */
export function isMiniAppSignTransportConfigured(): boolean {
  return post !== null
}

/**
 * 保证设备 RSA 就绪（读盘 → 导入 → 返回；缺失生成并落盘由 SDK 单飞）。返回会话视图；
 * 不登记公钥（PoP 在 sign-handshake 的 SDK root 调用里）。并发由 SDK key manager 单飞。
 */
export async function ensureDeviceRsa(): Promise<MiniAppDeviceRsaSession> {
  const identity = getMiniAppDeviceIdentity()
  const info = await identity.ensureKeyPair()
  const privateKey = identity.getActivePrivateKey()
  if (privateKey === null) {
    throw new DeviceRsaError('keygen-failed', '[miniapp] device RSA is unavailable')
  }
  return {
    publicKeyPem: info.publicKeyPem,
    privateKey,
    provider: getDeviceRsaProvider(),
    createdAt: info.createdAt,
    expiresAt: info.expiresAt,
  }
}

/** 只丢弃内存里的私钥引用（onHide 用；磁盘记录不动）。回到前台 ensure 会重新读盘。 */
export function closeDeviceRsaMemory(): void {
  try {
    getMiniAppDeviceIdentity().forgetCachedKey()
  } catch {
    // 尚未创建实例 → 无内存可丢。
  }
}

/**
 * 显式重置设备 RSA 身份（app reset / “安全密钥已失效，重置本机”）：删磁盘记录 + 丢内存引用。
 * **登出不走这里**（设备身份跨会话保留）。
 */
export async function resetDeviceRsa(): Promise<void> {
  await getMiniAppDeviceIdentity().removeLocalKey()
}

/** 当前内存中的设备公钥 PEM（未就绪为 null；不触发 keygen）。 */
export function getCachedDeviceRsaPublicKeyPem(): string | null {
  try {
    return getMiniAppDeviceIdentity().peekKeyInfo()?.publicKeyPem ?? null
  } catch {
    return null
  }
}

/** 测试用：清空所有模块级状态（不写 storage）。 */
export function resetDeviceRsaModuleForTests(): void {
  identityRef = null
  identityUsesOverride = false
  post = null
  devicePortOverride = null
  providerRef = null
  randomSource = null
  baseKeyCrypto = null
  setStatus('idle')
}

/** 兼容旧测试名：重置设备身份模块状态。 */
export function resetMiniAppDeviceRsaForTests(): void {
  resetDeviceRsaModuleForTests()
}

// 保留旧类型导出名（调用方 / 测试按 `RsaProviderKeyPairPem` 场景引用时不必改 import 来源）。
export type { RsaProviderKeyPairPem }
