import type { IDBPDatabase } from 'idb'
import { describe, expect, it, vi } from 'vitest'
import { getOrCreateStorageIdbKey } from './index'

/**
 * Web vault 主密钥初始化的多标签竞态回归（无需 fake-indexeddb / 真实浏览器）。
 *
 * 修复前 `get → generateKey → put` 无锁：两个标签同时首启会各生成候选并先后 put，
 * 后写者覆盖先写者，先写入标签的数据用另一把 key 解不开。fake 模拟两个标签
 * （独立连接共享存储）并按 IDB 规范串行 readwrite 事务；`generateKey` 用栅栏让
 * 两边都越过快速路径，稳定复现竞态窗口。退回旧写法本组必红。
 */

const KEY_ID = 'aes-gcm-master'

/** 仅用于身份比较的 key 替身（不参与任何真实加解密）。 */
function keyOf(id: string): CryptoKey {
  return { __id: id } as unknown as CryptoKey
}

interface IFakeVault {
  values: Map<string, unknown>
  writes: string[]
  readwriteTransactions: () => number
  /** 模拟一个标签页自己的 IDB 连接（与其它连接共享底层存储）。 */
  connect: () => IDBPDatabase
}

function createFakeVault(): IFakeVault {
  const values = new Map<string, unknown>()
  const writes: string[] = []
  let transactionCount = 0

  // 同 scope 的 readwrite 事务串行：后创建的事务等前一个 `done` 释放后才执行。
  let lockTail: Promise<void> = Promise.resolve()

  function connect(): IDBPDatabase {
    const connection = {
      // 快速路径 / 旧实现的单次读：readonly，无互斥。
      async get(_store: string, key: string) {
        return values.get(key)
      },
      // 旧实现无事务直接 put；保留它，使「退回旧写法」时并发用例能暴露覆盖。
      async put(_store: string, value: unknown, key: string) {
        values.set(key, value)
        writes.push(key)
      },
      transaction(_store: string, mode: string) {
        if (mode !== 'readwrite') throw new Error(`unexpected transaction mode: ${mode}`)
        transactionCount += 1

        const previous = lockTail
        let release!: () => void
        lockTail = new Promise<void>((resolve) => {
          release = resolve
        })

        let chain: Promise<unknown> = previous
        const enqueue = <T>(operation: () => T | Promise<T>): Promise<T> => {
          const result = chain.then(operation)
          // 失败也不能卡住后续事务；错误由 result 自己抛给调用方。
          chain = result.then(
            () => undefined,
            () => undefined,
          )
          return result
        }

        const store = {
          get: (key: string) => enqueue(() => values.get(key)),
          put: (value: unknown, key: string) =>
            enqueue(() => {
              values.set(key, value)
              writes.push(key)
            }),
        }

        return {
          store,
          get done() {
            return chain.then(() => {
              release()
            })
          },
        }
      },
    }

    return connection as unknown as IDBPDatabase
  }

  return {
    values,
    writes,
    readwriteTransactions: () => transactionCount,
    connect,
  }
}

/**
 * 候选 key 工厂：两个调用都进入后才同时放行，确保两个标签都已通过快速路径
 * 检查（都看到空库）后才继续到「二次检查 + 写入」阶段。
 */
function createGatedKeyFactory() {
  let calls = 0
  let releaseBoth!: () => void
  const bothRequested = new Promise<void>((resolve) => {
    releaseBoth = resolve
  })
  const candidates: CryptoKey[] = []

  const generateKey = vi.fn(async () => {
    calls += 1
    const candidate = keyOf(`candidate-${calls}`)
    candidates.push(candidate)
    if (calls === 2) releaseBoth()
    await bothRequested
    return candidate
  })

  return { generateKey, candidates }
}

