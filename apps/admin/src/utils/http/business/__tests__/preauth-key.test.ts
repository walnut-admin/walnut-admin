import type {
  PreAuthKeyStore,
  StoredPreAuthKeyRecord,
} from '@walnut/client/persistent/preauth-key/index'
import { webcrypto } from 'node:crypto'
import { createP256Provider, verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import { prepareSignV3PreRequest } from '@walnut/sign-sdk/protocol'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createPreAuthRequestSigner,
  generatePreAuthKeyRecord,
  isUsablePreAuthKeyRecord,
  signPreAuthKeyPop,
} from '../preauth-crypto'
import {
  cleanupPreAuthKeysForDeviceChange,
  clearPreAuthKeyForCurrentDevice,
  loadUsablePreAuthKey,
  preparePreAuthKeyForEnrollment,
  resetPreAuthKeyForTests,
  setPreAuthKeyStoreForTests,
} from '../preauth-key'

/**
 * pre-auth B2 客户端纯逻辑（真实 WebCrypto P-256）：
 * - 生成 non-extractable `pk1-` key；记录事实一致性（kid/fp = SPKI 派生）与 TTL；
 * - `preparePreAuthKeyForEnrollment`：新候选登记成功前不落盘 / 复用 / forceNew 轮换 replace /
 *   损坏记录先删再写 / 换 deviceId 清理；
 * - `createPreAuthRequestSigner`：未登录 v3-pre 四头、`v3.pk1-...` 信封、canonical 同源（含
 *   query/wireBody/ticket/UA/deviceId），真实 ECDSA 验签；无 key / 无 deviceId → null（回 v2）；
 * - 登记 PoP 签名 `walnut-preauth-key-pop-v1` 可被真实公钥验证（与 server 同源 builder）。
 */

const DEVICE = 'd1_0123456789abcdef0123456789abcdef'
const UA = 'WalnutAdminPreAuthTest/1.0'
const NOW = 1_800_000_000_000
const provider = createP256Provider()

function createMemoryStore(initial: StoredPreAuthKeyRecord[] = []): PreAuthKeyStore & {
  records: Map<string, unknown>
} {
  const records = new Map<string, unknown>(initial.map((record) => [record.deviceId, record]))
  return {
    records,
    async load(deviceId: string) {
      return records.get(deviceId) ?? null
    },
    async saveIfAbsent(record: StoredPreAuthKeyRecord) {
      const existing = records.get(record.deviceId)
      if (existing !== undefined) return { record: existing, created: false }
      records.set(record.deviceId, record)
      return { record, created: true }
    },
    async replace(expectedKid: string, next: StoredPreAuthKeyRecord) {
      const existing = records.get(next.deviceId) as { kid?: unknown } | undefined
      if (existing === undefined || existing?.kid !== expectedKid) return false
      records.set(next.deviceId, next)
      return true
    },
    async delete(deviceId: string) {
      records.delete(deviceId)
    },
    async listDeviceIds() {
      return [...records.keys()]
    },
    async deleteAllExcept(keepDeviceId: string | null) {
      for (const deviceId of [...records.keys()]) {
        if (deviceId !== keepDeviceId) records.delete(deviceId)
      }
    },
  }
}

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto)
})

