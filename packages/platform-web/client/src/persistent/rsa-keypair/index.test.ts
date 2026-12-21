import type { DeviceRsaKeyPairError } from './index'
import {
  aesGcmEncrypt,
  bytesToBase64,
  decryptResponseField,
  encodeV1ResponseEnvelope,
  wrapV1KeyMaterial,
} from '@walnut/crypto-sdk'
import { describe, expect, it } from 'vitest'
import { createFakeVault } from '../idb/__tests__/fake-idb'
import {
  createDeviceRsaKeyPairStore,
  DEVICE_RSA_KEYPAIR_STORAGE_KEY,
  generateDeviceRsaKeyPairCandidate,
  isDeviceRsaKeyPairError,
  isValidDeviceRsaKeyPairRecord,
} from './index'

/**
 * Web 设备 RSA non-extractable 槽位（`vault/keyStore` → `rsa-key-pair-v2`）单测。
 * 真实 WebCrypto（Node 24 `crypto.subtle`）+ fake IDB；不触碰真实凭据，不落盘密钥。
 * 只有新装单一形态（无 pending / 旧 PEM / 双读）。
 */

async function sealResponseFor(publicKeyPem: string, plaintext: string): Promise<string> {
  const key = new Uint8Array(32).fill(7)
  const iv = new Uint8Array(12).fill(9)
  const { ct, tag } = await aesGcmEncrypt({ key, plaintext, iv })
  const wrapped = await wrapV1KeyMaterial({ key, iv, tag }, publicKeyPem)
  return encodeV1ResponseEnvelope({
    cipher: bytesToBase64(ct),
    key: wrapped,
  })
}