describe('getOrCreateStorageIdbKey：多标签首启只产生一把主密钥', () => {
  it('两个标签并发首启 ⇒ 返回同一把 key，库里只有先提交的那把，后写者不覆盖', async () => {
    const vault = createFakeVault()
    const tabA = vault.connect()
    const tabB = vault.connect()
    const { generateKey, candidates } = createGatedKeyFactory()

    const [keyA, keyB] = await Promise.all([
      getOrCreateStorageIdbKey(tabA, generateKey),
      getOrCreateStorageIdbKey(tabB, generateKey),
    ])

    // 两个标签都先用自己预生成的候选尝试，但只有一个提交成功；双方都拿到它。
    expect(generateKey).toHaveBeenCalledTimes(2)
    expect(candidates).toHaveLength(2)
    expect(keyA).toBe(keyB)
    expect(vault.values.get(KEY_ID)).toBe(keyA)
    expect(vault.values.size).toBe(1)
    // 只写一次（覆盖只会发生在无事务二次检查的旧实现上）——后到者丢弃自己的候选。
    expect(vault.writes).toEqual([KEY_ID])
    expect(candidates.filter((candidate) => candidate === keyA)).toHaveLength(1)
    expect(vault.readwriteTransactions()).toBe(2)
  })

  it('首次启动（无并发）⇒ 生成并持久化唯一 key，第二次调用复用同一 key', async () => {
    const vault = createFakeVault()
    const generateKey = vi.fn(async () => keyOf('first-key'))

    const first = await getOrCreateStorageIdbKey(vault.connect(), generateKey)
    const second = await getOrCreateStorageIdbKey(vault.connect(), generateKey)

    expect(first).toBe(second)
    expect(generateKey).toHaveBeenCalledTimes(1)
    expect(vault.values.get(KEY_ID)).toBe(first)
    expect(vault.writes).toEqual([KEY_ID])
    expect(vault.readwriteTransactions()).toBe(1)
  })

  it('旧数据兼容：库里已有旧 key ⇒ 并发两个标签都原样返回它，不生成、不覆盖、不开写事务', async () => {
    const vault = createFakeVault()
    const legacyKey = keyOf('legacy-master-key')
    vault.values.set(KEY_ID, legacyKey)
    const generateKey = vi.fn(async () => keyOf('must-not-be-used'))

    const [keyA, keyB] = await Promise.all([
      getOrCreateStorageIdbKey(vault.connect(), generateKey),
      getOrCreateStorageIdbKey(vault.connect(), generateKey),
    ])

    expect(keyA).toBe(legacyKey)
    expect(keyB).toBe(legacyKey)
    expect(generateKey).not.toHaveBeenCalled()
    expect(vault.values.get(KEY_ID)).toBe(legacyKey)
    expect(vault.writes).toEqual([])
    expect(vault.readwriteTransactions()).toBe(0)
  })

  it('候选已生成但写入失败 ⇒ reject，不把未落库的候选当主密钥返回', async () => {
    const candidate = keyOf('orphan-candidate')
    const quotaError = new Error('QuotaExceededError')
    const failingDb = {
      get: async () => undefined,
      transaction: () => ({
        store: {
          get: async () => undefined,
          put: async () => {
            throw quotaError
          },
        },
        done: Promise.resolve(),
      }),
    } as unknown as IDBPDatabase

    const generateKey = vi.fn(async () => candidate)

    await expect(getOrCreateStorageIdbKey(failingDb, generateKey)).rejects.toBe(quotaError)
  })

  it('二次检查发现前一个标签已写入（即使快速路径曾读空）⇒ 复用已存 key，不覆盖', async () => {
    // 直接模拟：快速路径 get 返回 undefined，但事务内 get 已能看到 key。
    const storedKey = keyOf('winner-key')
    const db = {
      get: async () => undefined,
      transaction: () => ({
        store: {
          get: async () => storedKey,
          put: async () => {
            throw new Error('must not overwrite an existing key')
          },
        },
        done: Promise.resolve(),
      }),
    } as unknown as IDBPDatabase
    const generateKey = vi.fn(async () => keyOf('loser-candidate'))

    await expect(getOrCreateStorageIdbKey(db, generateKey)).resolves.toBe(storedKey)
    expect(generateKey).toHaveBeenCalledTimes(1)
  })
})
