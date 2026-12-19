import type { RsaPrivateKeyHandle } from '@walnut/crypto-sdk'
import type { MobileCryptoRuntime } from './runtime'
import type { MobileCryptoMode } from './webcrypto'
import type { SessionStore } from '@/session/session'

/**
 * 设备级 RSA keypair（M1：Keystore AES-GCM 包裹的软件 RSA）。
 * - 生成：2048 / e=65537 / OAEP-SHA256（`crypto-sdk` RsaProvider；WebCrypto 优先，探测失败走
 *   pure-js fallback 子路径）。私钥导出 PKCS#8 PEM 后**立即重新导入为非可导出句柄**再使用；
 *   落盘 Keystore AES-256-GCM 包裹的 JSON（`WalnutSecureStorage` 安全槽 + v2 AAD；
 *   `WALNUT_MOBILE_APP_DEVICE_RSA_KEY`）。
 * - 设备级：**登出 / 清会话不清**；仅显式 reset 或记录损坏 / 公私钥不匹配时重新生成
 *   （仍走同一选定后端，绝不降级）。读取后先 OAEP 自检再参与握手。
 * - 文件格式 `{ v:1, publicKeyPem, privateKeyPem, createdAt }`；不写日志 / 不进普通存储。
 */

export const DEVICE_RSA_KEY_VERSION = 1
export const DEVICE_RSA_MODULUS_BITS = 2048

export interface StoredDeviceRsaRecord {
  v: 1
  /** SPKI PEM（`-----BEGIN PUBLIC KEY-----`） */
  publicKeyPem: string
  /** PKCS#8 PEM（`-----BEGIN PRIVATE KEY-----`），仅存在于 Keystore 包裹的安全槽 / 内存 */
  privateKeyPem: string
  /** epoch ms */
  createdAt: number
}

export interface DeviceRsaIdentity {
  publicKeyPem: string
  privateKey: RsaPrivateKeyHandle
  createdAt: number
  /** true = 从安全存储恢复；false = 本次新生成 */
  restored: boolean
  /** 新生成时记录是否真正写入持久层（false = 仅内存态；下次启动会重新生成并 force 登记） */
  persisted: boolean
}

export interface DeviceRsaManager {
  readonly mode: MobileCryptoMode
  /** 取（或生成 / 恢复）设备 RSA 身份；单飞。 */
  ensureIdentity: () => Promise<DeviceRsaIdentity>
  /** 显式 reset：清缓存 + 删除安全槽记录（不触碰会话 / deviceId / 其他 key）。 */
  resetIdentity: () => Promise<void>
  /** 已缓存身份（诊断 / 单测；不触发生成）。 */
  peekIdentity: () => DeviceRsaIdentity | null
  /** 无秘密诊断信息。 */
  diagnose: () => { mode: MobileCryptoMode; cached: boolean }
}

export interface CreateDeviceRsaManagerOptions {
  store: Pick<SessionStore, 'getDeviceRsaKey' | 'setDeviceRsaKey' | 'clearDeviceRsaKey' | 'flush'>
  runtime: MobileCryptoRuntime
  now?: () => number
}

const PUBLIC_PEM_HEADER = '-----BEGIN PUBLIC KEY-----'
const PRIVATE_PEM_HEADER = '-----BEGIN PRIVATE KEY-----'

/** 解析并做结构校验；失败返回 null（按损坏处理 → 重新生成）。 */
export function parseStoredDeviceRsaRecord(raw: string | null): StoredDeviceRsaRecord | null {
  if (typeof raw !== 'string' || raw === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (record.v !== DEVICE_RSA_KEY_VERSION) return null
  if (typeof record.publicKeyPem !== 'string' || typeof record.privateKeyPem !== 'string')
    return null
  if (typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)) return null
  const publicKeyPem = record.publicKeyPem.trim()
  const privateKeyPem = record.privateKeyPem.trim()
  if (
    !publicKeyPem.startsWith(PUBLIC_PEM_HEADER) ||
    !publicKeyPem.endsWith('-----END PUBLIC KEY-----')
  ) {
    return null
  }
  if (
    !privateKeyPem.startsWith(PRIVATE_PEM_HEADER) ||
    !privateKeyPem.endsWith('-----END PRIVATE KEY-----')
  ) {
    return null
  }
  // 明显错位 / 过短直接判损坏；具体密码学一致性由 OAEP 自检判定。
  if (publicKeyPem.length < 300 || privateKeyPem.length < 800) return null
  if (privateKeyPem.includes('PUBLIC KEY-----')) return null
  return { v: 1, publicKeyPem, privateKeyPem, createdAt: record.createdAt }
}

