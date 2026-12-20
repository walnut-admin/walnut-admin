import type {
  SessionKeyStorePort,
  SessionKeyStoreWriteResult,
  StoredSessionKey,
} from '@walnut/session-key-sdk'
import type { KeyValueStorage } from '@/session/storage'
import { SESSION_STORAGE_KEYS } from '@/session/session'

/**
 * mobile-app 的 session-key SDK 本地记录存储适配（ADR 0055）：
 * - webcrypto：整条记录（含 non-extractable CryptoKey 句柄）走 IndexedDB 结构化克隆；
 *   `saveIfAbsent` / `replace` 在单个 readwrite 事务内读→判→写（CAS）。
 * - pure-js：`material` 是 JWK 封套，整条 JSON 写 App 的 Keystore 加密安全存储
 *   （`WALNUT_MOBILE_APP_SESSION_KEYS`，与设备 RSA 槽分键隔离；不落 localStorage 明文）。
 * - 损坏记录返回形态非法占位（SDK 判 `key-lost` 必须重登），不当「无记录」重新生成。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

export const MOBILE_SESSION_KEY_DB_NAME = 'walnut-mobile-session-keys'
export const MOBILE_SESSION_KEY_DB_VERSION = 1
export const MOBILE_SESSION_KEY_STORE_NAME = 'session_keys'
/** pure-js 记录封存槽（Keystore AES-GCM 保护；与设备 RSA / SESSION / EXPORT_KEY 分键）。 */
export const MOBILE_SESSION_KEY_STORAGE_KEY = SESSION_STORAGE_KEYS.SESSION_KEYS
/** 探测用临时库名（不触碰真实记录库）。 */
export const MOBILE_SESSION_KEY_PROBE_DB_NAME = 'walnut-mobile-session-keys-probe'

const DEFAULT_IDB_TIMEOUT_MS = 8_000
const PROBE_RECORD_SID = '__walnut_session_key_probe__'
let probeSequence = 0

/** 解析失败 / 形态损坏的占位记录：kid 为空 → SDK 校验失败 → `key-lost`（不自动换新 key）。 */
export function corruptedSessionKeyRecord(sid: string): StoredSessionKey {
  return {
    v: 1,
    sid,
    kid: '',
    alg: 'ES256',
    spki: '',
    fp: '',
    createdAt: 0,
    expiresAt: 0,
    material: null,
  }
}

export function resolveIndexedDbFactory(explicit?: IDBFactory | null): IDBFactory | null {
  if (explicit !== undefined) return explicit
  try {
    const candidate = (globalThis as { indexedDB?: IDBFactory | null }).indexedDB
    return candidate ?? null
  } catch {
    return null
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`[mobile-app] session-key store timeout: ${label}`))
    }, timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/* -------------------------------------------------------------------------- */
/* IndexedDB（webcrypto 模式）                                                  */
/* -------------------------------------------------------------------------- */

export interface IndexedDbSessionKeyStoreOptions {
  /** 单测注入 fake；缺省 `globalThis.indexedDB`。 */
  factory?: IDBFactory | null
  dbName?: string
  storeName?: string
  /** 单次打开 / 事务超时（毫秒）；缺省 8s。 */
  timeoutMs?: number
}

export interface IndexedDbSessionKeyStore extends SessionKeyStorePort {
  /** 关闭已打开连接（单测 / 重载模拟）；下次操作会重新打开。 */
  close: () => void
}

function openDatabase(
  factory: IDBFactory,
  dbName: string,
  storeName: string,
): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest
    try {
      request = factory.open(dbName, MOBILE_SESSION_KEY_DB_VERSION)
    } catch (error) {
      reject(error)
      return
    }
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(storeName)) {
        database.createObjectStore(storeName, { keyPath: 'sid' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('indexeddb open failed'))
    request.onblocked = () => reject(new Error('indexeddb open blocked'))
  })
}