beforeEach(() => {
  resetPreAuthKeyForTests()
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('generatePreAuthKeyRecord / isUsablePreAuthKeyRecord：pk1- 事实与不可导出', () => {
  it('生成 non-extractable key；kid=pk1-<spki hash>、fp 一致；过期/换 deviceId 判不可用', async () => {
    const record = await generatePreAuthKeyRecord(DEVICE, { provider, now: NOW })
    expect(record.v).toBe(1)
    expect(record.deviceId).toBe(DEVICE)
    expect(record.kid).toMatch(/^pk1-[\w-]{16}$/)
    expect(record.fp).toMatch(/^[0-9a-f]{64}$/)
    expect(record.expiresAt).toBe(NOW + 30 * 24 * 60 * 60 * 1000)
    const handle = record.material as { extractable: boolean; key: CryptoKey }
    expect(handle.extractable).toBe(false)
    expect(handle.key.extractable).toBe(false)
    await expect(globalThis.crypto.subtle.exportKey('pkcs8', handle.key)).rejects.toThrow()

    expect(isUsablePreAuthKeyRecord(record, DEVICE, NOW)).toBe(true)
    expect(isUsablePreAuthKeyRecord(record, DEVICE, record.expiresAt)).toBe(false)
    expect(isUsablePreAuthKeyRecord(record, 'd1_other', NOW)).toBe(false)
    // 篡改 spki（kid 不再匹配）→ 不可用
    expect(isUsablePreAuthKeyRecord({ ...record, spki: 'AA' }, DEVICE, NOW)).toBe(false)
  })

  it('同一 SPKI 的 pk1 kid 与 sk1 域不同（同 hash 不同前缀）', async () => {
    const record = await generatePreAuthKeyRecord(DEVICE, { provider, now: NOW })
    expect(record.kid).toMatch(/^pk1-/)
    expect(record.kid.startsWith('sk1-')).toBe(false)
  })

  it('signPreAuthKeyPop：PoP 签名可被 pk1 公钥真实验签（域与 v3-pre canonical 分离）', async () => {
    const record = await generatePreAuthKeyRecord(DEVICE, { provider, now: NOW })
    const signature = await signPreAuthKeyPop({
      kid: record.kid,
      fp: record.fp,
      material: record.material,
      deviceId: DEVICE,
      challengeId: `sc_${'a'.repeat(32)}`,
      nonce: 'A'.repeat(43),
      issuedAt: NOW,
      expiresAt: NOW + 120_000,
      provider,
    })
    expect(signature).toMatch(/^[\w-]{86}$/)
    // 与 protocol 独立构建的 PoP 原文对拍（不信任 signPreAuthKeyPop 内部变量）。
    const { buildPreAuthKeyPopRaw } = await import('@walnut/sign-sdk/protocol')
    const raw = buildPreAuthKeyPopRaw({
      purpose: 'register',
      deviceId: DEVICE,
      kid: record.kid,
      alg: 'ES256',
      spkiSha256Hex: record.fp,
      challengeId: `sc_${'a'.repeat(32)}`,
      nonce: 'A'.repeat(43),
      issuedAt: NOW,
      expiresAt: NOW + 120_000,
    })
    expect(await verifyP256Sha256(record.spki, raw, signature)).toBe(true)
    // 换 deviceId 的 PoP 原文应验签失败（deviceId 绑定）。
    const otherRaw = raw.replace(`:${DEVICE}\n`, ':d1_other\n')
    expect(await verifyP256Sha256(record.spki, otherRaw, signature)).toBe(false)
  })
})

describe('preparePreAuthKeyForEnrollment：提交前不落盘 / 复用 / forceNew / 损坏 / 清理', () => {
  it('首次：生成新候选且 persist 前不落盘；persist 后写入；第二次复用同一把', async () => {
    const store = createMemoryStore()
    const handle = await preparePreAuthKeyForEnrollment({ deviceId: DEVICE, store, now: NOW })
    expect(handle?.isNew).toBe(true)
    expect(store.records.has(DEVICE)).toBe(false) // 登记成功前不落盘
    await handle!.persist()
    expect(store.records.get(DEVICE)).toEqual(handle!.record)

    const reused = await preparePreAuthKeyForEnrollment({ deviceId: DEVICE, store, now: NOW + 1 })
    expect(reused?.isNew).toBe(false)
    expect(reused?.record.kid).toBe(handle!.record.kid)
    await reused!.persist()
    expect(store.records.get(DEVICE)).toEqual(handle!.record)
  })

  it('forceNew（RSA 换钥 / reset）：生成新候选，persist 用 replace(oldKid) 切换；失败抛错', async () => {
    const store = createMemoryStore()
    const first = await preparePreAuthKeyForEnrollment({ deviceId: DEVICE, store, now: NOW })
    await first!.persist()
    const rotated = await preparePreAuthKeyForEnrollment({
      deviceId: DEVICE,
      store,
      now: NOW + 10,
      forceNew: true,
    })
    expect(rotated?.isNew).toBe(true)
    expect(rotated?.record.kid).not.toBe(first!.record.kid)
    expect((store.records.get(DEVICE) as StoredPreAuthKeyRecord).kid).toBe(first!.record.kid)
    await rotated!.persist()
    expect((store.records.get(DEVICE) as StoredPreAuthKeyRecord).kid).toBe(rotated!.record.kid)
  })

  it('损坏 / 过期记录：生成新候选；persist 先删旧记录再写（不静默保留损坏）', async () => {
    const corrupt = { v: 1, deviceId: DEVICE, kid: 'pk1-broken', material: null }
    const store = createMemoryStore()
    store.records.set(DEVICE, corrupt)
    const handle = await preparePreAuthKeyForEnrollment({ deviceId: DEVICE, store, now: NOW })
    expect(handle?.isNew).toBe(true)
    await handle!.persist()
    expect((store.records.get(DEVICE) as StoredPreAuthKeyRecord).kid).toBe(handle!.record.kid)

    // 过期记录同样视为缺失（load 会清掉）。
    const expired = { ...handle!.record, expiresAt: NOW + 1 }
    store.records.set(DEVICE, expired)
    await expect(loadUsablePreAuthKey(DEVICE, { store, now: NOW + 2 })).resolves.toBeNull()
    expect(store.records.has(DEVICE)).toBe(false)
  })

  it('无 deviceId → null；clear / 换 deviceId 清理只保留新设备', async () => {
    await expect(preparePreAuthKeyForEnrollment({ deviceId: null })).resolves.toBeNull()
    const store = createMemoryStore()
    const current = await generatePreAuthKeyRecord(DEVICE, { provider, now: NOW })
    const other = await generatePreAuthKeyRecord('d1_other', { provider, now: NOW })
    store.records.set(DEVICE, current)
    store.records.set('d1_other', other)

    setPreAuthKeyStoreForTests(store)
    await cleanupPreAuthKeysForDeviceChange(DEVICE)
    expect([...store.records.keys()]).toEqual([DEVICE])

    await clearPreAuthKeyForCurrentDevice({ deviceId: DEVICE, store })
    expect(store.records.has(DEVICE)).toBe(false)
  })
})

describe('createPreAuthRequestSigner：未登录 v3-pre 头 / canonical / 真实验签', () => {
  it('生成 v3.pk1- 四头；canonical 与 protocol 同源（query/wireBody/ticket/UA/deviceId）；真实 ECDSA 验签通过', async () => {
    const record = await generatePreAuthKeyRecord(DEVICE, { provider, now: NOW })
    const signer = createPreAuthRequestSigner({
      getDeviceId: () => DEVICE,
      loadKey: async () => record,
      getUa: () => UA,
      now: () => NOW,
      nonce: () => 'ab'.repeat(16),
      provider,
    })

    const headers = await signer.sign({
      method: 'POST',
      path: '/auth/opaque/login/start?x=1',
      query: 'a=1&c=%E4%B8%AD',
      wireBody: '{"identifier":"admin"}',
      headers: { 'Content-Type': 'application/json', 'X-Sign-Ticket': 'ticket-1' },
      now: NOW + 5_000,
    })

    expect(headers).not.toBeNull()
    expect(headers!['X-Sign-Version']).toBe('3')
    expect(headers!['X-Sign']).toMatch(/^v3\.pk1-[\w-]{16}\.[\w-]{86}$/)
    expect(headers!['X-Timestamp']).toBe(String(NOW + 5_000))
    expect(headers!['X-Nonce']).toBe('ab'.repeat(16))
    const parsed = /^v3\.(pk1-[\w-]{16})\.([\w-]{86})$/.exec(headers!['X-Sign']!)!
    expect(parsed[1]).toBe(record.kid)

    const expected = prepareSignV3PreRequest(
      {
        method: 'POST',
        path: '/auth/opaque/login/start?x=1',
        query: 'a=1&c=%E4%B8%AD',
        wireBody: '{"identifier":"admin"}',
        headers: { 'Content-Type': 'application/json', 'X-Sign-Ticket': 'ticket-1' },
      },
      { timestamp: NOW + 5_000, nonce: 'ab'.repeat(16), kid: record.kid, deviceId: DEVICE },
      UA,
    )
    expect(expected.target).toEqual({
      path: '/auth/opaque/login/start',
      query: 'x=1&a=1&c=%E4%B8%AD',
    })
    expect(expected.ticketId).toBe('ticket-1')
    expect(expected.contentType).toBe('application/json')
    expect(await verifyP256Sha256(record.spki, expected.raw, parsed[2]!)).toBe(true)

    // deviceId / UA 换掉 → 验签失败（canonical 绑定设备与真实 UA）。
    const otherDevice = prepareSignV3PreRequest(
      {
        method: 'POST',
        path: '/auth/opaque/login/start?x=1',
        query: 'a=1&c=%E4%B8%AD',
        wireBody: '{"identifier":"admin"}',
        headers: { 'Content-Type': 'application/json', 'X-Sign-Ticket': 'ticket-1' },
      },
      { timestamp: NOW + 5_000, nonce: 'ab'.repeat(16), kid: record.kid, deviceId: 'd1_other' },
      UA,
    )
    expect(await verifyP256Sha256(record.spki, otherDevice.raw, parsed[2]!)).toBe(false)
  })

  it('无 deviceId / 无 key / 损坏 / 跨设备记录 → null（调用方回 v2）；每次新 ts+nonce', async () => {
    const record = await generatePreAuthKeyRecord(DEVICE, { provider, now: NOW })
    const base = {
      getDeviceId: () => DEVICE,
      loadKey: async (): Promise<unknown> => record,
      getUa: () => UA,
      provider,
    }
    const noDevice = createPreAuthRequestSigner({ ...base, getDeviceId: () => null })
    await expect(noDevice.sign({ method: 'GET', path: '/' })).resolves.toBeNull()

    const noKey = createPreAuthRequestSigner({ ...base, loadKey: async () => null })
    await expect(noKey.sign({ method: 'GET', path: '/' })).resolves.toBeNull()

    const corrupted = createPreAuthRequestSigner({
      ...base,
      loadKey: async () => ({ ...record, kid: 'pk1-broken' }),
    })
    await expect(corrupted.sign({ method: 'GET', path: '/' })).resolves.toBeNull()

    const otherDeviceRecord = { ...record, deviceId: 'd1_other' }
    const mismatched = createPreAuthRequestSigner({
      ...base,
      loadKey: async () => otherDeviceRecord,
    })
    await expect(mismatched.sign({ method: 'GET', path: '/' })).resolves.toBeNull()

    // 每次调用新 nonce/timestamp（40126 / 40129 重放重签不复用）。
    let tick = 0
    const signer = createPreAuthRequestSigner({
      ...base,
      now: () => NOW + tick * 1000,
      nonce: () => (++tick).toString(16).padStart(32, '0'),
    })
    const first = await signer.sign({ method: 'GET', path: '/' })
    const second = await signer.sign({ method: 'GET', path: '/' })
    expect(first!['X-Nonce']).not.toBe(second!['X-Nonce'])
    expect(first!['X-Timestamp']).not.toBe(second!['X-Timestamp'])
    expect(first!['X-Sign']).not.toBe(second!['X-Sign'])
  })
})