export function serializeStoredDeviceRsaRecord(record: StoredDeviceRsaRecord): string {
  return JSON.stringify(record)
}

export function createDeviceRsaManager(options: CreateDeviceRsaManagerOptions): DeviceRsaManager {
  const { store, runtime } = options
  const now = options.now ?? Date.now

  let cached: DeviceRsaIdentity | null = null
  let inFlight: Promise<DeviceRsaIdentity> | null = null
  let generation = 0

  async function restoreIdentity(record: StoredDeviceRsaRecord): Promise<DeviceRsaIdentity> {
    const privateKey = await runtime.importDevicePrivateKey(record.privateKeyPem)
    // 公私钥匹配 / 可解密自检；不匹配 → 抛错（上层按损坏重新生成，仍走同一后端）。
    await runtime.selfTestDeviceKey(record.publicKeyPem, privateKey)
    return {
      publicKeyPem: record.publicKeyPem,
      privateKey,
      createdAt: record.createdAt,
      restored: true,
      persisted: true,
    }
  }

  async function generateFreshIdentity(runGeneration: number): Promise<DeviceRsaIdentity> {
    const pair = await runtime.generateDeviceKeyPair()
    const privateKey = await runtime.importDevicePrivateKey(pair.privateKeyPem)
    await runtime.selfTestDeviceKey(pair.publicKeyPem, privateKey)
    const record: StoredDeviceRsaRecord = {
      v: DEVICE_RSA_KEY_VERSION,
      publicKeyPem: pair.publicKeyPem,
      privateKeyPem: pair.privateKeyPem,
      createdAt: now(),
    }
    // 生成期间被显式 reset（generation 变化）→ 本次结果不落盘、不缓存（reset 胜出）。
    if (generation !== runGeneration) {
      return {
        publicKeyPem: record.publicKeyPem,
        privateKey,
        createdAt: record.createdAt,
        restored: false,
        persisted: false,
      }
    }
    const persisted = store.setDeviceRsaKey(serializeStoredDeviceRsaRecord(record))
    try {
      await store.flush()
    } catch {
      // 存储 flush 约定不 reject；防御性吞掉，按未持久化处理（仍可本次会话使用）。
    }
    return {
      publicKeyPem: record.publicKeyPem,
      privateKey,
      createdAt: record.createdAt,
      restored: false,
      persisted,
    }
  }

  async function loadOrCreate(): Promise<DeviceRsaIdentity> {
    const runGeneration = generation
    const raw = store.getDeviceRsaKey()
    if (raw !== null && raw !== '') {
      const record = parseStoredDeviceRsaRecord(raw)
      if (record !== null) {
        try {
          const restored = await restoreIdentity(record)
          if (generation === runGeneration) cached = restored
          return restored
        } catch {
          // 损坏 / 公私钥不匹配（或该后端无法导入）→ 下面重新生成一次；若后端本身坏了，
          // generateFreshIdentity 也会失败并抛错（fail-closed，不切到另一后端）。
        }
      }
    }
    const fresh = await generateFreshIdentity(runGeneration)
    if (generation === runGeneration) cached = fresh
    return fresh
  }

  async function ensureIdentity(): Promise<DeviceRsaIdentity> {
    if (cached !== null) return cached
    if (inFlight !== null) return inFlight
    const run = loadOrCreate().finally(() => {
      if (inFlight === run) inFlight = null
    })
    inFlight = run
    return run
  }

  async function resetIdentity(): Promise<void> {
    generation += 1
    cached = null
    inFlight = null
    store.clearDeviceRsaKey()
    try {
      await store.flush()
    } catch {
      // 内存态已清；持久层删除失败的记录会在下次启动被读回，但显式 reset 已尽力。
    }
  }

  return {
    mode: runtime.mode,
    ensureIdentity,
    resetIdentity,
    peekIdentity: () => cached,
    diagnose: () => ({ mode: runtime.mode, cached: cached !== null }),
  }
}
