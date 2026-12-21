import type { SignerInput } from '@walnut/request/types'
import type {
  SessionKeyChallengeRequest,
  SessionKeyChallengeResponse,
  SessionKeyRegisterRequest,
  SessionKeyRegisterResponse,
  SessionKeyStatus,
  SessionKeyTransportPort,
} from '@walnut/session-key-sdk'
import { Buffer } from 'node:buffer'
import { createHash, webcrypto } from 'node:crypto'
import { createP256Provider, verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import { createMemorySessionKeyStore, createSessionKeyManager } from '@walnut/session-key-sdk'
import { prepareSignV3Request } from '@walnut/sign-sdk/protocol'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createAdminHybridSigner, toAdminV3SignInput } from '../session-key-signer'

/**
 * admin Sign v3 签名字段映射 + 选版（真实 WebCrypto / 真实 session-key-sdk manager）：
 * - `toAdminV3SignInput`：path / query / body / wireBody / headers / now 与 wire 同源；
 * - **v3-only 选版**：已登录 → v3（sk1）；未登录 / MFA-pending → v3-pre（pk1）；无 v2 fallback；
 * - 有 active 会话 key → v3 四头（`v3.<kid>.<sig>`）；每次新 ts+nonce；用真实 ECDSA 验签
 *   `prepareSignV3Request` 重建的 canonical（与 server / protocol 同源）；
 * - 无本地 active key → ensure 后重签一次；manager 不可用 / 无 pk1 → 抛错（不回 v2）。
 */

const SID = '0123456789abcdef0123456789abcdef'
const UA = 'WalnutAdminTest/1.0'
const NOW = 1_800_000_000_000

function challengeFor(input: SessionKeyChallengeRequest): SessionKeyChallengeResponse {
  return {
    challengeId: `sc_${'a'.repeat(32)}`,
    challenge: 'A'.repeat(43),
    purpose: input.purpose,
    sid: SID,
    userId: 'user-1',
    deviceId: 'device-1',
    issuedAt: NOW,
    expiresAt: NOW + 120_000,
  }
}

function createTransport(): SessionKeyTransportPort {
  return {
    challenge: async (input) => challengeFor(input),
    register: async (input: SessionKeyRegisterRequest): Promise<SessionKeyRegisterResponse> => ({
      sid: SID,
      kid: input.kid,
      alg: 'ES256',
      state: 'active',
      registeredAt: NOW,
    }),
    rotate: async () => {
      throw new Error('not used')
    },
    revoke: async () => true,
    status: async (): Promise<SessionKeyStatus> => ({
      key: {
        state: 'active',
        activeKid: null,
        alg: null,
        registeredAt: null,
        previousKid: null,
        previousRetireAt: null,
      },
      registration: { allowed: false, reason: 'already_registered' },
      signVersions: { accepted: [3], recommended: 3, required: true },
    }),
  }
}

async function createRegisteredManager() {
  let tick = 0
  const manager = createSessionKeyManager({
    provider: createP256Provider(),
    store: createMemorySessionKeyStore(),
    transport: createTransport(),
    now: () => NOW,
    nonce: () => (++tick).toString(16).padStart(32, '0'),
  })
  const ensured = await manager.ensureRegistered(SID)
  return { manager, ensured }
}

function createUnregisteredManager() {
  let tick = 0
  return createSessionKeyManager({
    provider: createP256Provider(),
    store: createMemorySessionKeyStore(),
    transport: createTransport(),
    now: () => NOW,
    nonce: () => (++tick).toString(16).padStart(32, '0'),
  })
}

function sampleInput(overrides: Partial<SignerInput> = {}): SignerInput {
  return {
    method: 'POST',
    url: '/auth/example?x=1',
    path: '/auth/example',
    query: 'x=1',
    params: { a: 1, b: undefined, c: '中' },
    body: { k: '值' },
    wireBody: '{"k":"值"}',
    headers: {
      'Content-Type': 'application/json',
      'X-Sign-Ticket': 'ticket-1',
    },
    material: 'ignored-for-v3',
    now: NOW + 5_000,
    ...overrides,
  }
}

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto)
})

