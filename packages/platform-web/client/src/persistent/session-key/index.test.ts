import type { StoredSessionKey } from '@walnut/session-key-sdk'
import { createP256Provider } from '@walnut/crypto-sdk/p256'
import { validateStoredSessionKey } from '@walnut/session-key-sdk'
import { describe, expect, it } from 'vitest'
import { createFakeVault } from '../idb/__tests__/fake-idb'
import { createIdbSessionKeyStore, SESSION_KEY_STORAGE_PREFIX } from './index'

/**
 * Web 会话 P-256 non-extractable 句柄槽（`vault/keyStore` → `session-key-v1:<sid>`）单测：
 * 真实 WebCrypto（Node 24 `crypto.subtle`）+ fake IDB（多连接共享后端，模拟多标签）。
 * 不触碰真实凭据；断言与设备 RSA 槽独立、CAS、损坏记录原样返回（由 SDK 判 key-lost）。
 */

const SID = '0123456789abcdef0123456789abcdef'
const NOW = 1_800_000_000_000
const provider = createP256Provider()

async function makeRecord(sid = SID): Promise<StoredSessionKey> {
  const pair = await provider.generateKeyPair({ extractablePrivate: false })
  return {
    v: 1,
    sid,
    kid: pair.kid,
    alg: 'ES256',
    spki: pair.spki,
    fp: pair.fp,
    createdAt: NOW,
    expiresAt: NOW + 30 * 24 * 60 * 60 * 1000,
    material: pair.privateKey,
    state: 'active',
  }
}

describe('createIdbSessionKeyStore：独立槽 / 非可导出句柄 / CAS / 多标签', () => {
  it('写入后 load 返回同一 non-extractable CryptoKey 句柄；不覆盖设备 RSA / vault keyring 槽', async () => {
    const fake = createFakeVault({
      'rsa-key-pair-v2': { v: 2, kid: 'rsa2-deadbeef', privateKey: {} },
      'vault-keyring-v2': { revision: 1 },
    })
    const store = createIdbSessionKeyStore(fake.connect())
    const record = await makeRecord()

    expect(record.material).toBeInstanceOf(Object)
    expect((record.material as CryptoKey).extractable).toBe(false)
    await expect(
      globalThis.crypto.subtle.exportKey('pkcs8', record.material as CryptoKey),
    ).rejects.toThrow()

    await expect(store.load(SID)).resolves.toBeNull()
    await expect(store.saveIfAbsent(record)).resolves.toMatchObject({ created: true })
    const loaded = await store.load(SID)
    expect(loaded?.kid).toBe(record.kid)
    expect(loaded?.sid).toBe(SID)
    expect((loaded?.material as CryptoKey).extractable).toBe(false)
    expect(loaded?.material).toBe(record.material)

    // 设备 RSA 槽未被触碰。
    expect(fake.values.get('rsa-key-pair-v2')).toEqual({
      v: 2,
      kid: 'rsa2-deadbeef',
      privateKey: {},
    })
    expect(fake.values.get('vault-keyring-v2')).toEqual({ revision: 1 })
    expect([...fake.values.keys()]).toEqual(
      expect.arrayContaining([
        'rsa-key-pair-v2',
        'vault-keyring-v2',
        `${SESSION_KEY_STORAGE_PREFIX}${SID}`,
      ]),
    )
  })

  it('多标签并发 saveIfAbsent：只留一份（CAS），loser 采用 winner；listSids 只列会话 key', async () => {
    const fake = createFakeVault({ 'rsa-key-pair-v2': { v: 2 } })
    const tabA = createIdbSessionKeyStore(fake.connect())
    const tabB = createIdbSessionKeyStore(fake.connect())
    const [first, second] = await Promise.all([makeRecord(), makeRecord()])

    const [a, b] = await Promise.all([tabA.saveIfAbsent(first), tabB.saveIfAbsent(second)])
    expect(a.created).toBe(true)
    expect(b.created).toBe(false)
    expect(a.record.kid).toBe(b.record.kid)
    expect([first.kid, second.kid]).toContain(a.record.kid)
    expect(await tabA.load(SID)).toMatchObject({ kid: a.record.kid })
    await expect(tabA.listSids()).resolves.toEqual([SID])

    // 另一个 sid 的记录也独立存储；clearAllExcept 场景可按 listSids 枚举。
    const otherSid = 'fedcba9876543210fedcba9876543210'
    await tabA.saveIfAbsent(await makeRecord(otherSid))
    await expect(tabA.listSids()).resolves.toEqual([SID, otherSid])
  })

  it('replace 是 kid CAS：期望 kid 不符 → false 且不改写；相符 → true', async () => {
    const fake = createFakeVault()
    const store = createIdbSessionKeyStore(fake.connect())
    const record = await makeRecord()
    await store.saveIfAbsent(record)

    const next = { ...record, state: 'pending' as const }
    await expect(store.replace('sk1-0000000000000000', next)).resolves.toBe(false)
    expect((await store.load(SID))?.state).toBe('active')

    await expect(store.replace(record.kid, { ...record, state: 'pending' })).resolves.toBe(true)
    expect((await store.load(SID))?.state).toBe('pending')
  })

  it('delete 只删该 sid；listSids / 空槽边界', async () => {
    const fake = createFakeVault({ 'rsa-key-pair-v2': { v: 2 } })
    const store = createIdbSessionKeyStore(fake.connect())
    await store.saveIfAbsent(await makeRecord())

    await store.delete(SID)
    await expect(store.load(SID)).resolves.toBeNull()
    await expect(store.listSids()).resolves.toEqual([])
    expect(fake.values.get('rsa-key-pair-v2')).toEqual({ v: 2 })
    await expect(store.delete(SID)).resolves.toBeUndefined()
  })

  it('损坏记录原样返回（不静默覆盖）：validateStoredSessionKey 判 key-lost / 修复路径可识别', async () => {
    const corrupt = { v: 1, sid: SID, kid: 'sk1-broken', material: undefined }
    const fake = createFakeVault({ [`${SESSION_KEY_STORAGE_PREFIX}${SID}`]: corrupt })
    const store = createIdbSessionKeyStore(fake.connect())

    await expect(store.load(SID)).resolves.toEqual(corrupt)
    // 存储层不校验；SDK 校验发现问题（manager 不会把损坏记录当 active，也不会自动覆盖）。
    const issues = validateStoredSessionKey(corrupt as unknown as StoredSessionKey, SID)
    expect(issues.length).toBeGreaterThan(0)

    // 存储层只做 kid CAS，不解释记录：期望 kid 不匹配 → replace 失败不覆盖。
    // （损坏记录在 manager 的 inspectRecord 处就判 key-lost，不会走到 replace。）
    const replacement = await makeRecord()
    await expect(store.replace('sk1-not-the-corrupt-kid', replacement)).resolves.toBe(false)
    // saveIfAbsent 也不覆盖已有（哪怕损坏）记录，返回原记录交给 manager 判 key-lost。
    const written = await store.saveIfAbsent(replacement)
    expect(written.created).toBe(false)
    expect(written.record).toEqual(corrupt)
  })
})
