import type { SecureSessionStorageOptions, SecureStoragePort } from './secure-storage'
import { describe, expect, it, vi } from 'vitest'
import {
  createSecureSessionStorage,
  SECURE_STORAGE_MIGRATION_KEY,
  SECURE_STORAGE_PROTOCOL_VERSION,
} from './secure-storage'
import { createSessionStore, SESSION_STORAGE_KEYS } from './session'
import { createMemoryStorage } from './storage'

const SESSION_KEY = SESSION_STORAGE_KEYS.SESSION
const SIGN_KEY = SESSION_STORAGE_KEYS.SIGN_CREDENTIALS
const DEVICE_KEY = SESSION_STORAGE_KEYS.DEVICE_ID
const FINGERPRINT_KEY = SESSION_STORAGE_KEYS.FINGERPRINT

const OLD_SESSION = JSON.stringify({
  accessToken: 'at-old',
  refreshToken: 'rt-old',
  sessionKey: 'sk-old',
  userName: 'old-user',
})

const NEW_SESSION = JSON.stringify({
  accessToken: 'at-new',
  refreshToken: 'rt-new',
  sessionKey: 'sk-new',
  userName: 'new-user',
})

interface FakePortOptions {
  available?: boolean
  protocolVersion?: number
  selfTestOk?: boolean
  initial?: Record<string, string>
  getError?: Error
  setError?: Error
  removeError?: Error
  setGate?: Promise<void>
}

function createFakePort(options: FakePortOptions = {}): {
  port: SecureStoragePort
  values: Map<string, string>
} {
  const values = new Map<string, string>(Object.entries(options.initial ?? {}))
  const available = options.available ?? true
  const port: SecureStoragePort = {
    isAvailable: vi.fn(async () => ({
      available,
      protocolVersion: options.protocolVersion ?? SECURE_STORAGE_PROTOCOL_VERSION,
    })),
    selfTest: vi.fn(async () => ({ ok: options.selfTestOk ?? true })),
    get: vi.fn(async ({ key }) => {
      if (options.getError !== undefined) {
        throw options.getError
      }
      return { value: values.get(key) ?? null }
    }),
    set: vi.fn(async ({ key, value }) => {
      if (options.setGate !== undefined) {
        await options.setGate
      }
      if (options.setError !== undefined) {
        throw options.setError
      }
      values.set(key, value)
    }),
    remove: vi.fn(async ({ key }) => {
      if (options.removeError !== undefined) {
        throw options.removeError
      }
      values.delete(key)
    }),
  }

  return { port, values }
}

function secureOptions(
  port: SecureStoragePort | null,
  overrides: Partial<SecureSessionStorageOptions> = {},
): SecureSessionStorageOptions {
  return {
    port,
    isNative: true,
    isDev: false,
    timeoutMs: 0,
    ...overrides,
  }
}

