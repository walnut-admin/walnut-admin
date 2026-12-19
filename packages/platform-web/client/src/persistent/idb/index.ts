import type { KeyringState } from '@walnut/storage-sdk'
import type { IDBPDatabase } from 'idb'
import type {
  WebLockRunner,
  WebRotateResult,
  WebStorageVault,
  WebVaultKeyringPort,
} from '../storage-vault/web'
import { openDB } from 'idb'
import { openWebStorageVault } from '../storage-vault/web'

/**
 * Web vault 持久化接缝（IDB `vault/keyStore`）：`vault-keyring-v2` = keyring state
 * （CryptoKey handles + currentKid/revision/nextGeneration；新装由 crypto-sdk 以
 * `extractable:false` 生成）；旧 `aes-gcm-master` 仅作迁移只读来源，成功后删除。
 * 旧 `base64(iv|ct|tag)` 值由 Web 端 `storage-vault` adapter 迁成 v2（AAD 绑定 ns/key/kid/版本/exp），
 * 失败保留旧 key 双读。多标签：`createIdbKeyringPort` 在单 readwrite 事务内二次 get +
 * 条件 put（`createIfAbsent` / `replace` CAS），Web Locks（若存在）再串起初始化/轮换/迁移。
 * Web adapter / 迁移状态机在 `../storage-vault`（platform-web 适配层）；storage-sdk 只保留
 * 记录 v2 / AAD / keyring / SecureVault 核心。下方 admin 业务常量属端配置，不进入 SDK。
 */

export const VAULT_DB_NAME = 'vault'
export const VAULT_STORE_NAME = 'keyStore'
export const VAULT_KEYRING_KEY = 'vault-keyring-v2'
export const LEGACY_MASTER_KEY_ID = 'aes-gcm-master'

/** AAD 命名空间：绑定所有 `enhancedAesGcmLocalStorage` 记录。 */
export const ENHANCED_STORAGE_NAMESPACE = 'walnut-admin.local-storage'

/**
 * 旧 `enhancedAesGcmLocalStorage(true)` 写过的全部 localStorage key（加密值 → 需迁移）。
 * 新增加密持久字段时必须同步这里；其它 key 一律不读不删。
 */
export const LEGACY_ENCRYPTED_STORAGE_KEYS = [
  'WA__RSA_PUBLIC_KEY',
  'WA__RSA_PRIVATE_KEY',
  'WA__REMEMBER',
] as const

let dbPromise: Promise<IDBPDatabase> | null = null
let vaultPromise: Promise<WebStorageVault> | null = null

function getDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(VAULT_DB_NAME, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(VAULT_STORE_NAME)) {
          db.createObjectStore(VAULT_STORE_NAME)
        }
      },
    }).catch((error: unknown) => {
      // 失败的 open 不缓存：下一次启动/重试可再尝试。
      dbPromise = null
      throw error
    })
  }
  return dbPromise
}

/**
 * 共享的 `vault` IDB 连接（供持久化 non-extractable CryptoKey 句柄的槽位使用）。
 * 不改变 DB version / object store：设备 RSA 密钥对记录是 `keyStore` 里的新 key
 * （`rsa-key-pair-v2`），避免旧标签仍打开 v1 时 versionchange 阻塞升级。
 */
export async function getVaultDatabase(): Promise<IDBPDatabase> {
  return await getDb()
}

/**
 * IndexedDB 上的 `WebVaultKeyringPort`。所有读改写都在一个 readwrite 事务内二次检查，
 * 因此「两标签同时首启 / 同时 rotate」只有一个候选能落库（另一个按 CAS 失败重读）。
 */
