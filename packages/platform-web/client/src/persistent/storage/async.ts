import type { IStorageAsync, IStorageData, IStorageOptions } from '@walnut/types/storage'
import type { Ref } from 'vue'
import { tryOnUnmounted, useDebounceFn } from '@vueuse/core'
import { isStorageError } from '@walnut/storage-sdk'
import { cloneDeep } from 'lodash-es'
import superjson from 'superjson'
import { ref, shallowReactive, watch } from 'vue'
import { version } from '../../../package.json' with { type: 'json' }
import { getStorageKey } from '../shared'
import { asyncLocalStorage } from './localStorage'

interface ExpireTimerOptions {
  onExpire: () => void | Promise<void>
}

function createExpireTimer(opts: ExpireTimerOptions) {
  const { onExpire } = opts

  // Save the timeout ID for easy cancellation
  let timerId: ReturnType<typeof setTimeout> | null = null

  // Clear the current timer
  function stop() {
    if (timerId) {
      clearTimeout(timerId)
      timerId = null
    }
  }

  /* ---------- The following is the implementation of setLongTimeout ---------- */
  function setLongTimeout(callback: () => void | Promise<void>, delay: number) {
    const MAX_TIMEOUT = 2 ** 31 - 1 // 2147483647

    if (delay <= MAX_TIMEOUT) {
      timerId = setTimeout(callback, delay)
      return
    }

    timerId = setTimeout(() => {
      setLongTimeout(callback, delay - MAX_TIMEOUT)
    }, MAX_TIMEOUT)
  }

  /**
   * Set or refresh the timer
   * @param expireAt Expiration timestamp; pass null to cancel immediately
   */
  function arm(expireAt: number | null) {
    stop()

    if (expireAt === null) return

    const now = Date.now()
    const delay = expireAt - now

    if (delay <= 0) {
      // Already expired, trigger asynchronously
      Promise.resolve().then(onExpire)
      return
    }

    // Long timeout implementation
    setLongTimeout(onExpire, delay)
  }

  // Automatically clean up when the component is unmounted
  tryOnUnmounted(stop)

  return { arm, clear: stop }
}

function toShallowReactive<T>(value: T): T {
  if (
    value instanceof Map ||
    value instanceof Set ||
    Array.isArray(value) ||
    (value !== null && typeof value === 'object')
  ) {
    return shallowReactive(value) as T
  }
  return value
}

/**
 * 加密存储读取阶段可恢复的错误：单条记录损坏 / kid 已退役 / 未知版本或算法，等价于
 * “该条目不可用”，按缺失处理并清掉该条（由 `write(initialValue)` 重建 v2 默认值）。
 * 基础设施错误（`unavailable`，如 IDB 打开失败）继续上抛，避免把暂时故障当损坏覆盖。
 */
function isRecoverableStorageReadError(error: unknown): boolean {
  return (
    isStorageError(error) &&
    (error.code === 'corrupt' ||
      error.code === 'missing-key' ||
      error.code === 'unsupported' ||
      error.code === 'version')
  )
}

export async function useAppStorageAsync<T>(
  key: string,
  initialValue: T,
  options: IStorageOptions<IStorageAsync> = {},
) {
  const {
    expire = Infinity,
    storage = asyncLocalStorage,
    usePresetKey = true,
    ttlMode = 'fixed',
    resetBehavior = 'clear',
  } = options

  const realKey = usePresetKey ? getStorageKey(key) : key
  const state = ref<T>()
  let isInitializing = true // 添加初始化标志
  let cachedExpireTime: number | null = null // 缓存过期时间

  const { arm: armExpireTimer, clear: clearExpireTimer } = createExpireTimer({
    onExpire: async () => {
      resetToInitial()
    },
  })

  async function resetToInitial() {
    await storage.removeItem(realKey)
    clearExpireTimer()
    cachedExpireTime = null // 清除缓存

    if (resetBehavior === 'keepInitial') {
      const fresh = cloneDeep(initialValue)
      state.value = toShallowReactive(fresh)
    } else {
      state.value = null as any
    }
  }

  async function computeExpire(): Promise<number | null> {
    if (expire === Infinity) return null
    if (ttlMode === 'sliding') return Date.now() + expire

    // 使用缓存避免重复读取
    if (cachedExpireTime !== null) return cachedExpireTime

    const oldRaw = await storage.getItem(realKey)
    if (oldRaw) {
      try {
        const { e } = superjson.parse(oldRaw) as IStorageData<T>
        if (typeof e === 'number') return e
      } catch (error) {
        // 记录错误
        console.warn(`Failed to parse storage data for key "${realKey}":`, error)
      }
    }
    return Date.now() + expire
  }

  async function read(): Promise<T | null> {
    let raw: string | null
    try {
      raw = await storage.getItem(realKey)
    } catch (error) {
      // 逐字段隔离：坏旧值 / 坏 v2 记录只让这一个字段回到初始值，不把整个 hydration
      // 变成 blocking fatal（fail-closed 语义不变：绝不返回损坏内容；坏值被移除后重建）。
      if (!isRecoverableStorageReadError(error)) throw error
      console.warn(`Failed to read storage data for key "${realKey}":`, error)
      try {
        await storage.removeItem(realKey)
      } catch {
        // 清不掉也只影响本字段；下次读取会再次进入本分支。
      }
      return null
    }
    if (raw === null) return null

    try {
      const { v, e } = superjson.parse(raw) as IStorageData<T>

      // 保存过期时间到缓存
      cachedExpireTime = e ?? null

      // 使用 > 而不是 >= 更符合直觉
      if (e && Date.now() > e) {
        resetToInitial()
        return null
      }

      return v as T
    } catch (error) {
      // 记录错误
      console.warn(`Failed to read storage data for key "${realKey}":`, error)
      try {
        await storage.removeItem(realKey)
      } catch {
        // 忽略清理失败：返回初始值，不阻断 hydration。
      }
      return null
    }
  }

  async function write(val: T): Promise<void> {
    const exp = await computeExpire()
    const payload: IStorageData<T> = {
      v: val,
      e: expire === Infinity ? null : exp,
      _v: version,
    }
    try {
      await storage.setItem(realKey, superjson.stringify(payload))
      exp ? armExpireTimer(exp) : clearExpireTimer()
    } catch (error) {
      // 处理存储失败（如 QuotaExceededError）
      console.error(`Failed to write storage data for key "${realKey}":`, error)
    }
  }

  const res = await read()
  if (res !== null) {
    state.value = toShallowReactive(res)
  } else {
    state.value = toShallowReactive(cloneDeep(initialValue))
    await write(initialValue)
  }

  isInitializing = false // 初始化完成

  // 防抖写入，避免频繁 I/O
  const debouncedWrite = useDebounceFn(write, 100, { maxWait: 500 })

  watch(
    state,
    async (val) => {
      if (isInitializing) return // 跳过初始化触发

      if (val === null || val === undefined) {
        await storage.removeItem(realKey)
        clearExpireTimer()
        cachedExpireTime = null
      } else {
        await debouncedWrite(val) // 使用防抖
      }
    },
    { deep: true, flush: 'post' },
  )

  return state as Ref<T>
}