describe('createSecureSessionStorage：迁移 legacy 明文', () => {
  it('安全存储可用：导入会话 / 导出密钥，删除 legacy 并打迁移标记', async () => {
    const legacy = createMemoryStorage({
      [SESSION_KEY]: OLD_SESSION,
      [SIGN_KEY]: '{"signKey":"k","signKeyId":"kid","expiresAt":1}',
      [DEVICE_KEY]: `d1_${'a'.repeat(32)}`,
      [FINGERPRINT_KEY]: 'f'.repeat(32),
    })
    const { port, values } = createFakePort()
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))

    await expect(storage.ready).resolves.toBe('secure')

    expect(values.get(SESSION_KEY)).toBe(OLD_SESSION)
    expect(values.get(SIGN_KEY)).toBe('{"signKey":"k","signKeyId":"kid","expiresAt":1}')
    expect(legacy.getItem(SESSION_KEY)).toBeNull()
    expect(legacy.getItem(SIGN_KEY)).toBeNull()
    expect(legacy.getItem(SECURE_STORAGE_MIGRATION_KEY)).toBe('1')
    expect(storage.getItem(SESSION_KEY)).toBe(OLD_SESSION)
    expect(storage.getItem(DEVICE_KEY)).toBe(`d1_${'a'.repeat(32)}`)
  })

  it('安全存储已有当前值：不拿 legacy 旧值覆盖，但仍删除明文', async () => {
    const legacy = createMemoryStorage({
      [SESSION_KEY]: OLD_SESSION,
      [SIGN_KEY]: 'legacy-sign',
    })
    const { port, values } = createFakePort({
      initial: { [SESSION_KEY]: 'secure-session', [SIGN_KEY]: 'secure-sign' },
    })
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))

    await expect(storage.ready).resolves.toBe('secure')

    expect(values.get(SESSION_KEY)).toBe('secure-session')
    expect(values.get(SIGN_KEY)).toBe('secure-sign')
    expect(legacy.getItem(SESSION_KEY)).toBeNull()
    expect(legacy.getItem(SIGN_KEY)).toBeNull()
    expect(storage.getItem(SESSION_KEY)).toBe('secure-session')
  })

  it('迁移标记已存在：不导入迟到的 legacy 值，并清掉明文', async () => {
    const legacy = createMemoryStorage({
      [SECURE_STORAGE_MIGRATION_KEY]: '1',
      [SESSION_KEY]: OLD_SESSION,
      [SIGN_KEY]: 'legacy-sign',
    })
    const { port, values } = createFakePort()
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))

    await expect(storage.ready).resolves.toBe('secure')

    expect(values.has(SESSION_KEY)).toBe(false)
    expect(values.has(SIGN_KEY)).toBe(false)
    expect(legacy.getItem(SESSION_KEY)).toBeNull()
    expect(legacy.getItem(SIGN_KEY)).toBeNull()
  })

  it('原生端安全存储不可用：删除 legacy 会话 / 导出密钥，保留设备身份，不落明文', async () => {
    const legacy = createMemoryStorage({
      [SESSION_KEY]: OLD_SESSION,
      [SIGN_KEY]: 'legacy-sign',
      [DEVICE_KEY]: `d1_${'a'.repeat(32)}`,
      [FINGERPRINT_KEY]: 'f'.repeat(32),
    })
    const { port, values } = createFakePort({ available: false })
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))

    await expect(storage.ready).resolves.toBe('unavailable')

    expect(legacy.getItem(SESSION_KEY)).toBeNull()
    expect(legacy.getItem(SIGN_KEY)).toBeNull()
    expect(legacy.getItem(DEVICE_KEY)).toBe(`d1_${'a'.repeat(32)}`)
    expect(legacy.getItem(FINGERPRINT_KEY)).toBe('f'.repeat(32))
    expect(values.size).toBe(0)
    expect(storage.getItem(SESSION_KEY)).toBeNull()

    // 内存态：本次进程可用，但绝不写回 localStorage。
    expect(storage.setItem(SESSION_KEY, NEW_SESSION)).toBe(true)
    expect(storage.getItem(SESSION_KEY)).toBe(NEW_SESSION)
    expect(legacy.getItem(SESSION_KEY)).toBeNull()
  })

  it('开发态非原生：降级到 localStorage（显式 degraded），不做安全存储迁移', async () => {
    const legacy = createMemoryStorage({ [SESSION_KEY]: OLD_SESSION })
    const storage = createSecureSessionStorage({
      legacy,
      isNative: false,
      isDev: true,
      timeoutMs: 0,
    })

    await expect(storage.ready).resolves.toBe('degraded')

    expect(storage.mode()).toBe('dev-plaintext')
    expect(storage.getItem(SESSION_KEY)).toBe(OLD_SESSION)
    storage.setItem(SESSION_KEY, NEW_SESSION)
    expect(legacy.getItem(SESSION_KEY)).toBe(NEW_SESSION)
    expect(legacy.getItem(SECURE_STORAGE_MIGRATION_KEY)).toBeNull()
  })
})