export function createIdbKeyringPort(db: IDBPDatabase): WebVaultKeyringPort {
  return {
    async load() {
      const stored = await db.get(VAULT_STORE_NAME, VAULT_KEYRING_KEY)
      return (stored ?? null) as KeyringState | null
    },

    async createIfAbsent(candidate) {
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite')
      try {
        const existing = (await tx.store.get(VAULT_KEYRING_KEY)) as KeyringState | undefined
        if (existing) {
          await tx.done
          return existing
        }
        await tx.store.put(candidate, VAULT_KEYRING_KEY)
        await tx.done
        return candidate
      } catch (error) {
        await tx.done.catch(() => undefined)
        throw error
      }
    },

    async replace(expectedRevision, next) {
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite')
      try {
        const existing = (await tx.store.get(VAULT_KEYRING_KEY)) as KeyringState | undefined
        if (!existing || existing.revision !== expectedRevision) {
          await tx.done
          return false
        }
        await tx.store.put(next, VAULT_KEYRING_KEY)
        await tx.done
        return true
      } catch (error) {
        await tx.done.catch(() => undefined)
        throw error
      }
    },

    async loadLegacyKey() {
      const key = await db.get(VAULT_STORE_NAME, LEGACY_MASTER_KEY_ID)
      return (key ?? null) as CryptoKey | null
    },

    async deleteLegacyKey() {
      await db.delete(VAULT_STORE_NAME, LEGACY_MASTER_KEY_ID)
    },
  }
}

function getCrossTabLock(): WebLockRunner | undefined {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  if (!locks || typeof locks.request !== 'function') return undefined
  return (name, run) => locks.request(name, () => run())
}

export interface CreateStorageVaultOptions {
  /** 注入候选根密钥工厂（测试用；默认 crypto-sdk non-extractable 生成）。 */
  generateKey?: () => Promise<CryptoKey>
  /** 跨标签互斥（默认 `navigator.locks`；不存在时退化为进程内队列）。 */
  lock?: WebLockRunner
  now?: () => number
}

/**
 * 用给定 IDB 连接打开 Web storage vault（初始化 keyring + 迁移旧值）。
 * `getStorageVault()` 的单例即调用本函数；测试可注入 fake IDB 连接。
 */
export function createStorageVault(
  db: IDBPDatabase,
  options: CreateStorageVaultOptions = {},
): Promise<WebStorageVault> {
  return openWebStorageVault({
    namespace: ENHANCED_STORAGE_NAMESPACE,
    storage: localStorage,
    keyringPort: createIdbKeyringPort(db),
    legacyKeys: LEGACY_ENCRYPTED_STORAGE_KEYS,
    lock: options.lock ?? getCrossTabLock(),
    ...(options.generateKey ? { generateKey: options.generateKey } : {}),
    ...(options.now ? { now: options.now } : {}),
  })
}

/** 进程内单例：`enhancedAesGcmLocalStorage` / `getStorageIdbKey` 共用同一 vault。 */
export function getStorageVault(): Promise<WebStorageVault> {
  if (!vaultPromise) {
    vaultPromise = (async () => {
      const db = await getDb()
      return createStorageVault(db)
    })().catch((error: unknown) => {
      vaultPromise = null
      throw error
    })
  }
  return vaultPromise
}

/**
 * 兼容导出：返回当前 vault 根密钥（CryptoKey handle；新安装为 non-extractable）。
 * 新代码应直接用 `getStorageVault()`；本函数不再创建旧的 `aes-gcm-master`。
 */
export async function getStorageIdbKey(): Promise<CryptoKey> {
  const vault = await getStorageVault()
  await vault.keyring.refresh()
  return vault.keyring.currentKey()
}

/**
 * Production rotation entry (manual/maintenance hook): rotate the vault root key,
 * re-encrypt all records, then retire old generations by default. Safe to call
 * from an explicit "rotate now" action; not wired into startup automatically.
 * A failed re-encrypt aborts before retiring old keys (dual read / retry kept).
 */
export async function rotateStorageVault(
  options: { retireOldKeys?: boolean } = {},
): Promise<WebRotateResult> {
  const vault = await getStorageVault()
  return vault.rotate({ retireOldKeys: options.retireOldKeys ?? true })
}

/**
 * Drop the singleton's in-memory key handles (raw keys / CryptoKey references)
 * and reset the cached vault promise; the next `getStorageVault()` re-opens
 * from IDB. Intended for explicit logout/reset paths. Web `CryptoKey` handles
 * are non-extractable, so dropping references + GC is the zeroization boundary.
 */
export async function closeStorageVault(): Promise<void> {
  const pending = vaultPromise
  vaultPromise = null
  if (pending === null) return
  try {
    const vault = await pending
    vault.close()
  } catch {
    // A failed open has nothing to close; the reset promise allows retry.
  }
}
