import type { KeyValueStorage } from './storage'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { SESSION_STORAGE_KEYS } from './session'
import { createBrowserStorage } from './storage'

/**
 * Android Keystore（AES-256-GCM）安全存储的 web 侧接缝。
 * 原生端用 app-local 插件（无 npm 依赖）；同步外观靠 mount 前 hydrate + 内存缓存。
 * 写走异步队列 + per-key generation，登出后迟到写不复活旧会话。
 * fail-closed：不可用 / 解密或写失败 → 内存态 + degraded，绝不回退 localStorage 明文
 * （仅 DEV + 非原生允许明文）；密文格式与原生实现见
 * `infra/native/android/app/src/main/java/com/walnut/mobile/SecureStore.kt`。
 */

export const SECURE_STORAGE_PLUGIN = 'WalnutSecureStorage'
/** 插件 API / 密文格式的协议版本；不匹配按 unavailable 处理（不猜测旧格式）。 */
export const SECURE_STORAGE_PROTOCOL_VERSION = 1
/** 迁移标记：存在即表示「明文迁移已处理过」，防止旧 localStorage 值复活。 */
export const SECURE_STORAGE_MIGRATION_KEY = 'WALNUT_MOBILE_APP_SECURE_MIGRATED'

/** 只有这两类值进安全存储；deviceId / fingerprint 是设备级伪匿名标识，保留在普通存储。 */
const SECURE_KEYS = [SESSION_STORAGE_KEYS.SESSION, SESSION_STORAGE_KEYS.SIGN_CREDENTIALS] as const

const LEGACY_SECRET_KEYS = SECURE_KEYS

function isSecureKey(key: string): boolean {
  return (SECURE_KEYS as readonly string[]).includes(key)
}

export type SecureStorageStatus = 'secure' | 'degraded' | 'unavailable'
export type SecureStorageMode = 'secure' | 'dev-plaintext' | 'memory'

export interface SecureStorageAvailability {
  available: boolean
  protocolVersion: number
}

export interface SecureStorageSelfTest {
  ok: boolean
}

/** 与 Kotlin 插件一一对应；测试注入 fake。 */
export interface SecureStoragePort {
  isAvailable: () => Promise<SecureStorageAvailability>
  selfTest: () => Promise<SecureStorageSelfTest>
  get: (options: { key: string }) => Promise<{ value: string | null }>
  set: (options: { key: string; value: string }) => Promise<void>
  remove: (options: { key: string }) => Promise<void>
}

export interface SecureSessionStorageOptions {
  /** 显式注入端口（测试）；undefined = 原生端自动 register，非原生为 null。 */
  port?: SecureStoragePort | null
  /** legacy 明文存储（默认 localStorage；测试注入内存实现）。 */
  legacy?: KeyValueStorage
  /** 是否 Capacitor 原生壳；缺省读 `Capacitor.isNativePlatform()`。 */
  isNative?: boolean
  /** 是否 Vite DEV；缺省读 `import.meta.env.DEV`。只有 DEV + 非原生允许明文。 */
  isDev?: boolean
  /** 单步 hydrate / 迁移超时；0 关闭。缺省 2s，避免坏插件卡住首屏。 */
  timeoutMs?: number
}

export interface SecureSessionStorage extends KeyValueStorage {
  /** mount 前 await：完成探测、迁移与 hydrate；永不 reject。 */
  readonly ready: Promise<SecureStorageStatus>
  readonly flush: () => Promise<void>
  readonly status: () => SecureStorageStatus
  readonly mode: () => SecureStorageMode
  readonly subscribe: (listener: () => void) => () => void
}

export function registerSecureStoragePlugin(): SecureStoragePort {
  return registerPlugin<SecureStoragePort>(SECURE_STORAGE_PLUGIN)
}

