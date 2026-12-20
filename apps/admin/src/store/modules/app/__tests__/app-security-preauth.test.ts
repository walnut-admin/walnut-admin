import type {
  PreAuthKeyStore,
  StoredPreAuthKeyRecord,
} from '@walnut/client/persistent/preauth-key/index'
import type { DeviceRsaKeyPairRecord } from '@walnut/client/persistent/rsa-keypair/index'
import { Buffer } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { generateDeviceRsaKeyPairCandidate } from '@walnut/client/persistent/rsa-keypair/index'
import { verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import { buildPreAuthKeyPopRaw, preAuthKeyFingerprint } from '@walnut/sign-sdk/protocol'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanupPreAuthKeysForDeviceChange,
  resetPreAuthKeyForTests,
  setPreAuthKeyStoreForTests,
} from '@/utils/http/business/preauth-key'
import { hydrateAppSecurityStorage, useAppStoreSecurity } from '../app-security'

/**
 * pre-auth B2 启动/重置/换钥登记编排（app-security，真实 WebCrypto RSA/P-256 + 模拟 server
 * challenge/initial，含 P-256 PoP 真实验签）：
 * - 旧装（有 RSA、无 pk1）→ 同 RSA force 登记 preAuthKey；
 * - 已有 pk1 → boot 跳过（0 RTT）；
 * - 登记失败（40099）→ 新候选不落盘；下次 / 40125 可重试；
 * - R2-B reset：清本地旧 pk1 → RSA 重登记 → 用新 pk1 重登记（旧 kid 不再使用）；
 * - R2-B rotate：RSA 换钥成功 → 换新 pk1（旧 pk1 被替换）；失败不换本地 pk1。
 */

const DEVICE = 'd1_0123456789abcdef0123456789abcdef'
const NOW = 1_800_000_000_000

const h = vi.hoisted(() => ({
  deviceId: 'd1_0123456789abcdef0123456789abcdef' as string | null,
  rsaRecord: null as DeviceRsaKeyPairRecord | null,
  failInitial: false,
  challengeCalls: [] as Array<{ pub: string; force: boolean; preAuth?: unknown }>,
  initialCalls: [] as Array<{
    rsaPubKey: string
    force: boolean
    challengeId: string
    nonce: string
    previousNonce?: string
    preAuthKey?: { kid: string; alg: string; publicKey: string; signature?: string }
  }>,
  resetCalls: 0,
  rsaRegistered: null as string | null,
  preauthKid: null as string | null,
  pending: new Map<
    string,
    {
      pub: string
      force: boolean
      nonce: string
      previousNonce?: string
      previousPub?: string
      preAuth?: { kid: string; alg: string; publicKey: string }
      issuedAt: number
      expiresAt: number
    }
  >(),
}))

vi.mock('@/store/modules/app/app-geo-ip', () => ({
  useAppStoreGeoIP: () => ({ getDeviceId: h.deviceId }),
}))

vi.mock('@/store/modules/user/session-marker', () => ({ setSessionMarker: vi.fn() }))

