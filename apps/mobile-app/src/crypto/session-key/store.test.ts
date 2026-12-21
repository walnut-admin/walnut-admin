import type { StoredSessionKey } from '@walnut/session-key-sdk'
import { validateStoredSessionKey } from '@walnut/session-key-sdk'
import { describe, expect, it } from 'vitest'
import { createMemoryStorage } from '@/session/storage'
import { createFakeIdbFactory } from './__tests__/fake-idb'
import {
  corruptedSessionKeyRecord,
  createEncryptedSessionKeyStore,
  createIndexedDbSessionKeyStore,
  MOBILE_SESSION_KEY_STORAGE_KEY,
  probeIndexedDbSessionKeyStore,
} from './store'

/**
 * 存储适配单测：
 * - 加密存储（pure-js 路径）：CAS / 损坏不覆盖 / 写入失败 fail-closed；
 * - IndexedDB（webcrypto 路径）：用最小 fake IDBFactory 跑真实事务流程 + `structuredClone`
 *   —— 断言 non-extractable `CryptoKey` 句柄经结构化克隆后仍不可导出且可签名（不是 mock 掉加密）。
 */

const SID_A = 'a'.repeat(32)
const SID_B = 'b'.repeat(32)

function fakeRecord(
  sid: string,
  kid: string,
  extra: Partial<StoredSessionKey> = {},
): StoredSessionKey {
  return {
    v: 1,
    sid,
    kid,
    alg: 'ES256',
    spki: `spki-${kid}`,
    fp: 'f'.repeat(64),
    createdAt: 1,
    expiresAt: 2,
    material: { kind: 'test-material', kid },
    state: 'active',
    ...extra,
  }
}

/* -------------------------------------------------------------------------- */
/* 加密存储（pure-js 路径）                                                       */
/* -------------------------------------------------------------------------- */

describe('createEncryptedSessionKeyStore（pure-js 记录 → 加密安全存储槽）', () => {
  it('saveIfAbsent / load / listSids / replace CAS / delete，写后 flush', async () => {
    let flushes = 0
    const storage = {
      ...createMemoryStorage(),
      flush: async () => {
        flushes += 1
      },
    }
    const store = createEncryptedSessionKeyStore({ storage })
    const record = fakeRecord(SID_A, 'sk1-aaaaaaaaaaaaaaaa')

    await expect(store.load(SID_A)).resolves.toBeNull()
    const saved = await store.saveIfAbsent(record)
    expect(saved).toEqual({ record, created: true })
    expect(flushes).toBe(1)
    await expect(store.load(SID_A)).resolves.toEqual(record)
    await expect(store.listSids()).resolves.toEqual([SID_A])

    // 已存在 → 返回 winner（不覆盖）。
    const duplicate = await store.saveIfAbsent(fakeRecord(SID_A, 'sk1-bbbbbbbbbbbbbbbb'))
    expect(duplicate.created).toBe(false)
    expect(duplicate.record.kid).toBe('sk1-aaaaaaaaaaaaaaaa')

    // CAS：expectedKid 不匹配 → false，记录不变。
    await expect(
      store.replace('sk1-wrong', fakeRecord(SID_A, 'sk1-cccccccccccccccc')),
    ).resolves.toBe(false)
    const next = fakeRecord(SID_A, 'sk1-cccccccccccccccc')
    await expect(store.replace('sk1-aaaaaaaaaaaaaaaa', next)).resolves.toBe(true)
    await expect(store.load(SID_A)).resolves.toEqual(next)

    await store.delete(SID_A)
    await expect(store.load(SID_A)).resolves.toBeNull()
    await expect(store.listSids()).resolves.toEqual([])
  })

  it('独立 sid 互不影响；只 JSON 写入指定安全槽，不碰其它键', async () => {
    const storage = createMemoryStorage()
    const store = createEncryptedSessionKeyStore({ storage })
    await store.saveIfAbsent(fakeRecord(SID_A, 'sk1-aaaaaaaaaaaaaaaa'))
    await store.saveIfAbsent(fakeRecord(SID_B, 'sk1-bbbbbbbbbbbbbbbb'))
    await expect(store.listSids()).resolves.toEqual([SID_A, SID_B])
    await store.delete(SID_A)
    await expect(store.listSids()).resolves.toEqual([SID_B])
    const raw = storage.getItem(MOBILE_SESSION_KEY_STORAGE_KEY)
    expect(raw).not.toBeNull()
    expect(raw).toContain(SID_B)
    expect(raw).not.toContain(SID_A)
    expect(JSON.parse(raw!) as { v: number }).toMatchObject({ v: 1 })
  })

  it('损坏 JSON → 判丢钥（校验失败），不静默当无记录', async () => {
    const storage = createMemoryStorage({ [MOBILE_SESSION_KEY_STORAGE_KEY]: '{not-json' })
    const store = createEncryptedSessionKeyStore({ storage })
    const loaded = await store.load(SID_A)
    expect(loaded).not.toBeNull()
    expect(validateStoredSessionKey(loaded, SID_A).length).toBeGreaterThan(0)
    expect(corruptedSessionKeyRecord(SID_A).kid).toBe('')
    await expect(store.listSids()).resolves.toEqual([])
  })

  it('底层安全存储不可写（setItem=false）→ 抛错，不假装成功', async () => {
    const reference = createMemoryStorage()
    const storage = {
      getItem: reference.getItem,
      setItem: () => false,
      removeItem: reference.removeItem,
    }
    const store = createEncryptedSessionKeyStore({ storage })
    await expect(store.saveIfAbsent(fakeRecord(SID_A, 'sk1-aaaaaaaaaaaaaaaa'))).rejects.toThrow(
      /not writable/,
    )
  })
})

