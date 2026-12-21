import type { StoredPreAuthKeyRecord } from './index'
import { createP256Provider } from '@walnut/crypto-sdk/p256'
import { describe, expect, it } from 'vitest'
import { createFakeVault } from '../idb/__tests__/fake-idb'
import {
  createIdbPreAuthKeyStore,
  isValidStoredPreAuthKeyRecord,
  PREAUTH_KEY_STORAGE_PREFIX,
  PREAUTH_KEY_TTL_MS,
} from './index'

/**
 * Web 设备级 pre-auth P-256 槽（`preauth-p256-v1:<deviceId>`）单测：真实 WebCrypto
 * non-extractable + fake IDB。与设备 RSA / 会话 `sk1` 槽独立；CAS / 多标签 / 损坏原样返回。
 */

const DEVICE = 'd1_0123456789abcdef0123456789abcdef'
const OTHER_DEVICE = 'd1_fedcba9876543210fedcba9876543210'
const NOW = 1_800_000_000_000
const provider = createP256Provider()

function hexOf(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

function base64UrlOf(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function makeRecord(deviceId = DEVICE): Promise<StoredPreAuthKeyRecord> {
  const pair = await provider.generateKeyPair({ extractablePrivate: false })
  const der = Uint8Array.from(atob(pair.spki.replace(/-/g, '+').replace(/_/g, '/')), (char) =>
    char.charCodeAt(0),
  )
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', der))
  return {
    v: 1,
    deviceId,
    kid: `pk1-${base64UrlOf(digest.slice(0, 12))}`,
    alg: 'ES256',
    spki: pair.spki,
    fp: hexOf(digest),
    material: pair.privateKey,
    createdAt: NOW,
    expiresAt: NOW + PREAUTH_KEY_TTL_MS,
  }
}

describe('createIdbPreAuthKeyStore：独立槽 / non-extractable 句柄 / CAS / 多标签', () => {
  it('写入后 load 返回同一 non-extractable CryptoKey；不覆盖 RSA / sk1 / keyring 槽', async () => {
    const fake = createFakeVault({
      'rsa-key-pair-v2': { v: 2, kid: 'rsa2-deadbeef' },
      'session-key-v1:0123456789abcdef0123456789abcdef': { v: 1, kid: 'sk1-x' },
      'vault-keyring-v2': { revision: 1 },
    })
    const store = createIdbPreAuthKeyStore(fake.connect())
    const record = await makeRecord()

    const material = record.material as { extractable: boolean; key: CryptoKey }
    expect(material.extractable).toBe(false)
    expect(material.key.extractable).toBe(false)
    await expect(globalThis.crypto.subtle.exportKey('jwk', material.key)).rejects.toThrow()
    expect(isValidStoredPreAuthKeyRecord(record, DEVICE)).toBe(true)
    expect(isValidStoredPreAuthKeyRecord(record, OTHER_DEVICE)).toBe(false)

    await expect(store.load(DEVICE)).resolves.toBeNull()
    await expect(store.saveIfAbsent(record)).resolves.toMatchObject({ created: true })
    const loaded = await store.load(DEVICE)
    expect(isValidStoredPreAuthKeyRecord(loaded, DEVICE)).toBe(true)
    expect((loaded as StoredPreAuthKeyRecord).material).toBe(record.material)

    // 其它槽未被触碰；只新增 preauth 自己的 key。
    expect(fake.values.get('rsa-key-pair-v2')).toEqual({ v: 2, kid: 'rsa2-deadbeef' })
    expect(fake.values.has('session-key-v1:0123456789abcdef0123456789abcdef')).toBe(true)
    expect(fake.values.get('vault-keyring-v2')).toEqual({ revision: 1 })
    await expect(store.listDeviceIds()).resolves.toEqual([DEVICE])
    expect(fake.values.has(`${PREAUTH_KEY_STORAGE_PREFIX}${DEVICE}`)).toBe(true)
  })

  it('多标签并发 saveIfAbsent：只留一份（CAS），loser 采用 winner', async () => {
    const fake = createFakeVault()
    const tabA = createIdbPreAuthKeyStore(fake.connect())
    const tabB = createIdbPreAuthKeyStore(fake.connect())
    const [first, second] = await Promise.all([makeRecord(), makeRecord()])

    const [a, b] = await Promise.all([tabA.saveIfAbsent(first), tabB.saveIfAbsent(second)])
    expect(a.created).toBe(true)
    expect(b.created).toBe(false)
    expect((a.record as StoredPreAuthKeyRecord).kid).toBe((b.record as StoredPreAuthKeyRecord).kid)
    expect([first.kid, second.kid]).toContain((a.record as StoredPreAuthKeyRecord).kid)
  })

  it('replace 是 kid CAS（同 deviceId）：期望不符 → false；相符 → true', async () => {
    const fake = createFakeVault()
    const store = createIdbPreAuthKeyStore(fake.connect())
    const record = await makeRecord()
    await store.saveIfAbsent(record)
    const next = await makeRecord()

    await expect(store.replace(record.kid, next)).resolves.toBe(true)
    expect(((await store.load(DEVICE)) as StoredPreAuthKeyRecord).kid).toBe(next.kid)
    await expect(store.replace(record.kid, record)).resolves.toBe(false)
    expect(((await store.load(DEVICE)) as StoredPreAuthKeyRecord).kid).toBe(next.kid)
  })

  it('按 deviceId 删除 / deleteAllExcept：换 deviceId 时清旧记录、保留当前', async () => {
    const fake = createFakeVault()
    const store = createIdbPreAuthKeyStore(fake.connect())
    const current = await makeRecord(DEVICE)
    const old = await makeRecord(OTHER_DEVICE)
    await store.saveIfAbsent(old)
    await store.saveIfAbsent(current)
    await expect(store.listDeviceIds()).resolves.toEqual([OTHER_DEVICE, DEVICE])

    await store.deleteAllExcept(DEVICE)
    await expect(store.listDeviceIds()).resolves.toEqual([DEVICE])
    await expect(store.load(OTHER_DEVICE)).resolves.toBeNull()
    await expect(store.load(DEVICE)).resolves.toEqual(current)

    await store.delete(DEVICE)
    await expect(store.listDeviceIds()).resolves.toEqual([])
  })

  it('损坏记录原样返回（不静默覆盖），结构校验判无效', async () => {
    const corrupt = { v: 1, deviceId: DEVICE, kid: 'pk1-broken', material: null }
    const fake = createFakeVault({ [`${PREAUTH_KEY_STORAGE_PREFIX}${DEVICE}`]: corrupt })
    const store = createIdbPreAuthKeyStore(fake.connect())

    await expect(store.load(DEVICE)).resolves.toEqual(corrupt)
    expect(isValidStoredPreAuthKeyRecord(corrupt, DEVICE)).toBe(false)
    const written = await store.saveIfAbsent(await makeRecord())
    expect(written.created).toBe(false)
    expect(written.record).toEqual(corrupt)
  })
})
