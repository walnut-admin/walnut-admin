import type { IDBPDatabase } from 'idb'
import { openDB } from 'idb'
import { generateAes256Key } from '../../browser/crypto/shared'

const DB_NAME = 'vault'
const STORE = 'keyStore'
const KEY_ID = 'aes-gcm-master'

let dbPromise: Promise<IDBPDatabase> | null = null

function getDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE)
        }
      },
    })
  }
  return dbPromise
}

/**
 * 读取或创建 vault 主密钥；`get → generate → put` 的多标签竞态用「单个 readwrite
 * 事务内二次 get + 条件 put」消除（IDB 保证同 scope 写事务串行；候选 key 在事务外
 * 生成，避免事务因 await 非 IDB 任务失活）。已有 key 只读返回、不覆盖；写入失败
 * 直接上抛，不返回未落库的候选。存储 store/key/格式与版本均不变。
 */
export async function getOrCreateStorageIdbKey(
  db: IDBPDatabase,
  generateKey: () => Promise<CryptoKey> = generateAes256Key,
): Promise<CryptoKey> {
  // 快速路径：key 已存在（绝大多数读写）—— 只读，不开写事务，不生成候选。
  const existing = (await db.get(STORE, KEY_ID)) as CryptoKey | undefined
  if (existing) return existing

  // 库里没有：先准备候选，再在单个 readwrite 事务里二次检查 + 条件写入。
  const candidate = await generateKey()

  const tx = db.transaction(STORE, 'readwrite')
  try {
    const stored = (await tx.store.get(KEY_ID)) as CryptoKey | undefined

    if (stored) {
      // 另一个标签 / 并发调用已先写入：以它为准，绝不覆盖（丢弃本次候选）。
      await tx.done
      return stored
    }

    await tx.store.put(candidate, KEY_ID)
    await tx.done
    return candidate
  } catch (error) {
    // 消费 tx.done 的拒绝（避免未处理拒绝），原错误继续上抛；不会返回未落库的候选。
    await tx.done.catch(() => undefined)
    throw error
  }
}

export async function getStorageIdbKey(): Promise<CryptoKey> {
  return getOrCreateStorageIdbKey(await getDb())
}
