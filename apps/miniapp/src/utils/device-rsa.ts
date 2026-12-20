import type {
  RsaPrivateKeyHandle,
  RsaProvider,
  RsaProviderKeyPairPem,
  RsaPublicKeyHandle,
} from '@walnut/crypto-sdk'
import type { SyncRandomSource, WxRandomHost } from './random-pool'
import { createRsaProvider } from '@walnut/crypto-sdk'
import {
  createPureJsRsaProvider,
  PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES,
} from '@walnut/crypto-sdk/rsa-purejs'
import { createSyncRandomSource } from './random-pool'
import { wxStorage } from './storage'
import { DEVICE_RSA_STORAGE_KEY, prepareStorageVault, wxEncryptedStorage } from './storage-crypto'
import { createWxRandomHost } from './wx-random-pool'
// 必须排在 crypto-sdk 子路径之前：node-rsa browser 入口在**模块求值期**就读
// TextEncoder/TextDecoder/atob/btoa（微信 AppService 原生没有这些全局）。
import '@/utils/wx-web-polyfills'

export { DEVICE_RSA_STORAGE_KEY } from './storage-crypto'

/**
 * 小程序设备级 RSA 身份（M1）：2048 / e=65537 / OAEP-SHA256；`node-rsa` 纯 JS provider 经
 * `createRsaProvider({prefer:'pure-js', fallback})` 静态注入（无 `crypto.subtle`、不 dynamic import）。
 * RNG：256 KiB 专用 wx 随机池；keygen 前 `ensureCapacity(262144)`，耗尽 / 失败 fail-closed。
 * at-rest：整条记录（含 PKCS#8 PEM）走 storage-sdk v2 AES-256-GCM + AAD（`WALNUT_MINI_DEVICE_RSA_KEY`）；
 * keyring 与密文同在小程序沙箱 → **best-effort，只防 storage 快照**，不是 OS Keystore。
 * 生命周期：设备级身份**登出不清**；30 天 TTL / 记录损坏时删除重建；显式 `resetDeviceRsa()` 才清
 * （之后下一笔握手自动重新 PoP 登记）。`onHide` 调 `closeDeviceRsaMemory()` 丢内存引用（JS 字符串
 * 无法可靠零化）；不写日志。
 */
export const DEVICE_RSA_KEY_BITS = 2048
export const DEVICE_RSA_SHARED_EXPONENT = 65537
/** 与 server 客户端公钥 cache TTL（30 天）对齐。 */
export const DEVICE_RSA_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** keygen 前预取 / 保留的随机字节（design：256 KiB 专用池）。 */
export const DEVICE_RSA_RANDOM_POOL_BYTES = PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES
/** keygen 前显式 ensureCapacity 的值（每 keygen 实测 20–65 KiB，留足余量）。 */
export const DEVICE_RSA_KEYGEN_RANDOM_BYTES = 262144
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

export type DeviceRsaStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface DeviceRsaSession {
  readonly publicKeyPem: string
  readonly publicKey: RsaPublicKeyHandle
  readonly privateKey: RsaPrivateKeyHandle
  readonly provider: RsaProvider
}

export interface StoredDeviceRsaRecord {
  readonly v: 1
  readonly createdAt: number
  readonly expiresAt: number
  readonly publicKeyPem: string
  readonly privateKeyPem: string
}

const PUBLIC_PEM_HEADER = '-----BEGIN PUBLIC KEY-----'
const PRIVATE_PEM_HEADER = '-----BEGIN PRIVATE KEY-----'

let randomSource: SyncRandomSource | null = null
let providerRef: RsaProvider | null = null
let sessionRef: DeviceRsaSession | null = null
let pendingEnsure: Promise<DeviceRsaSession> | null = null
let resetGeneration = 0
let status: DeviceRsaStatus = 'idle'
const statusListeners = new Set<(status: DeviceRsaStatus) => void>()

function setStatus(next: DeviceRsaStatus): void {
  status = next
  for (const listener of statusListeners) {
    try {
      listener(next)
    } catch {
      // 订阅方异常不能影响密钥生命周期。
    }
  }
}

