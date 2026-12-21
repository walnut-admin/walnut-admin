import type { IDBPDatabase } from 'idb'
import type { StoredPreAuthKeyRecord } from './record'
import { getVaultDatabase, VAULT_STORE_NAME } from '../idb'
import { PREAUTH_KEY_STORAGE_PREFIX } from './record'

export {
  isValidStoredPreAuthKeyRecord,
  PREAUTH_KEY_ALG,
  PREAUTH_KEY_STORAGE_PREFIX,
  PREAUTH_KEY_TTL_MS,
  PREAUTH_KEY_VERSION,
} from './record'
export type { StoredPreAuthKeyRecord } from './record'

/**
 * Web 设备级 pre-auth P-256 私钥 non-extractable 槽（Round12 pre-auth B2 / `v3-pre`）。
 * 同 `vault/keyStore` 但独立 key `preauth-p256-v1:<deviceId>`，**不**与设备 RSA（`rsa-key-pair-v2`）
 * 或会话 `sk1`（`session-key-v1:*`）共用槽 / 生命周期；登出保留，R2-B reset / RSA 换钥 / deviceId
 * 重建时清或换。`material` 是不可导出私钥句柄（IDB 只克隆句柄，不导出、不序列化、不进日志）。
 * 多标签：`saveIfAbsent` / `replace` 单事务 CAS，Web Locks 由 admin `preauth-key.ts` 串行。
 * 损坏记录原样返回，由调用方判 `missing` 并重新生成。
 */

function storageKeyOf(deviceId: string): string {
  return `${PREAUTH_KEY_STORAGE_PREFIX}${deviceId}`
}

interface VaultDbLike {
  getAllKeys?: (storeName: string) => Promise<IDBValidKey[]>
}

/**
 * 设备级 pre-auth key 槽（一 deviceId 一条记录）。
 * `load` 返回原始未知值（损坏记录原样返回）；`saveIfAbsent` / `replace` 为单事务 CAS。
 */
export interface PreAuthKeyStore {
  load: (deviceId: string) => Promise<unknown>
  saveIfAbsent: (record: StoredPreAuthKeyRecord) => Promise<{ record: unknown; created: boolean }>
  replace: (expectedKid: string, next: StoredPreAuthKeyRecord) => Promise<boolean>
  delete: (deviceId: string) => Promise<void>
  listDeviceIds: () => Promise<string[]>
  deleteAllExcept: (keepDeviceId: string | null) => Promise<void>
}

export function createIdbPreAuthKeyStore(db: IDBPDatabase): PreAuthKeyStore {
  return {
    async load(deviceId: string): Promise<unknown> {
      const raw = await db.get(VAULT_STORE_NAME, storageKeyOf(deviceId))
      return raw ?? null
    },

    async saveIfAbsent(record: StoredPreAuthKeyRecord) {
      const key = storageKeyOf(record.deviceId)
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite')
      try {
        const existing = await tx.store.get(key)
        if (existing !== undefined && existing !== null) {
          await tx.done
          return { record: existing, created: false }
        }
        await tx.store.put(record, key)
        await tx.done
        return { record, created: true }
      } catch (error) {
        await tx.done.catch(() => undefined)
        throw error
      }
    },

    async replace(expectedKid: string, next: StoredPreAuthKeyRecord): Promise<boolean> {
      const key = storageKeyOf(next.deviceId)
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite')
      try {
        const existing = (await tx.store.get(key)) as { kid?: unknown } | undefined
        if (existing === undefined || existing === null || existing.kid !== expectedKid) {
          await tx.done
          return false
        }
        await tx.store.put(next, key)
        await tx.done
        return true
      } catch (error) {
        await tx.done.catch(() => undefined)
        throw error
      }
    },

    async delete(deviceId: string): Promise<void> {
      await db.delete(VAULT_STORE_NAME, storageKeyOf(deviceId))
    },

    async listDeviceIds(): Promise<string[]> {
      const reader = db as unknown as VaultDbLike
      if (typeof reader.getAllKeys !== 'function') return []
      const keys = await reader.getAllKeys(VAULT_STORE_NAME)
      const deviceIds: string[] = []
      for (const key of keys) {
        if (typeof key !== 'string' || !key.startsWith(PREAUTH_KEY_STORAGE_PREFIX)) continue
        const deviceId = key.slice(PREAUTH_KEY_STORAGE_PREFIX.length)
        if (deviceId !== '') deviceIds.push(deviceId)
      }
      return deviceIds
    },

    async deleteAllExcept(keepDeviceId: string | null): Promise<void> {
      const deviceIds = await this.listDeviceIds()
      for (const deviceId of deviceIds) {
        if (deviceId === keepDeviceId) continue
        await db.delete(VAULT_STORE_NAME, storageKeyOf(deviceId))
      }
    },
  }
}

let defaultStore: Promise<PreAuthKeyStore> | null = null

export function getPreAuthKeyStore(): Promise<PreAuthKeyStore> {
  defaultStore ??= getVaultDatabase()
    .then((db) => createIdbPreAuthKeyStore(db))
    .catch((error: unknown) => {
      defaultStore = null
      throw error
    })
  return defaultStore
}