/* -------------------------------------------------------------------------- */
/* IndexedDB（webcrypto 路径）                                                  */
/* -------------------------------------------------------------------------- */

describe('createIndexedDbSessionKeyStore（webcrypto 句柄 → IDB 结构化克隆）', () => {
  it('真实 non-extractable CryptoKey 经结构化克隆持久化，重开后仍可签名且不可导出为 JWK', async () => {
    const factory = createFakeIdbFactory().factory
    const store = createIndexedDbSessionKeyStore({ factory })

    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ])
    const record: StoredSessionKey = {
      ...fakeRecord(SID_A, 'sk1-aaaaaaaaaaaaaaaa'),
      material: pair.privateKey,
    }
    await store.saveIfAbsent(record)
    store.close()

    // 模拟 reload：新 store 实例读同一 IDB。
    const reopened = createIndexedDbSessionKeyStore({ factory })
    const loaded = await reopened.load(SID_A)
    expect(loaded).not.toBeNull()
    const material = loaded!.material as CryptoKey
    expect(material.extractable).toBe(false)
    const message = new TextEncoder().encode('idb-persisted-key-sign')
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      material,
      message,
    )
    const verified = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.publicKey,
      signature,
      message,
    )
    expect(verified).toBe(true)
    // non-extractable 句柄不可导出（与 crypto-sdk 的 fail-closed 同口径）。
    await expect(crypto.subtle.exportKey('jwk', material)).rejects.toThrow()
    reopened.close()
  })

  it('saveIfAbsent / replace CAS / delete / listSids 与事务内读判写', async () => {
    const factory = createFakeIdbFactory().factory
    const store = createIndexedDbSessionKeyStore({ factory })
    const record = fakeRecord(SID_A, 'sk1-aaaaaaaaaaaaaaaa')
    await expect(store.load(SID_A)).resolves.toBeNull()
    const first = await store.saveIfAbsent(record)
    expect(first.created).toBe(true)
    const second = await store.saveIfAbsent(fakeRecord(SID_A, 'sk1-bbbbbbbbbbbbbbbb'))
    expect(second.created).toBe(false)
    expect(second.record.kid).toBe('sk1-aaaaaaaaaaaaaaaa')
    await expect(store.listSids()).resolves.toEqual([SID_A])
    await expect(
      store.replace('sk1-nope', fakeRecord(SID_A, 'sk1-cccccccccccccccc')),
    ).resolves.toBe(false)
    const next = fakeRecord(SID_A, 'sk1-cccccccccccccccc')
    await expect(store.replace('sk1-aaaaaaaaaaaaaaaa', next)).resolves.toBe(true)
    expect((await store.load(SID_A))?.kid).toBe('sk1-cccccccccccccccc')
    await store.delete(SID_A)
    await expect(store.load(SID_A)).resolves.toBeNull()
    await expect(store.listSids()).resolves.toEqual([])
    store.close()
  })

  it('iDB 不可用 / open 失败 → 操作抛错（上层 → store-unavailable / 选择 pure-js），探针返回 false', async () => {
    await expect(createIndexedDbSessionKeyStore({ factory: null }).load(SID_A)).rejects.toThrow(
      /unavailable/,
    )
    const broken = createFakeIdbFactory()
    broken.raw.failOpen = true
    await expect(
      createIndexedDbSessionKeyStore({ factory: broken.factory }).load(SID_A),
    ).rejects.toThrow(/open failed/)
    await expect(probeIndexedDbSessionKeyStore({ factory: broken.factory })).resolves.toBe(false)
    await expect(probeIndexedDbSessionKeyStore({ factory: null })).resolves.toBe(false)
  })

  it('探针做真写读删（不触碰真实记录库）：正常 factory → true', async () => {
    const fake = createFakeIdbFactory()
    await expect(probeIndexedDbSessionKeyStore({ factory: fake.factory })).resolves.toBe(true)
  })
})
