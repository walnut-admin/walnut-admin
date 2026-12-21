/**
 * 最小 IndexedDB fake（只覆盖 `crypto/session-key/store.ts` 用到的 API）：
 * - `open` 首次触发 `onupgradeneeded`，由适配器建 object store；数据在 factory 内跨连接共享
 *   （模拟 reload / 进程重启后的持久化）；
 * - 请求回调在 0ms 触发、事务 `oncomplete` 在 20ms 后触发（模拟「所有请求完成后才 complete」）；
 * - `put` 用真实 `structuredClone` —— `CryptoKey` 句柄经结构化克隆后仍不可导出并可签名。
 * 仅在测试里替代浏览器 IDB，不 mock 任何加密原语。
 */

class FakeIdbRequest<T> {
  result: T | undefined
  error: unknown = null
  onsuccess: (() => void) | null = null
  onerror: (() => void) | null = null
}

class FakeIdbOpenRequest extends FakeIdbRequest<FakeIdbDatabase> {
  onupgradeneeded: (() => void) | null = null
  onblocked: (() => void) | null = null
}

class FakeIdbObjectStore {
  readonly data: Map<string, unknown>

  constructor(data: Map<string, unknown>) {
    this.data = data
  }

  get(key: string): FakeIdbRequest<unknown> {
    const request = new FakeIdbRequest<unknown>()
    setTimeout(() => {
      request.result = this.data.get(key)
      request.onsuccess?.()
    }, 0)
    return request
  }

  put(value: { sid: string }): FakeIdbRequest<string> {
    const request = new FakeIdbRequest<string>()
    setTimeout(() => {
      this.data.set(value.sid, structuredClone(value))
      request.result = value.sid
      request.onsuccess?.()
    }, 0)
    return request
  }

  delete(key: string): FakeIdbRequest<undefined> {
    const request = new FakeIdbRequest<undefined>()
    setTimeout(() => {
      this.data.delete(key)
      request.onsuccess?.()
    }, 0)
    return request
  }

  getAllKeys(): FakeIdbRequest<string[]> {
    const request = new FakeIdbRequest<string[]>()
    setTimeout(() => {
      request.result = [...this.data.keys()]
      request.onsuccess?.()
    }, 0)
    return request
  }
}

class FakeIdbTransaction {
  oncomplete: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  readonly database: FakeIdbDatabase

  constructor(database: FakeIdbDatabase) {
    this.database = database
    setTimeout(() => this.oncomplete?.(), 20)
  }

  objectStore(name: string): FakeIdbObjectStore {
    return this.database.storeFor(name)
  }
}

class FakeIdbDatabase {
  readonly stores = new Map<string, Map<string, unknown>>()
  readonly objectStoreNames = {
    contains: (name: string) => this.stores.has(name),
  }

  createObjectStore(name: string): { name: string } {
    this.stores.set(name, new Map())
    return { name }
  }

  storeFor(name: string): FakeIdbObjectStore {
    let data = this.stores.get(name)
    if (data === undefined) {
      data = new Map()
      this.stores.set(name, data)
    }
    return new FakeIdbObjectStore(data)
  }

  transaction(name: string): FakeIdbTransaction {
    if (!this.stores.has(name)) throw new Error(`fake-idb: store ${name} does not exist`)
    return new FakeIdbTransaction(this)
  }

  close(): void {
    // 数据在 factory 的 Map 里跨连接共享（模拟 IndexedDB 持久化）。
  }
}

class FakeIdbFactory {
  readonly databases = new Map<string, FakeIdbDatabase>()
  failOpen = false

  open(name: string): FakeIdbOpenRequest {
    const request = new FakeIdbOpenRequest()
    setTimeout(() => {
      if (this.failOpen) {
        request.error = new Error(`fake-idb: open failed (${name})`)
        request.onerror?.()
        return
      }
      let database = this.databases.get(name)
      if (database === undefined) {
        database = new FakeIdbDatabase()
        this.databases.set(name, database)
      }
      request.result = database
      request.onupgradeneeded?.()
      request.onsuccess?.()
    }, 0)
    return request
  }

  deleteDatabase(name: string): void {
    setTimeout(() => this.databases.delete(name), 30)
  }
}

export interface FakeIdbHandle {
  factory: IDBFactory
  raw: FakeIdbFactory
}

export function createFakeIdbFactory(): FakeIdbHandle {
  const raw = new FakeIdbFactory()
  return { factory: raw as unknown as IDBFactory, raw }
}
