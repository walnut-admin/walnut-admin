import type { IStorageAsync } from '@walnut/types/storage'

/**
 * `sessionStorage` 的 async 适配器（与 `storage/localStorage.ts` 同形）。
 *
 * 用途：3A 的 sessionKey —— 同标签页刷新可恢复、关标签页即消失，且**不落 localStorage**。
 * 对外仍暴露 `IStorageAsync`，所以 `useAppStorageAsync` 的 TTL / 滑动 / 防抖写逻辑一行都不用改。
 *
 * 隐私模式 / 被策略禁用时 `sessionStorage` 的访问会抛错。适配器把这类错误吞掉并退回
 * 进程内 Map：当前标签页仍可登录与签名，刷新后要求重登 —— 这是计划 §6.1.5 允许的降级方向，
 * 不允许它阻塞登录。
 */

const memoryFallback = new Map<string, string>()

type SessionStorageAccessor = () => Storage | undefined

function resolveStorage(getStorage: SessionStorageAccessor): Storage | null {
  try {
    return getStorage() ?? null
  } catch {
    return null
  }
}

export function createAsyncSessionStorage(
  getStorage: SessionStorageAccessor = () => globalThis.sessionStorage,
): IStorageAsync {
  return {
    get length() {
      const storage = resolveStorage(getStorage)
      if (storage === null) return memoryFallback.size

      try {
        return storage.length
      } catch {
        return memoryFallback.size
      }
    },

    getItem(key: string): string | null {
      const storage = resolveStorage(getStorage)
      if (storage !== null) {
        try {
          return storage.getItem(key)
        } catch {
          // 落到内存兜底
        }
      }
      return memoryFallback.get(key) ?? null
    },

    setItem(key: string, value: string): void {
      const storage = resolveStorage(getStorage)
      if (storage !== null) {
        try {
          storage.setItem(key, value)
          return
        } catch {
          // 配额 / 隐私模式：落到内存兜底
        }
      }
      memoryFallback.set(key, value)
    },

    removeItem(key: string): void {
      const storage = resolveStorage(getStorage)
      if (storage !== null) {
        try {
          storage.removeItem(key)
        } catch {
          // ignore
        }
      }
      memoryFallback.delete(key)
    },

    clear(): void {
      const storage = resolveStorage(getStorage)
      if (storage !== null) {
        try {
          storage.clear()
        } catch {
          // ignore
        }
      }
      memoryFallback.clear()
    },

    key(index: number): string | null {
      const storage = resolveStorage(getStorage)
      if (storage !== null) {
        try {
          return storage.key(index)
        } catch {
          // 落到内存兜底
        }
      }
      return [...memoryFallback.keys()][index] ?? null
    },
  }
}

export const asyncSessionStorage = createAsyncSessionStorage()