/** 在单事务里读一条记录（不存在 → undefined）。 */
function readRecordInTx(database: IDBDatabase, storeName: string, sid: string): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    let transaction: IDBTransaction
    try {
      transaction = database.transaction(storeName, 'readonly')
    } catch (error) {
      reject(error)
      return
    }
    const request = transaction.objectStore(storeName).get(sid)
    let value: unknown
    request.onsuccess = () => {
      value = request.result
    }
    request.onerror = () => reject(request.error ?? new Error('indexeddb get failed'))
    transaction.oncomplete = () => resolve(value)
    transaction.onerror = () => reject(transaction.error ?? new Error('indexeddb read failed'))
    transaction.onabort = () => reject(transaction.error ?? new Error('indexeddb read aborted'))
  })
}

export function createIndexedDbSessionKeyStore(
  options: IndexedDbSessionKeyStoreOptions = {},
): IndexedDbSessionKeyStore {
  const factory = resolveIndexedDbFactory(options.factory)
  const dbName = options.dbName ?? MOBILE_SESSION_KEY_DB_NAME
  const storeName = options.storeName ?? MOBILE_SESSION_KEY_STORE_NAME
  const timeoutMs = options.timeoutMs ?? DEFAULT_IDB_TIMEOUT_MS
  let databasePromise: Promise<IDBDatabase> | null = null

  function database(): Promise<IDBDatabase> {
    if (factory === null) {
      return Promise.reject(new Error('[mobile-app] IndexedDB is unavailable'))
    }
    if (databasePromise === null) {
      const opening = withTimeout(openDatabase(factory, dbName, storeName), timeoutMs, 'open')
      databasePromise = opening.catch((error: unknown) => {
        if (databasePromise === opening) databasePromise = null
        throw error
      })
    }
    return databasePromise
  }

  function run<T>(label: string, task: (database: IDBDatabase) => Promise<T>): Promise<T> {
    return database().then((database) => withTimeout(task(database), timeoutMs, label))
  }

  return {
    load: (sid) =>
      run('load', async (database) => {
        const value = await readRecordInTx(database, storeName, sid)
        return value === undefined ? null : (value as StoredSessionKey)
      }),

    saveIfAbsent: (record) =>
      run('saveIfAbsent', (database) => {
        return new Promise<SessionKeyStoreWriteResult>((resolve, reject) => {
          let transaction: IDBTransaction
          try {
            transaction = database.transaction(storeName, 'readwrite')
          } catch (error) {
            reject(error)
            return
          }
          const store = transaction.objectStore(storeName)
          let adopted: StoredSessionKey = record
          let created = false
          const read = store.get(record.sid)
          read.onsuccess = () => {
            const existing = read.result as StoredSessionKey | undefined
            if (existing !== undefined) {
              adopted = existing
              created = false
              return
            }
            adopted = record
            created = true
            store.put(record)
          }
          read.onerror = () => reject(read.error ?? new Error('indexeddb get failed'))
          transaction.oncomplete = () => resolve({ record: adopted, created })
          transaction.onerror = () =>
            reject(transaction.error ?? new Error('indexeddb write failed'))
          transaction.onabort = () =>
            reject(transaction.error ?? new Error('indexeddb write aborted'))
        })
      }),

    replace: (expectedKid, next) =>
      run('replace', (database) => {
        return new Promise<boolean>((resolve, reject) => {
          let transaction: IDBTransaction
          try {
            transaction = database.transaction(storeName, 'readwrite')
          } catch (error) {
            reject(error)
            return
          }
          const store = transaction.objectStore(storeName)
          let replaced = false
          const read = store.get(next.sid)
          read.onsuccess = () => {
            const existing = read.result as StoredSessionKey | undefined
            if (existing === undefined || existing.kid !== expectedKid) {
              replaced = false
              return
            }
            replaced = true
            store.put(next)
          }
          read.onerror = () => reject(read.error ?? new Error('indexeddb get failed'))
          transaction.oncomplete = () => resolve(replaced)
          transaction.onerror = () =>
            reject(transaction.error ?? new Error('indexeddb write failed'))
          transaction.onabort = () =>
            reject(transaction.error ?? new Error('indexeddb write aborted'))
        })
      }),

    delete: (sid) =>
      run('delete', (database) => {
        return new Promise<void>((resolve, reject) => {
          let transaction: IDBTransaction
          try {
            transaction = database.transaction(storeName, 'readwrite')
          } catch (error) {
            reject(error)
            return
          }
          transaction.objectStore(storeName).delete(sid)
          transaction.oncomplete = () => resolve()
          transaction.onerror = () =>
            reject(transaction.error ?? new Error('indexeddb delete failed'))
          transaction.onabort = () =>
            reject(transaction.error ?? new Error('indexeddb delete aborted'))
        })
      }),

    listSids: () =>
      run('listSids', (database) => {
        return new Promise<string[]>((resolve, reject) => {
          let transaction: IDBTransaction
          try {
            transaction = database.transaction(storeName, 'readonly')
          } catch (error) {
            reject(error)
            return
          }
          const request = transaction.objectStore(storeName).getAllKeys()
          let keys: IDBValidKey[] = []
          request.onsuccess = () => {
            keys = request.result
          }
          request.onerror = () => reject(request.error ?? new Error('indexeddb keys failed'))
          transaction.oncomplete = () =>
            resolve(keys.filter((key): key is string => typeof key === 'string'))
          transaction.onerror = () =>
            reject(transaction.error ?? new Error('indexeddb keys failed'))
          transaction.onabort = () =>
            reject(transaction.error ?? new Error('indexeddb keys aborted'))
        })
      }),

    close: () => {
      const opening = databasePromise
      databasePromise = null
      if (opening !== null) {
        void opening.then(
          (database) => database.close(),
          () => undefined,
        )
      }
    },
  }
}

