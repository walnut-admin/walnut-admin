import type { SecureSessionStorageOptions, SecureStoragePort } from './secure-storage'
import { assertKid, assertNamespace, buildRecordAad } from '@walnut/storage-sdk'
import { describe, expect, it, vi } from 'vitest'
import {
  createSecureSessionStorage,
  SECURE_STORAGE_AAD_NAMESPACE,
  SECURE_STORAGE_KEY_KID,
  SECURE_STORAGE_PROTOCOL_VERSION,
  secureStorageAad,
} from './secure-storage'
import { createSessionStore, SESSION_STORAGE_KEYS } from './session'
import { createMemoryStorage } from './storage'

const SESSION_KEY = SESSION_STORAGE_KEYS.SESSION
const SIGN_KEY = SESSION_STORAGE_KEYS.SIGN_CREDENTIALS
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

interface NativeRecord {
  /** 原生 GCM 实际使用的 AAD：旧记录 = key 名；新记录 = storage-sdk 记录 v2 规范 AAD。 */
  aad: string
  value: string
}

/**
 * 模拟「AAD 真的参与 Keystore AEAD」的原生端口：
 * · `get/set` 带 `aad` 时用该 AAD；缺省用 key 名（旧 JS / 旧 v1 记录）；
 * · AAD 与记录不符 = 解密失败（抛 E_DECRYPT_FAILED，绝不回退明文）；
 * · 记录值仍是传给原生的明文 JSON（原生层做 AEAD，JS 不做第二层加密）。
 */
function createAadEnforcingPort(initial: Record<string, NativeRecord> = {}) {
  const records = new Map<string, NativeRecord>(Object.entries(initial))
  let setError: Error | null = null
  const sets: Array<{ key: string; value: string; aad?: string }> = []
  const gets: Array<{ key: string; aad?: string }> = []
  const port: SecureStoragePort = {
    isAvailable: vi.fn(async () => ({
      available: true,
      protocolVersion: SECURE_STORAGE_PROTOCOL_VERSION,
    })),
    selfTest: vi.fn(async () => ({ ok: true })),
    get: vi.fn(async (options: { key: string; aad?: string }) => {
      gets.push(options)
      const record = records.get(options.key)
      if (record === undefined) return { value: null }
      const expected = options.aad ?? options.key
      if (record.aad !== expected) {
        throw new Error('E_DECRYPT_FAILED')
      }
      return { value: record.value }
    }),
    set: vi.fn(async (options: { key: string; value: string; aad?: string }) => {
      sets.push(options)
      if (setError !== null) throw setError
      records.set(options.key, { aad: options.aad ?? options.key, value: options.value })
    }),
    remove: vi.fn(async ({ key }: { key: string }) => {
      records.delete(key)
    }),
  }
  return {
    port,
    records,
    sets,
    gets,
    failSets: (error: Error | null) => {
      setError = error
    },
  }
}

function secureOptions(
  port: SecureStoragePort,
  overrides: Partial<SecureSessionStorageOptions> = {},
): SecureSessionStorageOptions {
  return { port, isNative: true, isDev: false, timeoutMs: 0, ...overrides }
}

