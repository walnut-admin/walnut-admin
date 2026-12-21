import type {
  SessionKeyStorePort,
  SessionKeyStoreWriteResult,
  StoredSessionKey,
} from '@walnut/session-key-sdk'
import type { IDBPDatabase } from 'idb'
import { getVaultDatabase, VAULT_STORE_NAME } from '../idb'

/**
 * Web 会话 P-256 私钥 non-extractable 句柄槽（Round12 v3 / ADR 0055）：同 `vault/keyStore`
 * 但独立 key `session-key-v1:<sid>`，不覆盖设备 RSA、不升 DB version。
 * `material` 是 WebCrypto `extractable:false` 的 `CryptoKey`（IDB 结构化克隆只传句柄，不导出、
 * 不序列化、不进日志）。多标签：`saveIfAbsent` / `replace` 在单个 readwrite 事务内二次检查
 *（CAS），Web Locks 串行在 manager；损坏记录原样返回（SDK 判 `key-lost`，不静默覆盖）。
 */

/** 槽位 key 前缀：`session-key-v1:<sid>`（sid = 32 位小写 hex）。 */
export const SESSION_KEY_STORAGE_PREFIX = 'session-key-v1:'
/** 槽位 schema 版本（与 `StoredSessionKey.v` 对齐；只做前缀隔离，不嵌记录里）。 */
export const SESSION_KEY_STORE_VERSION = 1

function storageKeyOf(sid: string): string {
  return `${SESSION_KEY_STORAGE_PREFIX}${sid}`
}

function sidOfKey(key: IDBValidKey): string | null {
  if (typeof key !== 'string' || !key.startsWith(SESSION_KEY_STORAGE_PREFIX)) return null
  return key.slice(SESSION_KEY_STORAGE_PREFIX.length)
}

/** 在 fake IDB 之外的真实 IDB `getAllKeys` 的窄类型。 */
interface VaultDbLike {
  getAllKeys?: (storeName: string) => Promise<IDBValidKey[]>
}

/**
 * 用给定 IDB 连接构造 `SessionKeyStorePort`（测试注入 fake；生产走 `getSessionKeyStore()`）。
 * 不校验记录内容：损坏记录原样返回，让 manager 的 `validateStoredSessionKey` 判 `key-lost`。
 */
export function createIdbSessionKeyStore(db: IDBPDatabase): SessionKeyStorePort {
  return {
    async load(sid: string): Promise<StoredSessionKey | null> {
      const raw = await db.get(VAULT_STORE_NAME, storageKeyOf(sid))
      return (raw as StoredSessionKey | undefined) ?? null
    },

    async saveIfAbsent(record: StoredSessionKey): Promise<SessionKeyStoreWriteResult> {
      const key = storageKeyOf(record.sid)
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite')
      try {
        const existing = (await tx.store.get(key)) as StoredSessionKey | undefined
        if (existing !== undefined) {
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

    async replace(expectedKid: string, next: StoredSessionKey): Promise<boolean> {
      const key = storageKeyOf(next.sid)
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite')
      try {
        const existing = (await tx.store.get(key)) as StoredSessionKey | undefined
        // 损坏记录没有可用 kid → CAS 失败（manager 会按 key-lost / 重新对账处理）。
        if (existing === undefined || existing?.kid !== expectedKid) {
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

    async delete(sid: string): Promise<void> {
      await db.delete(VAULT_STORE_NAME, storageKeyOf(sid))
    },

    async listSids(): Promise<string[]> {
      const reader = db as unknown as VaultDbLike
      if (typeof reader.getAllKeys !== 'function') return []
      const keys = await reader.getAllKeys(VAULT_STORE_NAME)
      const sids: string[] = []
      for (const key of keys) {
        const sid = sidOfKey(key)
        if (sid !== null && sid !== '') sids.push(sid)
      }
      return sids
    },
  }
}

/** 单例 store（默认共享 `vault` IDB 连接）。 */
let defaultStore: Promise<SessionKeyStorePort> | null = null

export function getSessionKeyStore(): Promise<SessionKeyStorePort> {
  defaultStore ??= getVaultDatabase()
    .then((db) => createIdbSessionKeyStore(db))
    .catch((error: unknown) => {
      defaultStore = null
      throw error
    })
  return defaultStore
}