/**
 * 真写读删探针：确认 IndexedDB 在这个 WebView 里不仅「存在」而且可用（配额 / 私密模式 /
 * 损坏 profile 都可能 open 成功但事务失败）。失败 → 调用方退回 pure-js + 加密存储。
 */
export async function probeIndexedDbSessionKeyStore(
  options: IndexedDbSessionKeyStoreOptions = {},
): Promise<boolean> {
  const factory = resolveIndexedDbFactory(options.factory)
  if (factory === null) return false
  const dbName = options.dbName ?? MOBILE_SESSION_KEY_PROBE_DB_NAME
  const storeName = options.storeName ?? MOBILE_SESSION_KEY_STORE_NAME
  const timeoutMs = options.timeoutMs ?? 3_000
  const token = `probe-${Date.now()}-${++probeSequence}`

  try {
    const database = await withTimeout(
      openDatabase(factory, dbName, storeName),
      timeoutMs,
      'probe-open',
    )
    try {
      await withTimeout(
        new Promise<void>((resolve, reject) => {
          const transaction = database.transaction(storeName, 'readwrite')
          transaction.objectStore(storeName).put({ sid: PROBE_RECORD_SID, token })
          transaction.oncomplete = () => resolve()
          transaction.onerror = () =>
            reject(transaction.error ?? new Error('indexeddb probe write failed'))
          transaction.onabort = () =>
            reject(transaction.error ?? new Error('indexeddb probe write aborted'))
        }),
        timeoutMs,
        'probe-write',
      )
      const value = await withTimeout(
        readRecordInTx(database, storeName, PROBE_RECORD_SID),
        timeoutMs,
        'probe-read',
      )
      if ((value as { token?: unknown } | undefined)?.token !== token) return false
      await withTimeout(
        new Promise<void>((resolve, reject) => {
          const transaction = database.transaction(storeName, 'readwrite')
          transaction.objectStore(storeName).delete(PROBE_RECORD_SID)
          transaction.oncomplete = () => resolve()
          transaction.onerror = () =>
            reject(transaction.error ?? new Error('indexeddb probe delete failed'))
          transaction.onabort = () =>
            reject(transaction.error ?? new Error('indexeddb probe delete aborted'))
        }),
        timeoutMs,
        'probe-delete',
      )
      return true
    } finally {
      database.close()
      try {
        factory.deleteDatabase(dbName)
      } catch {
        // 删探测库失败无碍（下一次探针仍复用同名库）；不阻塞降级选择。
      }
    }
  } catch {
    return false
  }
}