describe('toAdminV3SignInput：与 wire 同源的请求事实', () => {
  it('path / query（AxiosQsParamsSerializer）/ wireBody / headers / now 原样进入 v3 入参', () => {
    const input = sampleInput()
    const v3 = toAdminV3SignInput(input)

    expect(v3).toMatchObject({
      method: 'POST',
      path: '/auth/example?x=1',
      query: 'a=1&c=%E4%B8%AD',
      wireBody: '{"k":"值"}',
      headers: input.headers,
      now: NOW + 5_000,
    })
  })

  it('无 wireBody 时保留 body（由 protocol 同源归一）；无 params 不发 query；空 wireBody(null) 保留', () => {
    const withBody = toAdminV3SignInput(
      sampleInput({ params: undefined, wireBody: undefined, body: { z: 1 } }),
    )
    expect(withBody.query).toBeUndefined()
    expect(withBody.body).toEqual({ z: 1 })
    expect('wireBody' in withBody).toBe(false)

    const noBody = toAdminV3SignInput(sampleInput({ body: undefined, wireBody: null }))
    expect(noBody.wireBody).toBeNull()
    expect('body' in noBody).toBe(false)
  })
})

describe('createAdminHybridSigner：已登录 v3 签名（sk1）', () => {
  it('有 active 会话 key → v3 四头；canonical 与 prepareSignV3Request 同源，真实 ECDSA 验签通过', async () => {
    const { manager, ensured } = await createRegisteredManager()
    const signer = createAdminHybridSigner({
      getSid: () => SID,
      getManager: async () => manager,
      getUa: () => UA,
      isMfaPending: () => false,
    })

    const input = sampleInput()
    const headers = await signer.sign(input)
    const sign = headers['X-Sign']!
    const nonce = headers['X-Nonce']!

    expect(headers['X-Sign-Version']).toBe('3')
    expect(headers['X-Sign']).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
    expect(headers['X-Timestamp']).toBe(String(NOW + 5_000))
    expect(headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(headers['X-Sign-Ticket']).toBe('ticket-1')

    const active = await manager.getActive(SID)
    expect(active?.kid).toBe(ensured.kid)
    const parsed = /^v3\.(sk1-[\w-]{16})\.([\w-]{86})$/.exec(sign)!
    expect(parsed[1]).toBe(ensured.kid)

    // 与协议层同源重建 canonical（server 也按同一 helper 重建）：path/query 合并、body wire hash、
    // contentType 归一、ticket 从 headers 读、sid 进 canonical、UA 实际。
    const expected = prepareSignV3Request(
      {
        method: 'POST',
        path: '/auth/example?x=1',
        query: 'a=1&c=%E4%B8%AD',
        wireBody: '{"k":"值"}',
        headers: input.headers,
      },
      {
        timestamp: NOW + 5_000,
        nonce,
        kid: ensured.kid,
        sid: SID,
      },
      UA,
    )
    expect(expected.target).toEqual({ path: '/auth/example', query: 'x=1&a=1&c=%E4%B8%AD' })
    expect(expected.bodySha256Hex).toBe(
      createHash('sha256').update(Buffer.from('{"k":"值"}', 'utf8')).digest('hex'),
    )
    expect(expected.ticketId).toBe('ticket-1')
    expect(await verifyP256Sha256(active!.spki, expected.raw, parsed[2]!)).toBe(true)
    // 改 UA 的 canonical 不通过（防「签的不是实际 wire」）。
    const otherUa = prepareSignV3Request(
      {
        method: 'POST',
        path: '/auth/example?x=1',
        query: 'a=1&c=%E4%B8%AD',
        wireBody: '{"k":"值"}',
        headers: input.headers,
      },
      { timestamp: NOW + 5_000, nonce, kid: ensured.kid, sid: SID },
      `${UA}-other`,
    )
    expect(await verifyP256Sha256(active!.spki, otherUa.raw, parsed[2]!)).toBe(false)
  })

  it('每次调用新 timestamp + nonce（40126 重签不复用旧签名）', async () => {
    const { manager } = await createRegisteredManager()
    const signer = createAdminHybridSigner({
      getSid: () => SID,
      getManager: async () => manager,
      getUa: () => UA,
      isMfaPending: () => false,
    })

    const first = await signer.sign(sampleInput({ now: NOW + 5_000 }))
    const second = await signer.sign(sampleInput({ now: NOW + 6_000 }))
    expect(first['X-Nonce']).not.toBe(second['X-Nonce'])
    expect(first['X-Timestamp']).toBe(String(NOW + 5_000))
    expect(second['X-Timestamp']).toBe(String(NOW + 6_000))
    expect(first['X-Sign']).not.toBe(second['X-Sign'])
  })

  it('无本地 active key（尚未登记）→ ensureRegistered 后重签 v3（不回 v2）', async () => {
    const manager = createUnregisteredManager()
    const signer = createAdminHybridSigner({
      getSid: () => SID,
      getManager: async () => manager,
      getUa: () => UA,
      isMfaPending: () => false,
    })

    const headers = await signer.sign(sampleInput())
    expect(headers['X-Sign-Version']).toBe('3')
    expect(headers['X-Sign']).toMatch(/^v3\.sk1-/)
    expect(await manager.getActiveKid(SID)).not.toBeNull()
  })

  it('manager 不可用 → 抛错（不回 v2）；未登录无 pk1 → 抛错', async () => {
    const unavailable = createAdminHybridSigner({
      getSid: () => SID,
      getManager: async () => {
        throw new Error('idb unavailable')
      },
      getUa: () => UA,
      isMfaPending: () => false,
    })
    await expect(unavailable.sign(sampleInput())).rejects.toThrow('session-key manager unavailable')

    const noSession = createAdminHybridSigner({
      getSid: () => null,
      getManager: async () => null,
      getUa: () => UA,
      isMfaPending: () => false,
    })
    await expect(noSession.sign(sampleInput())).rejects.toThrow('pre-auth P-256 signer unavailable')
  })
})

describe('createAdminHybridSigner：未登录 / MFA-pending 的 v3-pre 选版（preauthSigner）', () => {
  const preAuthHeaders = {
    'X-Sign-Version': '3',
    'X-Sign': `v3.pk1-${'A'.repeat(16)}.${'a'.repeat(86)}`,
    'X-Timestamp': String(NOW),
    'X-Nonce': 'a'.repeat(32),
  }

  it('无 sid + 有 preauthSigner → 走 v3-pre', async () => {
    const preauthSign = vi.fn(async () => preAuthHeaders)
    const signer = createAdminHybridSigner({
      getSid: () => null,
      getManager: async () => null,
      getUa: () => UA,
      isMfaPending: () => false,
      preauthSigner: { sign: preauthSign },
    })

    await expect(signer.sign(sampleInput())).resolves.toEqual(preAuthHeaders)
    expect(preauthSign).toHaveBeenCalledTimes(1)
  })

  it('mFA-pending（有 sid）→ pk1 / v3-pre，不调用会话 key manager', async () => {
    const { manager } = await createRegisteredManager()
    const getManager = vi.fn(async () => manager)
    const preauthSign = vi.fn(async () => preAuthHeaders)
    const signer = createAdminHybridSigner({
      getSid: () => SID,
      getManager,
      getUa: () => UA,
      isMfaPending: () => true,
      preauthSigner: { sign: preauthSign },
    })

    await expect(signer.sign(sampleInput())).resolves.toEqual(preAuthHeaders)
    expect(preauthSign).toHaveBeenCalledTimes(1)
    expect(getManager).not.toHaveBeenCalled()
  })

  it('preauth 无 key（返回 null）→ 抛错（不回 v2）', async () => {
    const noKey = createAdminHybridSigner({
      getSid: () => null,
      getManager: async () => null,
      getUa: () => UA,
      isMfaPending: () => false,
      preauthSigner: { sign: async () => null },
    })
    await expect(noKey.sign(sampleInput())).rejects.toThrow('v3-pre required')
  })

  it('有 sid 且非 pending 时走会话 v3，不调用 preauthSigner', async () => {
    const { manager } = await createRegisteredManager()
    const preauthSign = vi.fn(async () => preAuthHeaders)
    const signer = createAdminHybridSigner({
      getSid: () => SID,
      getManager: async () => manager,
      getUa: () => UA,
      isMfaPending: () => false,
      preauthSigner: { sign: preauthSign },
    })
    const headers = await signer.sign(sampleInput())
    expect(headers['X-Sign']).toMatch(/^v3\.sk1-/)
    expect(preauthSign).not.toHaveBeenCalled()
  })
})