describe('generateDeviceRsaKeyPairCandidate：唯一形态即 non-extractable', () => {
  it('private extractable=false 且 exportKey 被拒绝；public PEM 可导出/用于服务端响应加密', async () => {
    const record = await generateDeviceRsaKeyPairCandidate()

    expect(record.v).toBe(2)
    expect(record.kid).toMatch(/^rsa2-[0-9a-f]{16}$/)
    expect(record.publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----')).toBe(true)
    expect(record.privateKey.type).toBe('private')
    expect(record.privateKey.extractable).toBe(false)
    await expect(globalThis.crypto.subtle.exportKey('pkcs8', record.privateKey)).rejects.toThrow()
    await expect(globalThis.crypto.subtle.exportKey('jwk', record.privateKey)).rejects.toThrow()

    const encoded = await sealResponseFor(record.publicKeyPem, 'non-extractable-device-key')
    await expect(decryptResponseField(encoded, record.privateKey)).resolves.toBe(
      'non-extractable-device-key',
    )
    expect(isValidDeviceRsaKeyPairRecord(record)).toBe(true)
  })

  it('tTL 默认 30 天（新装单一 TTL；没有迁移状态）', async () => {
    const now = 1_700_000_000_000
    const record = await generateDeviceRsaKeyPairCandidate({ now: () => now })
    expect(record.createdAt).toBe(now)
    expect(record.expiresAt).toBe(now + 30 * 24 * 60 * 60 * 1000)
    expect(Object.keys(record).sort()).toEqual(
      ['createdAt', 'expiresAt', 'kid', 'privateKey', 'publicKeyPem', 'v'].sort(),
    )
  })
})

describe('createDeviceRsaKeyPairStore：CAS 写入 / 读取 / 过期 / 损坏', () => {
  it('createIfAbsent 首次写入，第二次并发（两标签）均返回同一把 key，只写一次', async () => {
    const fake = createFakeVault()
    const [first, second] = await Promise.all([
      generateDeviceRsaKeyPairCandidate(),
      generateDeviceRsaKeyPairCandidate(),
    ])
    const [tabA, tabB] = [
      createDeviceRsaKeyPairStore(fake.connect()),
      createDeviceRsaKeyPairStore(fake.connect()),
    ]

    const [a, b] = await Promise.all([tabA.createIfAbsent(first), tabB.createIfAbsent(second)])
    expect(a.kid).toBe(b.kid)
    expect([first.kid, second.kid]).toContain(a.kid)
    expect(fake.writes).toEqual([DEVICE_RSA_KEYPAIR_STORAGE_KEY])
    expect(fake.transactions()).toBe(2)

    // 重开连接仍读到同一把（CryptoKey 句柄 + 公钥 PEM）
    const reloaded = await createDeviceRsaKeyPairStore(fake.connect()).load()
    expect(reloaded?.kid).toBe(a.kid)
    expect(reloaded?.privateKey.extractable).toBe(false)
    expect(reloaded?.publicKeyPem).toBe(a.publicKeyPem)
  })

  it('remove 以 kid CAS：不匹配返回 false，匹配才删除；无参 remove 清槽位', async () => {
    const fake = createFakeVault()
    const store = createDeviceRsaKeyPairStore(fake.connect())
    const record = await generateDeviceRsaKeyPairCandidate()
    await store.createIfAbsent(record)

    await expect(store.remove('rsa2-other')).resolves.toBe(false)
    await expect(store.load()).resolves.toMatchObject({ kid: record.kid })
    await expect(store.remove(record.kid)).resolves.toBe(true)
    await expect(store.load()).resolves.toBeNull()

    const second = await generateDeviceRsaKeyPairCandidate()
    await store.createIfAbsent(second)
    await expect(store.remove()).resolves.toBe(true)
    await expect(store.load()).resolves.toBeNull()
  })

  it('过期记录 load 返回 null 并清掉（30 天 TTL）', async () => {
    const fake = createFakeVault()
    let now = 1_000
    const store = createDeviceRsaKeyPairStore(fake.connect(), { now: () => now })
    const record = await generateDeviceRsaKeyPairCandidate({
      now: () => now,
      ttlMs: 100,
    })
    await store.createIfAbsent(record)
    await expect(store.load()).resolves.toMatchObject({ kid: record.kid })

    now = 1_100
    await expect(store.load()).resolves.toBeNull()
    expect(fake.values.has(DEVICE_RSA_KEYPAIR_STORAGE_KEY)).toBe(false)
  })

  it('includeExpired: true 返回过期记录且不删槽位（设备身份 SDK 旧钥 proof 续期用）', async () => {
    const fake = createFakeVault()
    let now = 1_000
    const store = createDeviceRsaKeyPairStore(fake.connect(), { now: () => now })
    const record = await generateDeviceRsaKeyPairCandidate({ now: () => now, ttlMs: 100 })
    await store.createIfAbsent(record)

    now = 1_100
    await expect(store.load({ includeExpired: true })).resolves.toMatchObject({
      kid: record.kid,
      publicKeyPem: record.publicKeyPem,
    })
    // 过期记录仍留在槽位：SDK 先用旧私钥做旧钥 proof（换钥），绝不先删旧钥。
    expect(fake.values.has(DEVICE_RSA_KEYPAIR_STORAGE_KEY)).toBe(true)
    // 默认 load 行为不变：仍返回 null 并清掉。
    await expect(store.load()).resolves.toBeNull()
    expect(fake.values.has(DEVICE_RSA_KEYPAIR_STORAGE_KEY)).toBe(false)
  })

  it('损坏 / 可导出私钥记录被拒绝（不静默使用），remove 后可重建', async () => {
    const fake = createFakeVault({
      [DEVICE_RSA_KEYPAIR_STORAGE_KEY]: { v: 2, kid: 'rsa2-deadbeef', status: 'active' },
    })
    const store = createDeviceRsaKeyPairStore(fake.connect())
    const error = await store.load().catch((reason: unknown) => reason)
    expect(isDeviceRsaKeyPairError(error)).toBe(true)
    expect((error as DeviceRsaKeyPairError).code).toBe('corrupt')
    expect((error as Error).message).not.toContain('deadbeef')

    // 可导出的私钥（旧类型 / 篡改）绝不能被当作 v2 记录使用
    const extractable = await globalThis.crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['encrypt', 'decrypt'],
    )
    expect(
      isValidDeviceRsaKeyPairRecord({
        v: 2,
        kid: 'rsa2-0000000000000000',
        publicKeyPem: '-----BEGIN PUBLIC KEY-----\nAA==\n-----END PUBLIC KEY-----',
        privateKey: extractable.privateKey,
        createdAt: 1,
        expiresAt: 2,
      }),
    ).toBe(false)

    await store.remove()
    await expect(store.load()).resolves.toBeNull()
  })
})