/* -------------------------------------------------------------------------- */
/* 加密安全存储（pure-js 模式）                                                 */
/* -------------------------------------------------------------------------- */

export interface EncryptedSessionKeyStoreOptions {
  /** App 的安全存储外观（`secureSessionStorage`；单测注入内存实现）。缺省内存（不落盘）。 */
  storage: KeyValueStorage
  /** 存储槽键；缺省 `WALNUT_MOBILE_APP_SESSION_KEYS`。 */
  storageKey?: string
}

interface EncryptedRecordsEnvelope {
  v: 1
  records: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseEnvelope(raw: string | null): EncryptedRecordsEnvelope | null {
  if (raw === null || raw === '') return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || parsed.v !== 1 || !isRecord(parsed.records)) return null
    return { v: 1, records: { ...parsed.records } }
  } catch {
    return null
  }
}

/**
 * pure-js 记录存储：整张 `sid → StoredSessionKey` 映射以 JSON 写 App 安全存储。
 * 读取在 hydrate 后是同步缓存（`KeyValueStorage.getItem`）；写入后 `await storage.flush()`。
 */
export function createEncryptedSessionKeyStore(
  options: EncryptedSessionKeyStoreOptions,
): SessionKeyStorePort {
  const storage = options.storage
  const storageKey = options.storageKey ?? MOBILE_SESSION_KEY_STORAGE_KEY
  /** 本次进程内已确认损坏的原始值（读不到 map 时仍可按 sid 判丢钥）。 */
  let lastCorrupt = false

  function readEnvelope(): EncryptedRecordsEnvelope | null {
    const raw = storage.getItem(storageKey)
    if (raw === null || raw === '') {
      lastCorrupt = false
      return null
    }
    const parsed = parseEnvelope(raw)
    lastCorrupt = parsed === null
    return parsed
  }

  async function writeEnvelope(envelope: EncryptedRecordsEnvelope): Promise<void> {
    const written = storage.setItem(storageKey, JSON.stringify(envelope))
    if (written === false) {
      // 安全存储未就绪 / 写失败：交给上层（SDK → store-unavailable），不假装成功。
      throw new Error('[mobile-app] session-key secure store is not writable')
    }
    await storage.flush?.()
  }

  return {
    async load(sid) {
      const envelope = readEnvelope()
      if (envelope === null) {
        return lastCorrupt ? corruptedSessionKeyRecord(sid) : null
      }
      const entry = envelope.records[sid]
      if (entry === undefined) return null
      return isRecord(entry)
        ? (entry as unknown as StoredSessionKey)
        : corruptedSessionKeyRecord(sid)
    },

    async saveIfAbsent(record) {
      const envelope = readEnvelope()
      const existing = envelope?.records[record.sid]
      if (envelope !== null && existing !== undefined) {
        const winner = isRecord(existing)
          ? (existing as unknown as StoredSessionKey)
          : corruptedSessionKeyRecord(record.sid)
        return { record: winner, created: false }
      }
      const next: EncryptedRecordsEnvelope = {
        v: 1,
        records: { ...(envelope?.records ?? {}), [record.sid]: record },
      }
      await writeEnvelope(next)
      return { record, created: true }
    },

    async replace(expectedKid, next) {
      const envelope = readEnvelope()
      if (envelope === null) return false
      const existing = envelope.records[next.sid]
      if (!isRecord(existing) || existing.kid !== expectedKid) return false
      await writeEnvelope({
        v: 1,
        records: { ...envelope.records, [next.sid]: next },
      })
      return true
    },

    async delete(sid) {
      const envelope = readEnvelope()
      if (envelope === null || envelope.records[sid] === undefined) return
      const records = { ...envelope.records }
      delete records[sid]
      await writeEnvelope({ v: 1, records })
    },

    async listSids() {
      const envelope = readEnvelope()
      return envelope === null ? [] : Object.keys(envelope.records)
    },
  }
}
