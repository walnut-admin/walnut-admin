/**
 * 会话存储的最小键值接缝。
 *
 * 运行期默认 localStorage（写失败退化为内存态）；测试注入 createMemoryStorage。
 * 后续接 Capacitor Preferences / 安全存储时只替换本文件，不动 HTTP / 会话逻辑。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.3 M1
 */
export interface KeyValueStorage {
  getItem: (key: string) => string | null
  /** 是否真正写入持久层；false 表示调用方应保留内存态 */
  setItem: (key: string, value: string) => boolean
  removeItem: (key: string) => void
  /**
   * 等待异步持久层把队列写完（安全存储用；同步实现可不提供）。
   * 约定不 reject：失败由存储自身降级并记录 status，调用方只负责「写完再走」。
   */
  flush?: () => Promise<void>
}

export function createMemoryStorage(initial: Record<string, string> = {}): KeyValueStorage {
  const map = new Map<string, string>(Object.entries(initial))

  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
      return true
    },
    removeItem: (key) => {
      map.delete(key)
    },
  }
}

function readLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    // 隐私模式 / 禁用存储：不是致命错误，退化为内存态。
    return null
  }
}

export function createBrowserStorage(): KeyValueStorage {
  const fallback = new Map<string, string>()

  return {
    getItem(key) {
      if (fallback.has(key)) {
        return fallback.get(key) ?? null
      }

      try {
        return readLocalStorage()?.getItem(key) ?? null
      } catch {
        return null
      }
    },
    setItem(key, value) {
      fallback.set(key, value)

      try {
        const storage = readLocalStorage()
        if (storage === null) {
          return false
        }
        storage.setItem(key, value)
        fallback.delete(key)
        return true
      } catch {
        return false
      }
    },
    removeItem(key) {
      fallback.delete(key)

      try {
        readLocalStorage()?.removeItem(key)
      } catch {
        // 同上：清理失败不阻断登出。
      }
    },
  }
}