/** 当前 RSA/keygen 状态（'loading' 覆盖读盘 / keygen 的整段单飞；UI 可据此显示“安全环境准备中”）。 */
export function getDeviceRsaStatus(): DeviceRsaStatus {
  return status
}

/** 订阅 RSA 状态变化；返回取消订阅函数。 */
export function subscribeDeviceRsaStatus(listener: (status: DeviceRsaStatus) => void): () => void {
  statusListeners.add(listener)
  return () => {
    statusListeners.delete(listener)
  }
}

/**
 * 专用 256 KiB 随机池（与 OPAQUE 8 KiB 池分开；一次 `wx.getRandomValues` 可取满，低水位补池）。
 * 有 `wx` 时只走 `wx.getRandomValues`（**不用** wevu webRuntime 可能是 `Math.random` 的 crypto shim）。
 * 完全没有 `wx` 的宿主（Node 单测）才用 `globalThis.crypto.getRandomValues`（CSPRNG）。
 */
function createDeviceRandomHost(): WxRandomHost {
  // 小程序运行时 `wx` 一定存在：即使基础库缺 `wx.getRandomValues` 也**不**回落
  // `globalThis.crypto.getRandomValues`（wevu webRuntime 的同名 shim 可能是 Math.random）。
  // 只有完全没有 `wx` 的宿主（Node 单测）才用宿主 CSPRNG。
  if (typeof wx !== 'undefined') return createWxRandomHost()
  return {
    async getRandomValues(length: number): Promise<Uint8Array | null> {
      // eslint-disable-next-line mini-program/no-implicit-runtime-polyfill -- 仅无 wx 的 Node 单测宿主
      const cryptoApi = globalThis.crypto
      if (cryptoApi === undefined || typeof cryptoApi.getRandomValues !== 'function') return null
      const bytes = new Uint8Array(length)
      // Node / 部分浏览器 WebCrypto 单次 getRandomValues 上限 65,536 字节；本池一次取
      // 256 KiB → 分块填充（wx.getRandomValues 上限 1,048,576，不走这里）。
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
 * 读已存记录。**先 prepare vault**：vault 未就绪（异步密钥尚未加载 / 文件读失败）时 fail-closed
 * 抛 `storage-unavailable`，绝不当成“损坏”去重新 keygen（否则一次瞬时失败会换掉设备身份）。
 * vault 就绪后：密文存在但解不开 / 形状非法 / 过期 → 删除并返回 null（调用方重新生成）。
 */
async function readStoredRecord(): Promise<StoredDeviceRsaRecord | null> {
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
    if (raw !== null) {
      // 记录存在但解不开（keyring 换过 / 记录被篡改 / 形状坏）→ 丢弃，下一笔握手重新登记。
      wxEncryptedStorage.removeItem(DEVICE_RSA_STORAGE_KEY)
      return null
    }
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(plain)
  } catch {
    wxEncryptedStorage.removeItem(DEVICE_RSA_STORAGE_KEY)
    return null
  }

  const record = toRecord(parsed)
  if (record === null || record.expiresAt <= Date.now()) {
    wxEncryptedStorage.removeItem(DEVICE_RSA_STORAGE_KEY)
    return null
  }
  return record
}

async function importSession(
  provider: RsaProvider,
  record: Pick<StoredDeviceRsaRecord, 'publicKeyPem' | 'privateKeyPem'>,
): Promise<DeviceRsaSession> {
  const publicKey = await provider.importPublicKey(record.publicKeyPem)
  const privateKey = await provider.importPrivateKey(record.privateKeyPem)
  return {
    publicKeyPem: record.publicKeyPem,
    publicKey,
    privateKey,
    provider,
  }
}

/**
 * 生成并**先落盘**（v2 密文 + 回读校验由 wxEncryptedStorage 负责）再返回可登记的公钥。
 * 落盘失败直接抛：不返回一把没持久化的 key（否则下次启动又生成新 key，PoP 登记反复换钥）。
 */
async function generateAndPersist(): Promise<StoredDeviceRsaRecord & { provider: RsaProvider }> {
  const provider = getDeviceRsaProvider()
  try {
    // 显式预热 256 KiB：node-rsa keygen 峰值消耗 20–65 KiB；池不足时 provider 内部 ensureCapacity
    // 也会按 128 KiB 兜底，这里用更大目标确保低端机也不在半路耗尽。
    await getRsaRandomSource().ensureCapacity(DEVICE_RSA_KEYGEN_RANDOM_BYTES)
  } catch {
    throw new DeviceRsaError(
      'random-unavailable',
      '[miniapp] wx random pool unavailable for keygen',
    )
  }

  let pems: RsaProviderKeyPairPem
  try {
    pems = await provider.generateKeyPairPem()
  } catch {
    throw new DeviceRsaError('keygen-failed', '[miniapp] device RSA key generation failed')
  }

  const now = Date.now()
  const record: StoredDeviceRsaRecord = {
    v: 1,
    createdAt: now,
    expiresAt: now + DEVICE_RSA_TTL_MS,
    publicKeyPem: pems.publicKey,
    privateKeyPem: pems.privateKey,
  }

  const written = wxEncryptedStorage.setItem(DEVICE_RSA_STORAGE_KEY, JSON.stringify(record))
  if (!written) {
    throw new DeviceRsaError('persist-failed', '[miniapp] device RSA key could not be persisted')
  }
  return { ...record, provider }
}

/**
 * 保证设备 RSA 就绪（唯一单飞；并发调用共享同一 Promise）。读盘 → 导入 → 返回；缺失 / 过期 /
 * 损坏 → keygen（同步阻塞 1–4s）→ 落盘 → 导入。失败后清掉在途 Promise，下次调用可重试；
 * **不并发 keygen**（第二次调用拿到同一在途 Promise）。
 */
export async function ensureDeviceRsa(): Promise<DeviceRsaSession> {
  if (sessionRef !== null) return sessionRef
  if (pendingEnsure !== null) return pendingEnsure

  const generation = resetGeneration
  setStatus('loading')
  pendingEnsure = (async () => {
    try {
      const stored = await readStoredRecord()
      if (generation !== resetGeneration) {
        throw new DeviceRsaError('invalid-storage', '[miniapp] device RSA reset during load')
      }
      if (stored !== null) {
        const provider = getDeviceRsaProvider()
        const session = await importSession(provider, stored)
        if (generation === resetGeneration) sessionRef = session
        setStatus('ready')
        return session
      }

      const generated = await generateAndPersist()
      if (generation !== resetGeneration) {
        throw new DeviceRsaError('invalid-storage', '[miniapp] device RSA reset during keygen')
      }
      const session = await importSession(generated.provider, generated)
      if (generation === resetGeneration) sessionRef = session
      setStatus('ready')
      return session
    } catch (error) {
      setStatus('error')
      throw error instanceof DeviceRsaError
        ? error
        : new DeviceRsaError('keygen-failed', '[miniapp] device RSA is unavailable')
    } finally {
      if (generation === resetGeneration) pendingEnsure = null
    }
  })()
  return pendingEnsure
}

/** 只丢弃内存里的私钥引用（onHide 用；磁盘记录不动）。回到前台 ensureDeviceRsa 会重新读盘。 */
export function closeDeviceRsaMemory(): void {
  sessionRef = null
  setStatus('idle')
}

/**
 * 显式重置设备 RSA 身份（app reset / “安全密钥已失效，重置本机”）：删磁盘记录 + 丢内存引用，
 * 并使在途加载 / keygen 的结果作废。**登出不走这里**（设备身份跨会话保留）。
 */
export function resetDeviceRsa(): void {
  resetGeneration += 1
  pendingEnsure = null
  sessionRef = null
  try {
    wxEncryptedStorage.removeItem(DEVICE_RSA_STORAGE_KEY)
  } catch {
    // 删除失败也丢内存；下次 ensure 若仍读到旧记录会继续用（记录未被篡改时无害）。
  }
  setStatus('idle')
}

/** 当前内存中的设备公钥 PEM（未就绪为 null；不触发 keygen）。 */
export function getCachedDeviceRsaPublicKeyPem(): string | null {
  return sessionRef?.publicKeyPem ?? null
}

/** 测试用：清空所有模块级状态（不写 storage）。 */
export function resetDeviceRsaModuleForTests(): void {
  resetGeneration += 1
  pendingEnsure = null
  sessionRef = null
  providerRef = null
  randomSource = null
  status = 'idle'
  statusListeners.clear()
}
