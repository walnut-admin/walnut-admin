import type { KeyValueStorage } from './storage'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { buildRecordAad, STORAGE_RECORD_ALG, STORAGE_RECORD_VERSION } from '@walnut/storage-sdk'
import { SESSION_STORAGE_KEYS } from './session'
import { createBrowserStorage } from './storage'

/**
 * Android Keystore（AES-256-GCM）安全存储的 web 接缝；密文/原生实现见
 * `infra/native/android/app/src/main/java/com/walnut/mobile/SecureStore.kt`。
 * 写异步队列 + per-key generation；fail-closed（不可用/失败 → 内存态 + degraded，绝不回退
 * localStorage 明文，仅 DEV + 非原生允许明文）。
 * AAD = storage-sdk 记录 v2 规范 AAD（namespace+recordKey+kid+version+alg+exp）经端口可选
 * `aad` 传原生；旧 v1（AAD=key 名）仍可读：v2 失败 → legacy → 回写 v2 + 回读。
 * 原生 get 失败不再 reset 清空（旧记录/单条损坏要保留，只有显式 clear 才清）；两套 AAD 都失败
 * 时本次按无值降级、记录保留待重试。
 */

export const SECURE_STORAGE_PLUGIN = 'WalnutSecureStorage'
/** 插件 API / 密文格式的协议版本；不匹配按 unavailable 处理（不猜测旧格式）。 */
export const SECURE_STORAGE_PROTOCOL_VERSION = 1
/** 迁移标记：存在即表示「明文迁移已处理过」，防止旧 localStorage 值复活。 */
export const SECURE_STORAGE_MIGRATION_KEY = 'WALNUT_MOBILE_APP_SECURE_MIGRATED'
/** storage-sdk 记录 v2 AAD 的 namespace 域（与 Web / 小程序各用独立域）。 */
export const SECURE_STORAGE_AAD_NAMESPACE = 'walnut-mobile.secure-store'
/** Android Keystore 根密钥代数标识：alias `walnut_secure_store_v1` 的 kid（原生轮换另立）。 */
export const SECURE_STORAGE_KEY_KID = 'k1-android-keystore'

/**
 * 机密进安全存储：会话级（AT/RT/sessionKey、会话加密 key、Sign v3 会话 P-256 记录）与
 * 设备级（RSA 私钥 PKCS#8 记录）。deviceId / fingerprint 是设备级伪匿名标识，保留在普通存储。
 * `SESSION_KEYS` 与 `DEVICE_RSA_KEY` 分键隔离（ADR 0055：会话 P-256 不放进设备 RSA 槽）。
 */
const SECURE_KEYS = [
  SESSION_STORAGE_KEYS.SESSION,
  SESSION_STORAGE_KEYS.EXPORT_KEY,
  SESSION_STORAGE_KEYS.DEVICE_RSA_KEY,
  SESSION_STORAGE_KEYS.SESSION_KEYS,
] as const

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
  /** 可选 `aad`：原生用它做 GCM AAD；旧插件忽略该字段时仍按 key 名（v1 兼容）。 */
  get: (options: { key: string; aad?: string }) => Promise<{ value: string | null }>
  set: (options: { key: string; value: string; aad?: string }) => Promise<void>
  remove: (options: { key: string }) => Promise<void>
  /** 可选：显式清空全部安全存储（prefs + alias）；get 失败不会自动调用（旧插件无此方法）。 */
  clear?: () => Promise<void>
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

/**
 * 存储键 → storage-sdk 记录 v2 规范 AAD（JSON 文本，native 以 UTF-8 字节作为 GCM AAD）。
 * 绑定 namespace + 记录 key + kid + 版本 + 算法；旧记录用 AAD = key 名，二者可通过读失败区分。
 */
export function secureStorageAad(key: string): string {
  const bytes = buildRecordAad({
    namespace: SECURE_STORAGE_AAD_NAMESPACE,
    recordKey: key,
    kid: SECURE_STORAGE_KEY_KID,
    version: STORAGE_RECORD_VERSION,
    alg: STORAGE_RECORD_ALG,
    exp: null,
  })
  if (typeof TextDecoder === 'function') return new TextDecoder().decode(bytes)
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return text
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
          // 已有当前值（含旧 v1 AAD 记录，会被顺带迁移）时不拿 legacy 明文覆盖。
          const existing = await readSecureValue(key, run)
          if (existing.migrationFailed) {
            setStatus('degraded')
          }
          if (existing.value === null) {
            await run(port!.set({ key, value: legacyValue, aad: secureStorageAad(key) }))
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

  interface SecureReadResult {
    value: string | null
    /** 旧 v1 AAD 记录回写 v2 AAD 失败（值仍返回；下次启动重试迁移）。 */
    migrationFailed: boolean
  }

  /**
   * 读一个安全存储值：先按 storage-sdk v2 AAD 读；失败（旧 v1 AAD 记录 / 旧原生忽略 aad 后解密成功 /
   * 损坏）再按旧 AAD = key 名回退。旧记录读成功后写回 v2 AAD 并回读校验；迁移失败保留旧值并在
   * 本次返回已解出的旧值，下次启动重试。两条路径都失败时抛错（上层只清该 key 的内存缓存并标
   * degraded）；原生侧不清理记录，显式 `clear` 才清空。
   */
  async function readSecureValue(key: string, run: TimeoutRunner): Promise<SecureReadResult> {
    const aad = secureStorageAad(key)
    try {
      const current = await run(port!.get({ key, aad }))
      return {
        value: typeof current?.value === 'string' ? current.value : null,
        migrationFailed: false,
      }
    } catch {
      // 预期路径：旧记录（AAD = key 名）无法用 v2 AAD 解密。
    }

    const legacyRead = await run(port!.get({ key }))
    if (typeof legacyRead?.value !== 'string') {
      return { value: null, migrationFailed: false }
    }

    try {
      await run(port!.set({ key, value: legacyRead.value, aad }))
      const verify = await run(port!.get({ key, aad }))
      if (verify?.value === legacyRead.value) {
        return { value: legacyRead.value, migrationFailed: false }
      }
    } catch {
      // 迁移写 / 回读失败：旧记录未被覆盖时下次可重试；本次仍返回刚解出的旧值。
    }
    return { value: legacyRead.value, migrationFailed: true }
  }

  async function hydrateSecure(run: TimeoutRunner): Promise<void> {
    let migrationFailed = false
    for (const key of SECURE_KEYS) {
      try {
        const result = await readSecureValue(key, run)
        if (result.migrationFailed) {
          migrationFailed = true
        }
        if (result.value !== null) {
          cache.set(key, result.value)
        }
      } catch {
        // 解密失败 / 插件异常：原生侧保留记录（可能是旧 AAD 或单条损坏，显式 clear 才清）；
        // 这里只丢该 key 的内存缓存并标 degraded，其余 key 继续 hydrate（单条损坏不连带）。
        cache.delete(key)
        setStatus('degraded')
      }
    }
    if (migrationFailed) {
      setStatus('degraded')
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
          await port.set({ key, value, aad: secureStorageAad(key) })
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