describe('storage-sdk AAD 适配（mobile native adapter）', () => {
  it('secureStorageAad = buildRecordAad 规范 AAD：绑定 namespace / 记录 key / kid / version / alg / exp', () => {
    expect(() => assertNamespace(SECURE_STORAGE_AAD_NAMESPACE)).not.toThrow()
    expect(() => assertKid(SECURE_STORAGE_KEY_KID)).not.toThrow()
    expect(SECURE_STORAGE_AAD_NAMESPACE).toBe('walnut-mobile.secure-store')
    expect(SECURE_STORAGE_KEY_KID).toBe('k1-android-keystore')

    const sessionAad = secureStorageAad(SESSION_KEY)
    expect(sessionAad).toBe(
      JSON.stringify([
        'walnut-storage-record-v2',
        'walnut-mobile.secure-store',
        SESSION_KEY,
        'k1-android-keystore',
        2,
        'AES-256-GCM',
        null,
      ]),
    )
    expect(
      Array.from(
        buildRecordAad({
          namespace: SECURE_STORAGE_AAD_NAMESPACE,
          recordKey: SESSION_KEY,
          kid: SECURE_STORAGE_KEY_KID,
          version: 2,
          alg: 'AES-256-GCM',
          exp: null,
        }),
      ),
    ).toEqual(Array.from(new TextEncoder().encode(sessionAad)))

    // 每个存储键的 AAD 不同（recordKey 绑定）；也不等于旧的「AAD = key 名」。
    expect(secureStorageAad(SIGN_KEY)).not.toBe(sessionAad)
    expect(sessionAad).not.toBe(SESSION_KEY)
  })

  it('新写：原生记录 AAD = 规范 AAD（不是 key 名）；值仍是原生单层 AEAD，重开后经 sessionStore 可读', async () => {
    const { port, records, sets } = createAadEnforcingPort()
    const storage = createSecureSessionStorage(secureOptions(port))
    const store = createSessionStore(storage)

    await expect(storage.ready).resolves.toBe('secure')
    store.setSession({
      accessToken: 'at-new',
      refreshToken: 'rt-new',
      sessionKey: 'sk-new',
      userName: 'new-user',
    })
    await store.flush()

    const record = records.get(SESSION_KEY)
    expect(record?.aad).toBe(secureStorageAad(SESSION_KEY))
    expect(record?.aad).not.toBe(SESSION_KEY)
    expect(record?.value).toBe(NEW_SESSION) // 原生层做 AEAD；JS 不做第二层加密 / 不改值形状
    expect(sets[sets.length - 1]).toEqual({
      key: SESSION_KEY,
      value: NEW_SESSION,
      aad: secureStorageAad(SESSION_KEY),
    })

    // 杀进程重开：新实例按 v2 AAD 读，sessionStore 正常恢复（refresh 协议 / 存储 key 未变）。
    const reopened = createSessionStore(createSecureSessionStorage(secureOptions(port)))
    await reopened.flush()
    expect(reopened.getSession()).toEqual({
      accessToken: 'at-new',
      refreshToken: 'rt-new',
      sessionKey: 'sk-new',
      userName: 'new-user',
    })
  })

  it('设备 RSA 私钥槽：同一 v2 AAD（recordKey 绑定）→ 重开可读；clearAuthSession / 登出不清设备密钥', async () => {
    const DEVICE_KEY = SESSION_STORAGE_KEYS.DEVICE_RSA_KEY
    const { port, records } = createAadEnforcingPort()
    const storage = createSecureSessionStorage(secureOptions(port))
    const store = createSessionStore(storage)
    await expect(storage.ready).resolves.toBe('secure')

    const deviceRecord = JSON.stringify({
      v: 1,
      publicKeyPem: 'pub',
      privateKeyPem: 'priv',
      createdAt: 1,
    })
    expect(store.setDeviceRsaKey(deviceRecord)).toBe(true)
    await store.flush()

    // 新增设备密钥走现成安全槽 + 规范 AAD；AAD 绑定 key（与 SESSION 的 AAD 不同）。
    expect(records.get(DEVICE_KEY)).toEqual({
      aad: secureStorageAad(DEVICE_KEY),
      value: deviceRecord,
    })
    expect(records.get(DEVICE_KEY)?.aad).not.toBe(SESSION_KEY)

    // 杀进程重开：新 storage / store 按 v2 AAD 恢复设备 RSA 记录。
    const reopened = createSessionStore(createSecureSessionStorage(secureOptions(port)))
    await reopened.flush()
    expect(reopened.getDeviceRsaKey()).toBe(deviceRecord)

    // 会话边界 clearAuthSession 只清会话级 key；设备 RSA 私钥记录保留。
    reopened.clearAuthSession()
    await reopened.flush()
    expect(reopened.getDeviceRsaKey()).toBe(deviceRecord)
    expect(records.get(DEVICE_KEY)?.value).toBe(deviceRecord)
  })

  it('旧 walnut_secure_store_v1 记录（AAD = key 名）可读并迁移到 v2 AAD；再启动只走 v2', async () => {
    const { port, records, sets, gets } = createAadEnforcingPort({
      [SESSION_KEY]: { aad: SESSION_KEY, value: OLD_SESSION },
      [SIGN_KEY]: {
        aad: SIGN_KEY,
        value: '{"signKey":"k","signKeyId":"kid","expiresAt":1}',
      },
    })
    const storage = createSecureSessionStorage(secureOptions(port))

    await expect(storage.ready).resolves.toBe('secure')
    expect(storage.getItem(SESSION_KEY)).toBe(OLD_SESSION)
    expect(storage.getItem(SIGN_KEY)).toBe('{"signKey":"k","signKeyId":"kid","expiresAt":1}')

    // 回写 v2 AAD（存储值 / key 不变）。
    expect(records.get(SESSION_KEY)).toEqual({
      aad: secureStorageAad(SESSION_KEY),
      value: OLD_SESSION,
    })
    expect(records.get(SIGN_KEY)?.aad).toBe(secureStorageAad(SIGN_KEY))
    expect(
      sets.some((call) => call.key === SESSION_KEY && call.aad === secureStorageAad(SESSION_KEY)),
    ).toBe(true)

    // 再次启动：v2 AAD 直接命中，不再回退 legacy 读取。
    const again = createAadEnforcingPort(
      Object.fromEntries([...records.entries()].map(([key, record]) => [key, { ...record }])),
    )
    const reopened = createSecureSessionStorage(secureOptions(again.port))
    await expect(reopened.ready).resolves.toBe('secure')
    expect(reopened.getItem(SESSION_KEY)).toBe(OLD_SESSION)
    expect(again.gets.some((call) => call.aad === undefined)).toBe(false)
    // 首次（旧记录）确实走了 v2 → 失败 → legacy 回退。
    expect(
      gets.some((call) => call.key === SESSION_KEY && call.aad === secureStorageAad(SESSION_KEY)),
    ).toBe(true)
  })

  it('aad 绑定记录 key：v2 / v1 密文搬到别的存储键 ⇒ 解密失败、不返回明文、不删原值', async () => {
    const v2Port = createAadEnforcingPort()
    const writer = createSessionStore(createSecureSessionStorage(secureOptions(v2Port.port)))
    await writer.flush()
    writer.setSession({
      accessToken: 'at-new',
      refreshToken: 'rt-new',
      sessionKey: 'sk-new',
      userName: 'new-user',
    })
    await writer.flush()
    const v2Record = v2Port.records.get(SESSION_KEY)

    // 把 SESSION 的 v2 密文搬到 EXPORT 名下（原生 prefs key 改了，密文/AAD 没变）。
    const copiedV2 = createAadEnforcingPort({ [SIGN_KEY]: { ...(v2Record as NativeRecord) } })
    const v2Storage = createSecureSessionStorage(secureOptions(copiedV2.port))
    await expect(v2Storage.ready).resolves.toBe('degraded')
    expect(v2Storage.getItem(SESSION_KEY)).toBeNull()
    expect(v2Storage.getItem(SIGN_KEY)).toBeNull()
    expect(copiedV2.records.get(SIGN_KEY)).toEqual(v2Record) // fail-closed 保留旧值

    // 旧 v1 密文（AAD = SESSION key 名）搬到 EXPORT 名下 ⇒ v2 读 / legacy 读都失败。
    const copiedV1 = createAadEnforcingPort({
      [SIGN_KEY]: { aad: SESSION_KEY, value: OLD_SESSION },
    })
    const v1Storage = createSecureSessionStorage(secureOptions(copiedV1.port))
    await expect(v1Storage.ready).resolves.toBe('degraded')
    expect(v1Storage.getItem(SIGN_KEY)).toBeNull()
    expect(copiedV1.records.get(SIGN_KEY)).toEqual({ aad: SESSION_KEY, value: OLD_SESSION })
  })

  // 原生 SecureStore.get 在 AAD 不符 / 密文损坏时只抛 E_DECRYPT_FAILED，不再 reset 清空
  // （旧 v1 记录还要靠另一套 AAD 读取迁移）；这里 fake 的“抛错但不清理”与修复后的原生一致。
  it('aad 元数据被篡改（kid 不符）/ 未知 aad ⇒ 双读失败、degraded、保留记录', async () => {
    const wrongKidAad = buildRecordAad({
      namespace: SECURE_STORAGE_AAD_NAMESPACE,
      recordKey: SESSION_KEY,
      kid: 'k2-someothergeneration',
      version: 2,
      alg: 'AES-256-GCM',
      exp: null,
    })
    const { port, records } = createAadEnforcingPort({
      [SESSION_KEY]: { aad: new TextDecoder().decode(wrongKidAad), value: OLD_SESSION },
    })
    const storage = createSecureSessionStorage(secureOptions(port))
    await expect(storage.ready).resolves.toBe('degraded')
    expect(storage.getItem(SESSION_KEY)).toBeNull()
    expect(records.get(SESSION_KEY)?.value).toBe(OLD_SESSION)
  })

  it('旧记录迁移写失败：本次仍返回已解出的旧值并标 degraded；旧记录保留，恢复后下次启动迁移成功', async () => {
    const { port, records, failSets } = createAadEnforcingPort({
      [SESSION_KEY]: { aad: SESSION_KEY, value: OLD_SESSION },
    })
    failSets(new Error('E_STORAGE_FAILED'))

    const storage = createSecureSessionStorage(secureOptions(port))
    await expect(storage.ready).resolves.toBe('degraded')
    expect(storage.getItem(SESSION_KEY)).toBe(OLD_SESSION)
    expect(records.get(SESSION_KEY)).toEqual({ aad: SESSION_KEY, value: OLD_SESSION })

    // 恢复后重启：旧记录仍在 → 迁移到 v2 AAD → secure。
    failSets(null)
    const reopened = createSecureSessionStorage(secureOptions(port))
    await expect(reopened.ready).resolves.toBe('secure')
    expect(reopened.getItem(SESSION_KEY)).toBe(OLD_SESSION)
    expect(records.get(SESSION_KEY)).toEqual({
      aad: secureStorageAad(SESSION_KEY),
      value: OLD_SESSION,
    })
  })

  it('旧 localStorage 明文迁移：写入原生时直接带规范 AAD，随后按 v2 AAD 读回', async () => {
    const legacy = createMemoryStorage({ [SESSION_KEY]: OLD_SESSION })
    const { port, records, sets } = createAadEnforcingPort()
    const storage = createSecureSessionStorage(secureOptions(port, { legacy }))

    await expect(storage.ready).resolves.toBe('secure')
    expect(legacy.getItem(SESSION_KEY)).toBeNull()
    expect(records.get(SESSION_KEY)).toEqual({
      aad: secureStorageAad(SESSION_KEY),
      value: OLD_SESSION,
    })
    expect(
      sets.some((call) => call.key === SESSION_KEY && call.aad === secureStorageAad(SESSION_KEY)),
    ).toBe(true)
    expect(storage.getItem(SESSION_KEY)).toBe(OLD_SESSION)
  })

  it('原生写失败时 fail-closed：清缓存 / 删旧密文，不回退明文（与既有语义一致）', async () => {
    const { port, records } = createAadEnforcingPort({
      [SESSION_KEY]: { aad: secureStorageAad(SESSION_KEY), value: OLD_SESSION },
    })
    const storage = createSessionStore(createSecureSessionStorage(secureOptions(port)))
    await storage.flush()
    expect(storage.getSession()?.userName).toBe('old-user')

    vi.mocked(port.set).mockRejectedValue(new Error('E_STORAGE_FAILED'))
    storage.setSession({
      accessToken: 'at-new',
      refreshToken: 'rt-new',
      sessionKey: 'sk-new',
      userName: 'new-user',
    })
    await storage.flush()

    expect(storage.getSession()).toBeNull()
    expect(records.has(SESSION_KEY)).toBe(false) // 旧密文被删，重启不复活旧账号
  })
})