describe('createSecureSessionStorage：协议 / 可用性 fail-closed', () => {
  it('插件协议版本不匹配 → unavailable，不读取任何密文并清 legacy 机密', async () => {
    const legacy = createMemoryStorage({ [SESSION_KEY]: OLD_SESSION })
    const { port } = createFakePort({ protocolVersion: SECURE_STORAGE_PROTOCOL_VERSION + 1 })
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))

    await expect(storage.ready).resolves.toBe('unavailable')

    expect(port.get).not.toHaveBeenCalled()
    expect(legacy.getItem(SESSION_KEY)).toBeNull()
    expect(storage.getItem(SESSION_KEY)).toBeNull()
  })

  it('selfTest 失败 → unavailable（Keystore 自检不通过不回退明文）', async () => {
    const legacy = createMemoryStorage({ [SESSION_KEY]: OLD_SESSION })
    const { port } = createFakePort({ selfTestOk: false })
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))

    await expect(storage.ready).resolves.toBe('unavailable')

    expect(port.get).not.toHaveBeenCalled()
    expect(legacy.getItem(SESSION_KEY)).toBeNull()
  })

  it('isAvailable 抛错（插件缺失）→ unavailable', async () => {
    const port = createFakePort().port
    vi.mocked(port.isAvailable).mockRejectedValueOnce(new Error('plugin not implemented'))
    const storage = createSecureSessionStorage(secureOptions(port))

    await expect(storage.ready).resolves.toBe('unavailable')

    expect(port.get).not.toHaveBeenCalled()
  })

  it('生产 web（非原生 + 非 DEV）→ unavailable，绝不写 localStorage 明文', async () => {
    const legacy = createMemoryStorage({ [SESSION_KEY]: OLD_SESSION, [SIGN_KEY]: 'legacy-sign' })
    const storage = createSecureSessionStorage({
      legacy,
      isNative: false,
      isDev: false,
      timeoutMs: 0,
    })

    await expect(storage.ready).resolves.toBe('unavailable')

    expect(legacy.getItem(SESSION_KEY)).toBeNull()
    expect(legacy.getItem(SIGN_KEY)).toBeNull()

    storage.setItem(SESSION_KEY, NEW_SESSION)
    expect(storage.getItem(SESSION_KEY)).toBe(NEW_SESSION)
    expect(legacy.getItem(SESSION_KEY)).toBeNull()
    expect(legacy.getItem(SECURE_STORAGE_MIGRATION_KEY)).toBe('1')
  })

  it('原生端不提供 port（插件缺失）→ unavailable', async () => {
    const legacy = createMemoryStorage({ [SESSION_KEY]: OLD_SESSION })
    const storage = createSecureSessionStorage(secureOptions(null, { legacy }))

    await expect(storage.ready).resolves.toBe('unavailable')

    expect(legacy.getItem(SESSION_KEY)).toBeNull()
  })

  it('hydrate 超过总预算 → unavailable，不永久卡首屏', async () => {
    const port = createFakePort().port
    vi.mocked(port.isAvailable).mockImplementationOnce(() => new Promise(() => undefined))
    const storage = createSecureSessionStorage({
      port,
      isNative: true,
      isDev: false,
      timeoutMs: 20,
    })

    await expect(storage.ready).resolves.toBe('unavailable')
    expect(port.get).not.toHaveBeenCalled()
  })
})

