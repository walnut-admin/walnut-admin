import type { P256PrivateKeyInput } from '@walnut/crypto-sdk/p256-purejs'
import type { StoredSessionKey } from '@walnut/session-key-sdk'
import { randomBytes } from 'node:crypto'
import { verifyP256Sha256 } from '@walnut/crypto-sdk/p256-purejs'
import { SessionKeyError } from '@walnut/session-key-sdk'
import { isEncodedRecord } from '@walnut/storage-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getStorageVault,
  MINIAPP_CREDENTIAL_STORAGE_KEYS,
  prepareStorageVault,
  SESSION_KEY_STORAGE_KEY,
  wxEncryptedStorage,
} from '@/utils/storage-crypto'
import { createMiniAppSessionKeyStore } from '../session-key-store'
import { createMemoryStorage, createTestP256Provider, TEST_SID } from './test-session-key-harness'

/**
 * 会话 P-256 封存槽单测：真实 pure-JS provider（noble）+ 内存/加密存储。
 * 重点：句柄不序列化、JWK 封存 + 冷启动导入复原、CAS / 删除、损坏 → key-lost（不静默覆盖）。
 */

async function makeRecord(
  provider: ReturnType<typeof createTestP256Provider>,
  sid = TEST_SID,
  overrides: Partial<StoredSessionKey> = {},
): Promise<StoredSessionKey> {
  const pair = await provider.generateKeyPair({ extractablePrivate: false })
  return {
    v: 1,
    sid,
    kid: pair.kid,
    alg: 'ES256',
    spki: pair.spki,
    fp: pair.fp,
    createdAt: 1_000,
    expiresAt: 2_000,
    material: pair.privateKey,
    state: 'pending',
    ...overrides,
  }
}

function installWxStub() {
  const map = new Map<string, string>()
  const files = new Map<string, string>()
  vi.stubGlobal('wx', {
    env: { USER_DATA_PATH: '/session-key-store-test' },
    getFileSystemManager: () => ({
      readFileSync: (path: string) => {
        const value = files.get(path)
        if (value === undefined) throw new Error('no such file or directory')
        return value
      },
      writeFileSync: (path: string, value: string) => {
        files.set(path, value)
      },
      renameSync: (from: string, to: string) => {
        const value = files.get(from)
        if (value === undefined) throw new Error('no such file')
        files.set(to, value)
        files.delete(from)
      },
      unlinkSync: (path: string) => {
        files.delete(path)
      },
    }),
    getRandomValues: (input: {
      length: number
      success: (result: { randomValues: ArrayBuffer }) => void
    }) => {
      const bytes = randomBytes(input.length)
      input.success({
        randomValues: bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer,
      })
    },
    getStorageSync: (key: string) => map.get(key) ?? '',
    setStorageSync: (key: string, value: string) => {
      map.set(key, value)
    },
    removeStorageSync: (key: string) => {
      map.delete(key)
    },
  })
  return { map, files }
}

function resetWxStorageState(): void {
  getStorageVault().closeMemory()
  wxEncryptedStorage.clearMemory()
}

afterEach(() => {
  try {
    resetWxStorageState()
  } catch {
    // 某些用例故意拿掉 wx：清理失败不影响断言。
  }
  vi.unstubAllGlobals()
})