function defaultIsNative(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

function defaultIsDev(): boolean {
  try {
    return import.meta.env?.DEV === true
  } catch {
    return false
  }
}

class SecureStorageTimeoutError extends Error {
  constructor() {
    super('[mobile-app] secure storage operation timed out')
    this.name = 'SecureStorageTimeoutError'
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SecureStorageTimeoutError()), timeoutMs)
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

/** 整段 hydrate（探测 + 迁移 + 读取）共享一个 2s 预算，避免多步超时累加。 */
type TimeoutRunner = <T>(promise: Promise<T>) => Promise<T>

function createTimeoutRunner(timeoutMs: number): TimeoutRunner {
  if (timeoutMs <= 0) {
    return (promise) => promise
  }

  const deadline = Date.now() + timeoutMs
  return <T>(promise: Promise<T>): Promise<T> => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return Promise.reject(new SecureStorageTimeoutError())
    }
    return withTimeout(promise, remaining)
  }
}

/**
 * 安全存储 + 同步缓存外观。
 *
 * `ready` 的解析值即最终状态：`secure` / `degraded` / `unavailable`。
 * 调用方必须在 mount 前 await，否则同步读写只会命中空缓存。
 */
export function createSecureSessionStorage(
  options: SecureSessionStorageOptions = {},
): SecureSessionStorage {
  const legacy = options.legacy ?? createBrowserStorage()
  const isNative = options.isNative ?? defaultIsNative()
  const isDev = options.isDev ?? defaultIsDev()
  const timeoutMs = options.timeoutMs ?? 2_000
  const port: SecureStoragePort | null =
    options.port === undefined ? (isNative ? registerSecureStoragePlugin() : null) : options.port

  const cache = new Map<string, string>()
  const generations = new Map<string, number>()
  const listeners = new Set<() => void>()

  let status: SecureStorageStatus = 'unavailable'
  let mode: SecureStorageMode = 'memory'
  let hydrated = false
  let writeQueue: Promise<void> = Promise.resolve()

  function notify(): void {
    for (const listener of listeners) {
      listener()
    }
  }

  function setStatus(next: SecureStorageStatus): void {
    if (status === next) {
      return
    }
    status = next
    notify()
  }

  function generationOf(key: string): number {
    return generations.get(key) ?? 0
  }

  function bumpGeneration(key: string): void {
    generations.set(key, generationOf(key) + 1)
  }

  function enqueue(operation: () => Promise<void>): Promise<void> {
    const run = writeQueue.then(operation)
    // 队列自身不能因单次失败断掉；失败已在 operation 内降级。
    writeQueue = run.catch(() => undefined)
    return run
  }

  async function failWrite(key: string): Promise<void> {
    // 先让该 key 的迟到写失效，再清缓存、删旧密文：重启后看不到旧账号。
    bumpGeneration(key)
    cache.delete(key)
    try {
      await port?.remove({ key })
    } catch {
      // 删旧密文失败仍保持 degraded；调用方已失去内存中的值。
    }
    setStatus('degraded')
  }

  function purgeLegacySecrets(): void {
    for (const key of LEGACY_SECRET_KEYS) {
      legacy.removeItem(key)
    }
    legacy.setItem(SECURE_STORAGE_MIGRATION_KEY, '1')
  }

  async function probeSecure(run: TimeoutRunner): Promise<boolean> {
    if (port === null) {
      return false
    }

    try {
      const availability = await run(port.isAvailable())
      if (
        availability?.available !== true ||
        availability.protocolVersion !== SECURE_STORAGE_PROTOCOL_VERSION
      ) {
        return false
      }

      const selfTest = await run(port.selfTest())
      return selfTest?.ok === true
    } catch {
      return false
    }
  }

  async function migrateLegacy(run: TimeoutRunner): Promise<void> {
    const alreadyMigrated = legacy.getItem(SECURE_STORAGE_MIGRATION_KEY) === '1'

    for (const key of LEGACY_SECRET_KEYS) {
      const legacyValue = legacy.getItem(key)
      if (legacyValue === null) {
        continue
      }

      if (!alreadyMigrated) {
        try {
          const existing = await run(port!.get({ key }))
          if (existing.value === null) {
            await run(port!.set({ key, value: legacyValue }))
          }
        } catch {
          // 迁移失败：宁可丢旧会话，也不能把明文留在 localStorage。
          setStatus('degraded')
        }
      }

      legacy.removeItem(key)
    }

    // 无论有无 legacy 值都打标记：旧版本再写回明文也会在下次启动被清掉。
    legacy.setItem(SECURE_STORAGE_MIGRATION_KEY, '1')
  }

  async function hydrateSecure(run: TimeoutRunner): Promise<void> {
    for (const key of SECURE_KEYS) {
      try {
        const result = await run(port!.get({ key }))
        if (typeof result?.value === 'string') {
          cache.set(key, result.value)
        }
      } catch {
        // 解密失败 / 插件异常：插件侧已清 alias + prefs；这里只保留内存态。
        cache.clear()
        setStatus('degraded')
        return
      }
    }
  }

  async function hydrate(): Promise<SecureStorageStatus> {
    const run = createTimeoutRunner(timeoutMs)
    const secureReady = await probeSecure(run)

    if (secureReady) {
      mode = 'secure'
      setStatus('secure')
      try {
        await migrateLegacy(run)
        await hydrateSecure(run)
      } finally {
        hydrated = true
      }
      return status
    }

    if (!isNative && isDev) {
      // 仅浏览器开发态：显式降级为 localStorage 明文；原生端永远不走这里。
      mode = 'dev-plaintext'
      setStatus('degraded')
      hydrated = true
      return status
    }

    // 原生 Keystore 不可用 / 插件缺失 / 生产 web：只保留内存态，清掉明文。
    mode = 'memory'
    purgeLegacySecrets()
    setStatus('unavailable')
    hydrated = true
    return status
  }

  const ready = hydrate().catch(() => {
    // 防御：hydrate 内部已兜底；这里再兜一层，ready 永不 reject。
    mode = 'memory'
    purgeLegacySecrets()
    setStatus('unavailable')
    hydrated = true
    return status
  })

  async function flush(): Promise<void> {
    await ready
    // 队列可能被失败处理继续追加；循环到稳定尾。
    for (;;) {
      const tail = writeQueue
      await tail.catch(() => undefined)
      if (tail === writeQueue) {
        return
      }
    }
  }

  return {
    ready,
    flush,
    status: () => status,
    mode: () => mode,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getItem(key) {
      // deviceId / fingerprint 是设备级伪匿名标识，不进安全存储，也不参与迁移。
      if (!isSecureKey(key) || mode === 'dev-plaintext') {
        return legacy.getItem(key)
      }
      return cache.get(key) ?? null
    },
    setItem(key, value) {
      if (!isSecureKey(key) || mode === 'dev-plaintext') {
        return legacy.setItem(key, value)
      }

      if (mode === 'memory') {
        cache.set(key, value)
        return true
      }

      if (!hydrated || port === null) {
        // hydrate 完成前写入会与迁移/hydrate 竞争：交给上层内存态兜底。
        return false
      }

      cache.set(key, value)
      const generation = generationOf(key)
      void enqueue(async () => {
        if (generationOf(key) !== generation) {
          return
        }
        try {
          await port.set({ key, value })
        } catch {
          await failWrite(key)
        }
      })
      return true
    },
    removeItem(key) {
      if (!isSecureKey(key) || mode === 'dev-plaintext') {
        legacy.removeItem(key)
        return
      }

      cache.delete(key)
      bumpGeneration(key)

      if (mode === 'memory' || !hydrated || port === null) {
        return
      }

      void enqueue(async () => {
        try {
          await port.remove({ key })
        } catch {
          setStatus('degraded')
        }
      })
    },
  }
}
