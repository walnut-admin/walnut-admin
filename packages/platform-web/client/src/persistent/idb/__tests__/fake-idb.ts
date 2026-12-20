import type { IDBPDatabase } from 'idb'

/**
 * Minimal fake for the subset of `idb` used by `createIdbKeyringPort`.
 *
 * - Two connections share one backing Map (like two tabs sharing one IDB).
 * - Same-scope readwrite transactions are serialized; a readwrite transaction's
 *   `done` releases the next one (mirrors IDB serialization closely enough for
 *   the first-start / rotate CAS tests).
 * - No fake-indexeddb dependency.
 */
export interface FakeVault {
  values: Map<string, unknown>
  writes: string[]
  deletes: string[]
  transactions: () => number
  connect: () => IDBPDatabase
}

export function createFakeVault(initial: Record<string, unknown> = {}): FakeVault {
  const values = new Map<string, unknown>(Object.entries(initial))
  const writes: string[] = []
  const deletes: string[] = []
  let transactionCount = 0
  let lockTail: Promise<void> = Promise.resolve()

  function connect(): IDBPDatabase {
    const connection = {
      async get(_store: string, key: string) {
        return values.get(key)
      },
      async getAllKeys(_store: string) {
        return [...values.keys()]
      },
      async delete(_store: string, key: string) {
        values.delete(key)
        deletes.push(key)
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
          chain = result.then(
            () => undefined,
            () => undefined,
          )
          return result
        }

        const store = {
          get: (key: string) => enqueue(() => values.get(key)),
          getAllKeys: () => enqueue(() => [...values.keys()]),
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
    deletes,
    transactions: () => transactionCount,
    connect,
  }
}