describe('miniapp 会话密钥封存槽（session-key-store）', () => {
  it('saveIfAbsent → 只落公开事实 + JWK 封存；新 store / 新 provider 冷启动导入后可签名验签', async () => {
    const provider = createTestP256Provider()
    const storage = createMemoryStorage()
    const store = createMiniAppSessionKeyStore({ provider, storage, prepare: async () => true })
    const record = await makeRecord(provider)

    const saved = await store.saveIfAbsent(record)
    expect(saved.created).toBe(true)
    expect(saved.record.kid).toBe(record.kid)

    const raw = storage.map.get(SESSION_KEY_STORAGE_KEY) ?? ''
    expect(raw).not.toBe('')
    const parsed = JSON.parse(raw) as {
      v: number
      records: Record<string, Record<string, unknown>>
    }
    expect(parsed.v).toBe(1)
    const sealed = parsed.records[TEST_SID]!
    expect(sealed.material).toBeUndefined()
    expect(sealed.privateKey).toBeUndefined()
    expect((sealed.jwk as { d?: string }).d).toMatch(/^[\w-]{40,}$/)
    expect(sealed.spki).toBe(record.spki)
    expect(sealed.state).toBe('pending')

    // 冷启动：全新 store + 全新 provider 实例（句柄来自 WeakMap，旧句柄不能复用）。
    const coldProvider = createTestP256Provider()
    const coldStore = createMiniAppSessionKeyStore({
      provider: coldProvider,
      storage,
      prepare: async () => true,
    })
    const loaded = await coldStore.load(TEST_SID)
    expect(loaded).not.toBeNull()
    expect(loaded!.kid).toBe(record.kid)
    expect(loaded!.material).toBeDefined()
    expect(loaded!.state).toBe('pending')

    // 真实验签：导入的句柄签出的 ES256 签名可被公钥验证。
    const signature = await coldProvider.sign({
      privateKey: loaded!.material as P256PrivateKeyInput,
      message: 'hello-v3',
    })
    await expect(verifyP256Sha256(loaded!.spki, 'hello-v3', signature)).resolves.toBe(true)
    await expect(verifyP256Sha256(loaded!.spki, 'tampered', signature)).resolves.toBe(false)
  })

  it('saveIfAbsent 已存在 → 返回 winner（不覆盖）；replace 按 expectedKid CAS', async () => {
    const provider = createTestP256Provider()
    const storage = createMemoryStorage()
    const store = createMiniAppSessionKeyStore({ provider, storage, prepare: async () => true })
    const first = await makeRecord(provider)
    await store.saveIfAbsent(first)

    const second = await makeRecord(provider)
    const again = await store.saveIfAbsent(second)
    expect(again.created).toBe(false)
    expect(again.record.kid).toBe(first.kid)

    await expect(
      store.replace('sk1-0000000000000000', { ...first, state: 'active' }),
    ).resolves.toBe(false)
    await expect(store.replace(first.kid, { ...first, state: 'active' })).resolves.toBe(true)
    expect((await store.load(TEST_SID))?.state).toBe('active')
    // CAS 失败不得改写磁盘上的 kid / state。
    expect((await store.load(TEST_SID))?.kid).toBe(first.kid)
  })

  it('在途轮换候选（rotation.material）同样封存 / 解封，可独立签名验签', async () => {
    const provider = createTestP256Provider()
    const storage = createMemoryStorage()
    const store = createMiniAppSessionKeyStore({ provider, storage, prepare: async () => true })
    const active = await makeRecord(provider)
    const next = await makeRecord(provider)
    const record: StoredSessionKey = {
      ...active,
      state: 'active',
      rotation: {
        kid: next.kid,
        alg: 'ES256',
        spki: next.spki,
        fp: next.fp,
        createdAt: 1_500,
        expiresAt: 2_500,
        material: next.material,
        previousKid: active.kid,
        startedAt: 1_500,
      },
    }
    await store.saveIfAbsent(record)

    const coldProvider = createTestP256Provider()
    const coldStore = createMiniAppSessionKeyStore({
      provider: coldProvider,
      storage,
      prepare: async () => true,
    })
    const loaded = await coldStore.load(TEST_SID)
    expect(loaded?.rotation?.kid).toBe(next.kid)
    expect(loaded?.rotation?.material).toBeDefined()
    const signature = await coldProvider.sign({
      privateKey: loaded!.rotation!.material as P256PrivateKeyInput,
      message: 'rotate-pop',
    })
    await expect(verifyP256Sha256(next.spki, 'rotate-pop', signature)).resolves.toBe(true)
  })

  it('delete / listSids（含空槽清理）', async () => {
    const provider = createTestP256Provider()
    const storage = createMemoryStorage()
    const store = createMiniAppSessionKeyStore({ provider, storage, prepare: async () => true })
    const sidA = 'a'.repeat(32)
    const sidB = 'b'.repeat(32)
    await store.saveIfAbsent(await makeRecord(provider, sidA))
    await store.saveIfAbsent(await makeRecord(provider, sidB))

    expect((await store.listSids()).sort()).toEqual([sidA, sidB].sort())
    await store.delete(sidA)
    expect(await store.load(sidA)).toBeNull()
    expect(await store.listSids()).toEqual([sidB])
    await store.delete(sidB)
    expect(await store.listSids()).toEqual([])
    // 最后一条删除后整个 storage key 一并移除（不留下空壳）。
    expect(storage.map.has(SESSION_KEY_STORAGE_KEY)).toBe(false)
  })

  it('损坏记录（坏 JSON / 缺 jwk / 公钥事实被替换）→ key-lost，不静默覆盖', async () => {
    const provider = createTestP256Provider()
    const storage = createMemoryStorage()
    const store = createMiniAppSessionKeyStore({ provider, storage, prepare: async () => true })

    storage.map.set(SESSION_KEY_STORAGE_KEY, 'not-json')
    await expect(store.load(TEST_SID)).rejects.toMatchObject({
      name: 'SessionKeyError',
      code: 'key-lost',
    })

    // listSids 是清理路径：损坏槽直接清掉、返回空。
    await expect(store.listSids()).resolves.toEqual([])
    expect(storage.map.has(SESSION_KEY_STORAGE_KEY)).toBe(false)

    // 缺 jwk。
    storage.map.set(
      SESSION_KEY_STORAGE_KEY,
      JSON.stringify({
        v: 1,
        records: { [TEST_SID]: { sid: TEST_SID, kid: 'sk1-aaaaaaaaaaaaaaaa', spki: 'x', fp: 'y' } },
      }),
    )
    await expect(store.load(TEST_SID)).rejects.toMatchObject({ code: 'key-lost' })

    // 公钥事实被替换：用另一把 key 的 spki / fp / kid，但保留原 jwk → 导入后事实不一致。
    storage.map.delete(SESSION_KEY_STORAGE_KEY)
    const original = await makeRecord(provider)
    const other = await makeRecord(provider)
    await store.saveIfAbsent(original)
    const raw = JSON.parse(storage.map.get(SESSION_KEY_STORAGE_KEY)!) as {
      records: Record<string, Record<string, unknown>>
    }
    raw.records[TEST_SID]!.spki = other.spki
    raw.records[TEST_SID]!.fp = other.fp
    raw.records[TEST_SID]!.kid = other.kid
    storage.map.set(SESSION_KEY_STORAGE_KEY, JSON.stringify(raw))
    await expect(store.load(TEST_SID)).rejects.toBeInstanceOf(SessionKeyError)
    await expect(store.load(TEST_SID)).rejects.toMatchObject({ code: 'key-lost' })

    // delete 对损坏槽容错（重登清收）：整槽清空。
    storage.map.set(SESSION_KEY_STORAGE_KEY, 'still-broken')
    await expect(store.delete(TEST_SID)).resolves.toBeUndefined()
    expect(storage.map.has(SESSION_KEY_STORAGE_KEY)).toBe(false)
  })

  it('真实 wxEncryptedStorage：落盘为 storage-sdk v2 密文（不含 JWK 明文）；清内存后冷启动可恢复并签名', async () => {
    const env = installWxStub()
    resetWxStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)

    const provider = createTestP256Provider()
    // 默认 storage = wxEncryptedStorage、默认 prepare = prepareStorageVault。
    const store = createMiniAppSessionKeyStore({ provider })
    const record = await makeRecord(provider)
    const saved = await store.saveIfAbsent(record)
    expect(saved.created).toBe(true)

    const raw = env.map.get(SESSION_KEY_STORAGE_KEY) ?? ''
    expect(isEncodedRecord(raw)).toBe(true)
    // 密文里不能出现私钥 JWK / kid / spki 明文（整条记录 AES-GCM 加密，AAD 绑定本存储键）。
    expect(raw).not.toContain('"jwk"')
    expect(raw).not.toContain('"d"')
    expect(raw).not.toContain(record.kid)
    expect(raw).not.toContain(record.spki)

    // 密文解密后能看到封存的 JWK（由 storage-crypto 负责加密；槽本身不接触 keyring）。
    const plain = wxEncryptedStorage.getItem(SESSION_KEY_STORAGE_KEY) ?? ''
    expect(plain).toContain('"jwk"')
    expect(plain).not.toContain('"material"')

    // 冷启动 / onHide 之后：清明文缓存 + keyring 内存，重新 prepare 后解密 + 导入复原。
    resetWxStorageState()
    await expect(prepareStorageVault()).resolves.toBe(true)
    const coldProvider = createTestP256Provider()
    const coldStore = createMiniAppSessionKeyStore({ provider: coldProvider })
    const loaded = await coldStore.load(TEST_SID)
    expect(loaded?.kid).toBe(record.kid)
    const signature = await coldProvider.sign({
      privateKey: loaded!.material as P256PrivateKeyInput,
      message: 'cold',
    })
    await expect(verifyP256Sha256(loaded!.spki, 'cold', signature)).resolves.toBe(true)

    // 凭据根密钥轮换会重加密该槽（不把会话私钥遗漏在旧 kid 下）。
    expect(MINIAPP_CREDENTIAL_STORAGE_KEYS).toContain(SESSION_KEY_STORAGE_KEY)
  })

  it('vault 未就绪 → store-unavailable（不把「读不到」当「没有记录」）', async () => {
    const provider = createTestP256Provider()
    const storage = createMemoryStorage()
    const store = createMiniAppSessionKeyStore({
      provider,
      storage,
      prepare: async () => false,
    })
    await expect(store.load(TEST_SID)).rejects.toMatchObject({
      name: 'SessionKeyError',
      code: 'store-unavailable',
    })
    await expect(store.listSids()).rejects.toMatchObject({ code: 'store-unavailable' })
  })
})