describe('createSecureSessionStorage：解密 / 写失败', () => {
  it('解密失败 → 清缓存与 legacy 明文，标记 degraded，不回退明文', async () => {
    const legacy = createMemoryStorage({
      [SESSION_KEY]: OLD_SESSION,
      [SIGN_KEY]: 'legacy-sign',
    })
    const { port, values } = createFakePort({
      initial: { [SESSION_KEY]: 'cipher-old' },
      getError: new Error('E_DECRYPT_FAILED'),
    })
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))

    await expect(storage.ready).resolves.toBe('degraded')

    expect(storage.mode()).toBe('secure')
    expect(storage.getItem(SESSION_KEY)).toBeNull()
    expect(legacy.getItem(SESSION_KEY)).toBeNull()
    expect(legacy.getItem(SIGN_KEY)).toBeNull()
    expect(values.get(SESSION_KEY)).toBe('cipher-old')
  })

  it('单条解密失败不连带清掉另一条可读值（原生不再 reset 清空全部）', async () => {
    const secretValue = '{"signKey":"k","signKeyId":"kid","expiresAt":1}'
    const { port, values } = createFakePort({
      initial: { [SESSION_KEY]: 'corrupt-cipher', [SIGN_KEY]: secretValue },
    })
    vi.mocked(port.get).mockImplementation(async (options) => {
      if (options.key === SESSION_KEY) throw new Error('E_DECRYPT_FAILED')
      return { value: values.get(options.key) ?? null }
    })
    const storage = createSecureSessionStorage(secureOptions(port))

    await expect(storage.ready).resolves.toBe('degraded')
    expect(storage.getItem(SESSION_KEY)).toBeNull()
    // 另一个 key 继续 hydrate，不被单条损坏连带清空。
    expect(storage.getItem(SIGN_KEY)).toBe(secretValue)
    // 原生记录保留（本次降级为无值，下次可重试/可被新登录覆盖）。
    expect(values.get(SESSION_KEY)).toBe('corrupt-cipher')
    expect(values.get(SIGN_KEY)).toBe(secretValue)
  })

  it('写失败 → 删除旧密文 + 清缓存，状态 degraded（旧会话不复活）', async () => {
    const legacy = createMemoryStorage()
    const { port, values } = createFakePort({ initial: { [SESSION_KEY]: OLD_SESSION } })
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))
    await storage.ready
    expect(storage.getItem(SESSION_KEY)).toBe(OLD_SESSION)

    // 替换为始终拒绝的 set：等价于 Keystore / commit 失败。
    vi.mocked(port.set).mockRejectedValue(new Error('E_STORAGE_FAILED'))

    storage.setItem(SESSION_KEY, NEW_SESSION)
    await storage.flush()

    expect(port.remove).toHaveBeenCalledWith({ key: SESSION_KEY })
    expect(values.has(SESSION_KEY)).toBe(false)
    expect(storage.getItem(SESSION_KEY)).toBeNull()
    expect(storage.status()).toBe('degraded')
  })

  it('旧账号存在时登录写失败：清缓存删旧密文，重启不复活旧账号', async () => {
    const legacy = createMemoryStorage()
    const { port, values } = createFakePort({ initial: { [SESSION_KEY]: OLD_SESSION } })
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))
    const store = createSessionStore(storage)
    await storage.ready

    expect(store.getSession()?.userName).toBe('old-user')

    vi.mocked(port.set).mockRejectedValue(new Error('E_STORAGE_FAILED'))
    store.setSession({
      accessToken: 'at-new',
      refreshToken: 'rt-new',
      sessionKey: 'sk-new',
      userName: 'new-user',
    })
    await store.flush()

    expect(store.getSession()).toBeNull()
    expect(values.has(SESSION_KEY)).toBe(false)

    // 模拟杀进程重启：同一 port / prefs（已无密文）。
    const reopened = createSessionStore(createSecureSessionStorage(secureOptions(port, { legacy })))
    await reopened.flush()
    expect(reopened.getSession()).toBeNull()
  })

  it('排队中的迟到写被 generation 丢弃（登出后不复活）', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { port, values } = createFakePort({ setGate: gate })
    const storage = createSecureSessionStorage(secureOptions(port))
    await storage.ready

    // 先占住队列，让 EXPORT 的写还没开始执行；随后把它移除（generation++）。
    storage.setItem(SESSION_KEY, NEW_SESSION)
    storage.setItem(SIGN_KEY, 'late-sign')
    storage.removeItem(SIGN_KEY)
    release()
    await storage.flush()

    expect(values.get(SESSION_KEY)).toBe(NEW_SESSION)
    expect(values.has(SIGN_KEY)).toBe(false)
    expect(port.set).not.toHaveBeenCalledWith({ key: SIGN_KEY, value: 'late-sign' })
  })

  it('set 后立即 clear：flush 时不会把旧值写回', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const legacy = createMemoryStorage()
    const { port, values } = createFakePort({ setGate: gate })
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))
    await storage.ready

    storage.setItem(SESSION_KEY, NEW_SESSION)
    storage.removeItem(SESSION_KEY)
    release()
    await storage.flush()

    expect(values.has(SESSION_KEY)).toBe(false)
    expect(storage.getItem(SESSION_KEY)).toBeNull()
  })
})

describe('createSecureSessionStorage：读取语义', () => {
  it('密文里的坏 JSON 交给 session store 按「没有」处理，不升级为 unavailable', async () => {
    const { port } = createFakePort({ initial: { [SESSION_KEY]: '{bad json' } })
    const storage = createSecureSessionStorage(secureOptions(port))
    const store = createSessionStore(storage)

    await storage.ready

    expect(storage.status()).toBe('secure')
    expect(store.getSession()).toBeNull()
  })

  it('flush 等到写队列落盘后才 resolve', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { port, values } = createFakePort({ setGate: gate })
    const storage = createSecureSessionStorage(secureOptions(port))
    await storage.ready

    storage.setItem(SESSION_KEY, NEW_SESSION)
    const flushing = storage.flush()
    expect(values.has(SESSION_KEY)).toBe(false)

    release()
    await flushing
    expect(values.get(SESSION_KEY)).toBe(NEW_SESSION)
  })

  it('状态订阅在进入 secure / degraded / unavailable 时收到通知', async () => {
    const { port } = createFakePort()
    const storage = createSecureSessionStorage(secureOptions(port))
    const listener = vi.fn()
    storage.subscribe(listener)

    await storage.ready

    expect(listener).toHaveBeenCalled()
    expect(storage.status()).toBe('secure')
  })
})
