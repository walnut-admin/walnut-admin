import type { RsaPrivateKeyHandle } from '@walnut/crypto-sdk'
import type { DeviceKeyCryptoPort, DeviceKeyStorePort } from '@walnut/device-identity-sdk'
import type { MobileCryptoRuntime } from './runtime'
import type { SessionStore } from '@/session/session'

/**
 * mobile 设备 RSA 的 **平台 adapter**（**不是**第二套状态机）：生命周期（生成 / 加载 / TTL / 旧钥
 * proof / 换钥 / reset / 单飞 / 材料）由 `@walnut/device-identity-sdk` 的 `createDeviceIdentity`
 * 拥有（见 `mobile-crypto-session.ts`）；本文件只提供 Keystore 安全槽与 runtime 端口：
 * - `keyStore`：`SessionStore` 的 `DEVICE_RSA_KEY` 安全槽 ↔ SDK `DeviceKeyStorePort`。格式
 *   `{ v:1, publicKeyPem, privateKeyPem, createdAt }`（Keystore AES-GCM 包裹 JSON）；读入补
 *   `expiresAt = createdAt + 30d` + OAEP 自检（不匹配 / 损坏 → 清槽返回 null → SDK 重建）；写失败
 *   保留内存兜底（本次会话仍可用）；`keyCrypto`：runtime 生成 PKCS#8 → 立即导入为非可导出句柄。
 */

export const DEVICE_RSA_KEY_VERSION = 1
export const DEVICE_RSA_MODULUS_BITS = 2048
/** 本地 TTL 提示（SDK 用旧钥 proof 续期；服务端缓存才是权威）。 */
export const DEVICE_RSA_TTL_MS = 30 * 24 * 60 * 60 * 1000

export interface StoredDeviceRsaRecord {
  v: 1
  /** SPKI PEM（`-----BEGIN PUBLIC KEY-----`） */
  publicKeyPem: string
  /** PKCS#8 PEM（`-----BEGIN PRIVATE KEY-----`），仅存在于 Keystore 包裹的安全槽 / 内存 */
  privateKeyPem: string
  /** epoch ms */
  createdAt: number
}

export interface CreateMobileDeviceKeyAdaptersOptions {
  store: Pick<SessionStore, 'getDeviceRsaKey' | 'setDeviceRsaKey' | 'clearDeviceRsaKey' | 'flush'>
  runtime: MobileCryptoRuntime
}

export interface MobileDeviceKeyAdapters {
  keyStore: DeviceKeyStorePort<RsaPrivateKeyHandle>
  keyCrypto: DeviceKeyCryptoPort<RsaPrivateKeyHandle>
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
  if (publicKeyPem.length < 300 || privateKeyPem.length < 800) return null
  if (privateKeyPem.includes('PUBLIC KEY-----')) return null
  return { v: 1, publicKeyPem, privateKeyPem, createdAt: record.createdAt }
}

export function serializeStoredDeviceRsaRecord(record: StoredDeviceRsaRecord): string {
  return JSON.stringify(record)
}

/** 句柄 → PKCS#8 PEM（生成 / 读入时登记；非导出 WebCrypto 句柄不能事后导出，只在此留档）。 */
const privateKeyPemByHandle = new WeakMap<object, string>()

export function createMobileDeviceKeyAdapters(
  options: CreateMobileDeviceKeyAdaptersOptions,
): MobileDeviceKeyAdapters {
  const { store, runtime } = options
  /** 安全槽写失败时的内存兜底（旧语义：persisted=false 但本次会话仍可用；重启后重新生成）。 */
  let memoryFallback: { publicKeyPem: string; privateKeyPem: string; createdAt: number } | null =
    null

  async function clearStored(): Promise<void> {
    memoryFallback = null
    store.clearDeviceRsaKey()
    try {
      await store.flush()
    } catch {
      // 内存态已清；持久层删除失败的记录会在下次启动被读回，但显式 reset 已尽力。
    }
  }

  const keyStore: DeviceKeyStorePort<RsaPrivateKeyHandle> = {
    async load() {
      const raw = store.getDeviceRsaKey()
      if (raw !== null && raw !== '') {
        const record = parseStoredDeviceRsaRecord(raw)
        if (record === null) {
          await clearStored()
          return null
        }
        try {
          const privateKey = await runtime.importDevicePrivateKey(record.privateKeyPem)
          await runtime.selfTestDeviceKey(record.publicKeyPem, privateKey)
          privateKeyPemByHandle.set(privateKey as unknown as object, record.privateKeyPem)
          return {
            v: 1,
            publicKeyPem: record.publicKeyPem,
            privateKey,
            createdAt: record.createdAt,
            expiresAt: record.createdAt + DEVICE_RSA_TTL_MS,
          }
        } catch {
          // 损坏 / 公私钥不匹配（或该后端无法导入）→ 按损坏清槽，下面由 SDK 重新生成。
          await clearStored()
          return null
        }
      }

      if (memoryFallback !== null) {
        try {
          const privateKey = await runtime.importDevicePrivateKey(memoryFallback.privateKeyPem)
          await runtime.selfTestDeviceKey(memoryFallback.publicKeyPem, privateKey)
          privateKeyPemByHandle.set(privateKey as unknown as object, memoryFallback.privateKeyPem)
          return {
            v: 1,
            publicKeyPem: memoryFallback.publicKeyPem,
            privateKey,
            createdAt: memoryFallback.createdAt,
            expiresAt: memoryFallback.createdAt + DEVICE_RSA_TTL_MS,
          }
        } catch {
          memoryFallback = null
          return null
        }
      }
      return null
    },

    async createIfAbsent(candidate) {
      const privateKeyPem = privateKeyPemByHandle.get(candidate.privateKey as unknown as object)
      if (privateKeyPem === undefined) {
        throw new Error(
          '[mobile-app] device RSA private key handle cannot be exported for persistence',
        )
      }
      const record: StoredDeviceRsaRecord = {
        v: 1,
        publicKeyPem: candidate.publicKeyPem,
        privateKeyPem,
        createdAt: candidate.createdAt,
      }
      const persisted = store.setDeviceRsaKey(serializeStoredDeviceRsaRecord(record))
      try {
        await store.flush()
      } catch {
        // 存储 flush 约定不 reject；防御性吞掉，按未持久化处理（仍可本次会话使用）。
      }
      memoryFallback = persisted ? null : { ...record }
      return candidate
    },

    async remove() {
      await clearStored()
    },
  }

  const keyCrypto: DeviceKeyCryptoPort<RsaPrivateKeyHandle> = {
    async generateKeyPair() {
      // 生成 PKCS#8 PEM → 立即重新导入为非可导出句柄 → OAEP 自检（仍走同一选定后端，不降级）。
      const pair = await runtime.generateDeviceKeyPair()
      const privateKey = await runtime.importDevicePrivateKey(pair.privateKeyPem)
      await runtime.selfTestDeviceKey(pair.publicKeyPem, privateKey)
      privateKeyPemByHandle.set(privateKey as unknown as object, pair.privateKeyPem)
      return { publicKeyPem: pair.publicKeyPem, privateKey }
    },
    async decryptChallenge(privateKey, challengeBase64) {
      return await runtime.decryptChallenge(challengeBase64, privateKey)
    },
    async decryptResponseField(encoded, privateKey) {
      return await runtime.openV1ResponseField(encoded, privateKey)
    },
  }

  return { keyStore, keyCrypto }
}