vi.mock('@/api/security/sign', () => ({
  signChallengeAPI: async (
    rsaPubKey: string,
    force = false,
    preAuthKey?: { kid: string; alg: string; publicKey: string },
  ) => {
    h.challengeCalls.push({
      pub: rsaPubKey,
      force,
      ...(preAuthKey === undefined ? {} : { preAuth: preAuthKey }),
    })
    const { randomBytes, randomUUID, publicEncrypt, constants } = await import('node:crypto')
    const nonce = randomBytes(16).toString('base64url')
    const encrypt = (pub: string, value: string) =>
      publicEncrypt(
        { key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
        Buffer.from(value, 'utf8'),
      ).toString('base64')
    const challengeId = `cid-${randomUUID()}`
    const issuedAt = NOW + h.challengeCalls.length * 10
    const expiresAt = issuedAt + 120_000
    const previousRequired = force && h.rsaRegistered !== null && h.rsaRegistered !== rsaPubKey
    const previousNonce = previousRequired ? randomBytes(16).toString('base64url') : undefined
    h.pending.set(challengeId, {
      pub: rsaPubKey,
      force,
      nonce,
      ...(previousNonce === undefined
        ? {}
        : { previousNonce, previousPub: h.rsaRegistered ?? undefined }),
      ...(preAuthKey === undefined ? {} : { preAuth: preAuthKey }),
      issuedAt,
      expiresAt,
    })
    return {
      challengeId,
      challenge: encrypt(rsaPubKey, nonce),
      issuedAt,
      expiresAt,
      ...(previousRequired && h.rsaRegistered !== null
        ? { previousChallenge: encrypt(h.rsaRegistered, previousNonce!) }
        : {}),
    }
  },

  signInitialAPI: async (input: {
    rsaPubKey: string
    force: boolean
    challengeId: string
    nonce: string
    previousNonce?: string
    preAuthKey?: { kid: string; alg: string; publicKey: string; signature?: string }
  }) => {
    h.initialCalls.push(input)
    const record = h.pending.get(input.challengeId)
    h.pending.delete(input.challengeId)
    const fail = (reason: string) => {
      throw Object.assign(new Error(reason), { code: 40099 })
    }
    if (record === undefined) fail('unknown challenge')
    if (record!.pub !== input.rsaPubKey) fail('challenge pubkey mismatch')
    if (record!.force !== input.force) fail('challenge force mismatch')
    if (record!.nonce !== input.nonce) fail('invalid proof of possession nonce')
    if (record!.previousNonce !== undefined && record!.previousNonce !== input.previousNonce) {
      fail('previous nonce mismatch')
    }
    if (record!.preAuth !== undefined || input.preAuthKey !== undefined) {
      const binding = record!.preAuth
      const submitted = input.preAuthKey
      if (binding === undefined || submitted === undefined) fail('preAuthKey pairing mismatch')
      if (
        binding!.kid !== submitted!.kid ||
        binding!.alg !== submitted!.alg ||
        binding!.publicKey !== submitted!.publicKey
      ) {
        fail('preAuthKey mismatch')
      }
      if (typeof submitted!.signature !== 'string') fail('missing preAuth signature')
      const raw = buildPreAuthKeyPopRaw({
        purpose: 'register',
        deviceId: h.deviceId ?? '',
        kid: submitted!.kid,
        alg: 'ES256',
        spkiSha256Hex: preAuthKeyFingerprint(submitted!.publicKey),
        challengeId: input.challengeId,
        nonce: record!.nonce,
        issuedAt: record!.issuedAt,
        expiresAt: record!.expiresAt,
      })
      const ok = await verifyP256Sha256(submitted!.publicKey, raw, submitted!.signature!)
      if (!ok) fail('pre-auth key proof of possession invalid')
    }
    if (h.failInitial) fail('forced failure')
    if (input.preAuthKey !== undefined) h.preauthKid = input.preAuthKey.kid
    else if (h.rsaRegistered !== null && h.rsaRegistered !== input.rsaPubKey) h.preauthKid = null
    h.rsaRegistered = input.rsaPubKey
    return true
  },

  signResetAPI: async () => {
    h.resetCalls += 1
    h.rsaRegistered = null
    h.preauthKid = null
    return true
  },

  signAesKeyAPI: async () => {
    // `/aes-key` 返回 v1 响应信封（RSA-OAEP key blob + AES-256-GCM cipher）：解包归设备身份 SDK，
    // 用当前已登记公钥封给本机设备私钥解。明文 aesKey 需满足 SDK 校验（URL-safe 16–128）。
    const { randomBytes, publicEncrypt, constants, createCipheriv } = await import('node:crypto')
    const plaintext = 'aes-key-012345678901234567890123456789012345'
    const aesKey = randomBytes(32)
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', aesKey, iv)
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    const blob = Buffer.concat([aesKey, iv, tag])
    const wrapped = publicEncrypt(
      {
        key: h.rsaRegistered as string,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      blob,
    )
    const envelope = Buffer.from(
      JSON.stringify({ cipher: ct.toString('base64'), key: wrapped.toString('base64') }),
      'utf8',
    ).toString('base64')
    return { aesKey: envelope, hkdfInfo: 'hkdf-info' }
  },
}))

vi.mock('@walnut/client/persistent/storage/async', async () => {
  const { ref } = await import('vue')
  return { useAppStorageAsync: async () => ref('') }
})

vi.mock('@walnut/client/persistent/rsa-keypair/index', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@walnut/client/persistent/rsa-keypair/index')>()
  return {
    ...actual,
    getDeviceRsaKeyPairStore: async () => ({
      async load() {
        return h.rsaRecord
      },
      async createIfAbsent(candidate: DeviceRsaKeyPairRecord) {
        if (h.rsaRecord === null) h.rsaRecord = candidate
        return h.rsaRecord
      },
      async remove() {
        h.rsaRecord = null
        return true
      },
    }),
  }
})

function createMemoryPreAuthStore(): PreAuthKeyStore & { records: Map<string, unknown> } {
  const records = new Map<string, unknown>()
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

let store: ReturnType<typeof createMemoryPreAuthStore>

beforeAll(async () => {
  vi.stubGlobal('crypto', webcrypto)
})

beforeEach(async () => {
  vi.clearAllMocks()
  h.deviceId = DEVICE
  h.rsaRecord = await generateDeviceRsaKeyPairCandidate()
  h.failInitial = false
  h.challengeCalls = []
  h.initialCalls = []
  h.resetCalls = 0
  h.rsaRegistered = null
  h.preauthKid = null
  h.pending.clear()
  resetPreAuthKeyForTests()
  store = createMemoryPreAuthStore()
  setPreAuthKeyStoreForTests(store)
  await hydrateAppSecurityStorage()
  await useAppStoreSecurity().refreshDeviceRsaKeyPairFromStorage()
})

describe('app-security pre-auth 登记（RSA challenge/initial + preAuthKey）', () => {
  it('旧装（有 RSA、无 pk1）→ 同 RSA force 登记 preAuthKey；真实 PoP 验签；落盘 non-extractable 记录', async () => {
    h.rsaRegistered = h.rsaRecord!.publicKeyPem
    const security = useAppStoreSecurity()

    await security.ensurePreAuthKeyEnrolledAtBoot()

    expect(h.challengeCalls).toHaveLength(1)
    expect(h.challengeCalls[0]).toMatchObject({ pub: h.rsaRecord!.publicKeyPem, force: true })
    const binding = h.challengeCalls[0]!.preAuth as { kid: string; alg: string; publicKey: string }
    expect(binding.kid).toMatch(/^pk1-/)
    expect(binding.alg).toBe('ES256')

    expect(h.initialCalls).toHaveLength(1)
    expect(h.initialCalls[0]).toMatchObject({
      rsaPubKey: h.rsaRecord!.publicKeyPem,
      force: true,
      preAuthKey: { kid: binding.kid, alg: 'ES256', publicKey: binding.publicKey },
    })
    expect(h.initialCalls[0]!.preAuthKey?.signature).toMatch(/^[\w-]{86}$/)
    expect(h.initialCalls[0]!.nonce).not.toBe('')

    const local = store.records.get(DEVICE) as StoredPreAuthKeyRecord
    expect(local.kid).toBe(binding.kid)
    expect((local.material as { extractable: boolean }).extractable).toBe(false)
    expect(h.preauthKid).toBe(binding.kid)

    // 已有本地 pk1 → boot 跳过（0 RTT）。
    await security.ensurePreAuthKeyEnrolledAtBoot()
    expect(h.challengeCalls).toHaveLength(1)
    expect(h.initialCalls).toHaveLength(1)
  })

  it('登记失败（40099）→ 新候选不落盘；boot 抛出（由 setupSign 捕获），之后可重试成功', async () => {
    h.rsaRegistered = h.rsaRecord!.publicKeyPem
    h.failInitial = true
    const security = useAppStoreSecurity()

    await expect(security.ensurePreAuthKeyRegistered()).rejects.toMatchObject({ code: 40099 })
    expect(store.records.has(DEVICE)).toBe(false)

    h.failInitial = false
    h.challengeCalls = []
    h.initialCalls = []
    await security.ensurePreAuthKeyRegistered()
    expect(store.records.has(DEVICE)).toBe(true)
    expect(h.initialCalls).toHaveLength(1)
  })

  it('r2-b reset：清旧 pk1 → RSA 重登记 → 新 pk1 重登记（旧 kid 作废，新 kid 落盘）', async () => {
    h.rsaRegistered = h.rsaRecord!.publicKeyPem
    const security = useAppStoreSecurity()
    await security.ensurePreAuthKeyEnrolledAtBoot()
    const oldKid = (store.records.get(DEVICE) as StoredPreAuthKeyRecord).kid

    h.challengeCalls = []
    h.initialCalls = []
    await security.resetSignKey()

    expect(h.resetCalls).toBe(1)
    expect(h.rsaRegistered).toBe(h.rsaRecord!.publicKeyPem)
    // 1) 普通 RSA 登记（不带 preAuthKey）；2) 新 pk1 force 登记（带 preAuthKey）。
    expect(h.challengeCalls).toHaveLength(2)
    expect((h.challengeCalls[0]!.preAuth as unknown) === undefined).toBe(true)
    expect(h.challengeCalls[1]!.force).toBe(true)
    expect(h.challengeCalls[1]!.preAuth).toBeDefined()
    expect(h.initialCalls).toHaveLength(2)
    expect(h.initialCalls[0]!.preAuthKey).toBeUndefined()
    const newKid = h.initialCalls[1]!.preAuthKey!.kid
    expect(newKid).not.toBe(oldKid)
    expect((store.records.get(DEVICE) as StoredPreAuthKeyRecord).kid).toBe(newKid)
    expect(h.preauthKid).toBe(newKid)
  })

  it('r2-b rotate：RSA 换钥成功 → 旧 pk1 被新 pk1 替换；后续 v3-pre 用新 key', async () => {
    h.rsaRegistered = h.rsaRecord!.publicKeyPem
    const security = useAppStoreSecurity()
    await security.ensurePreAuthKeyEnrolledAtBoot()
    const oldKid = (store.records.get(DEVICE) as StoredPreAuthKeyRecord).kid
    h.challengeCalls = []
    h.initialCalls = []

    await security.rotateDeviceRsaKeyPair()

    // 第一次 challenge：RSA 换钥（force=true，带 previousChallenge，不带 preAuthKey）；
    // 第二次 challenge：新 RSA 的同 RSA force 登记新 pk1（带 preAuthKey）。
    expect(h.challengeCalls).toHaveLength(2)
    expect(h.challengeCalls[0]!.preAuth).toBeUndefined()
    expect(h.challengeCalls[1]!.preAuth).toBeDefined()
    expect(h.initialCalls).toHaveLength(2)
    expect(h.initialCalls[0]!.preAuthKey).toBeUndefined()
    expect(h.initialCalls[0]!.previousNonce).toBeDefined()
    const newKid = h.initialCalls[1]!.preAuthKey!.kid
    expect(newKid).not.toBe(oldKid)
    const local = store.records.get(DEVICE) as StoredPreAuthKeyRecord
    expect(local.kid).toBe(newKid)
    expect(local.spki).toBe(h.initialCalls[1]!.preAuthKey!.publicKey)
  })

  it('deviceId 重建清理：只保留新 deviceId 的 preauth 槽', async () => {
    store.records.set('d1_old', { v: 1, deviceId: 'd1_old', kid: 'pk1-old' })
    store.records.set(DEVICE, { v: 1, deviceId: DEVICE, kid: 'pk1-keep' })
    await cleanupPreAuthKeysForDeviceChange(DEVICE)
    expect([...store.records.keys()]).toEqual([DEVICE])
  })
})
