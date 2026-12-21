import type {
  SessionKeyRegisterRequest,
  SessionKeyStatus,
  SessionKeyTransportPort,
} from '@walnut/session-key-sdk'
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { Buffer } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { createP256Provider, verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { isBusinessRequestError } from '@walnut/request/errors'
import {
  createMemorySessionKeyStore,
  createSessionKeyManager,
  SessionKeyError,
} from '@walnut/session-key-sdk'
import { prepareSignV3Request } from '@walnut/sign-sdk/protocol'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccessTokenRef } from '@/store/modules/user/access-token'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'
import {
  createAdminSessionKeyHealPort,
  isAdminMfaPending,
  resetAdminSessionKeyRuntimeForTests,
  setAdminSessionKeyManagerForTests,
} from '../session-key'
import { createAdminHybridSigner } from '../session-key-signer'

/**
 * admin 组合根 40125–40128 自愈接线（真实 `@walnut/request` runtime + 真实 WebCrypto P-256 +
 * 真实 session-key-sdk manager；axios adapter 模拟 server 的信号 / 验签，无网络）：
 * - 40125 → `sessionKeyHeal.ensure` → challenge + register → 重放为 v3（真实 ECDSA 验签）；
 * - 40126 → 同 key 只重签（新 ts/nonce），不重新 challenge/register；
 * - 40129 reserved：不再 emit / 不再回退 v2（仅当服务端意外返回时按 business 失败一次）；
 * - 预算 1：登记失败不无限重试（heal 抛错 → 原请求失败一次）。
 */

const SID = '0123456789abcdef0123456789abcdef'
const UA = 'WalnutAdminTest/1.0'
const NOW = 1_800_000_000_000
const BODY_OK = JSON.stringify({ code: 20000, data: { ok: true }, msg: 'ok', requestId: 'r1' })

function makeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.sig`
}

function headerOf(config: InternalAxiosRequestConfig, name: string): string | undefined {
  const headers = config.headers as unknown as {
    get?: (key: string) => unknown
    [key: string]: unknown
  }
  if (typeof headers?.get === 'function') {
    const value = headers.get(name)
    if (value !== undefined && value !== null) return String(value)
  }
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === name.toLowerCase() && value !== undefined && value !== null) {
      return String(value)
    }
  }
  return undefined
}

function envelope(code: number, data: unknown, msg = 'ok', meta?: Record<string, unknown>): string {
  return JSON.stringify({ code, data, msg, ...(meta === undefined ? {} : { meta }) })
}

function statusResponse(): SessionKeyStatus {
  return {
    key: {
      state: 'active',
      activeKid: null,
      alg: 'ES256',
      registeredAt: NOW,
      previousKid: null,
      previousRetireAt: null,
    },
    registration: { allowed: false, reason: 'already_registered' },
    signVersions: { accepted: [3], recommended: 3, required: true },
  }
}

interface HarnessOptions {
  /** 第 N 次业务请求（1-based）要返回的 401xx 码；缺省成功。 */
  businessSignal?: (call: number) => 40125 | 40126 | 40129 | null
  /** 模拟 register 被 40127 拒绝（non-fresh / already_registered）。 */
  rejectRegister?: boolean
  /** 模拟 heal 端口失败（register 40127 等）→ 原请求失败一次、不无限重试。 */
  healReject?: boolean
}

function createHarness(options: HarnessOptions = {}) {
  const calls: Array<{
    method: string
    url: string
    version?: string
    sign?: string
    timestamp?: string
    nonce?: string
    body?: string
  }> = []
  let businessCalls = 0
  let challengeCalls = 0
  let registerCalls = 0
  let registeredSpki = ''
  let registeredKid = ''

  const adapter: AxiosAdapter = async (config) => {
    const url = config.url ?? ''
    const method = (config.method ?? 'get').toUpperCase()
    const headers = {
      version: headerOf(config, 'X-Sign-Version'),
      sign: headerOf(config, 'X-Sign'),
      timestamp: headerOf(config, 'X-Timestamp'),
      nonce: headerOf(config, 'X-Nonce'),
      contentType: headerOf(config, 'Content-Type'),
      ticket: headerOf(config, 'X-Sign-Ticket'),
    }
    const bodyText = typeof config.data === 'string' ? config.data : undefined
    calls.push({
      method,
      url,
      ...(headers.version === undefined ? {} : { version: headers.version }),
      ...(headers.sign === undefined ? {} : { sign: headers.sign }),
      ...(headers.timestamp === undefined ? {} : { timestamp: headers.timestamp }),
      ...(headers.nonce === undefined ? {} : { nonce: headers.nonce }),
      ...(bodyText === undefined ? {} : { body: bodyText }),
    })

    const respond = (body: string, status = 200): AxiosResponse => ({
      data: body,
      status,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      config,
    })

    if (url === '/auth/session-key/challenge') {
      challengeCalls += 1
      return respond(
        envelope(20000, {
          challengeId: `sc_${'a'.repeat(32)}`,
          challenge: 'A'.repeat(43),
          purpose: 'register',
          sid: SID,
          userId: 'user-1',
          deviceId: 'device-1',
          issuedAt: NOW,
          expiresAt: NOW + 120_000,
        }),
      )
    }
    if (url === '/auth/session-key/register') {
      registerCalls += 1
      if (options.rejectRegister === true) {
        return respond(
          envelope(40127, null, 'Session Key Revoked', { reason: 'register_not_fresh' }),
        )
      }
      const payload = JSON.parse(bodyText ?? '{}') as SessionKeyRegisterRequest
      registeredKid = payload.kid
      registeredSpki = payload.publicKey
      return respond(
        envelope(20000, {
          sid: SID,
          kid: payload.kid,
          alg: 'ES256',
          state: 'active',
          registeredAt: NOW,
        }),
      )
    }
    if (url === '/auth/session-key/status') {
      return respond(envelope(20000, statusResponse()))
    }
    if (url === '/system/user/me/profile') {
      businessCalls += 1
      const signal = options.businessSignal?.(businessCalls) ?? null
      if (signal !== null) {
        return respond(
          envelope(signal, null, `signal ${signal}`, {
            reason:
              signal === 40125
                ? 'no_session_key'
                : signal === 40126
                  ? 'signature_invalid'
                  : 'v3_disabled_reserved',
          }),
        )
      }
      // 业务端点要求签名；v3 请求必须真实验签通过（server 同源 canonical）。
      if (headers.version === '3') {
        const parsed = /^v3\.(sk1-[\w-]{16})\.([\w-]{86})$/.exec(headers.sign ?? '')
        if (
          parsed === null ||
          headers.timestamp === undefined ||
          headers.nonce === undefined ||
          registeredSpki === ''
        ) {
          return respond(envelope(40126, null, 'bad envelope', { reason: 'envelope_invalid' }))
        }
        const prepared = prepareSignV3Request(
          {
            method,
            path: url,
            ...(headers.ticket === undefined
              ? {}
              : { headers: { 'X-Sign-Ticket': headers.ticket } }),
          },
          {
            timestamp: Number(headers.timestamp),
            nonce: headers.nonce,
            kid: parsed[1]!,
            sid: SID,
          },
          UA,
        )
        const ok = await verifyP256Sha256(registeredSpki, prepared.raw, parsed[2]!)
        if (!ok) {
          return respond(envelope(40126, null, 'bad signature', { reason: 'signature_invalid' }))
        }
        return respond(BODY_OK)
      }
      return respond(envelope(40126, null, 'missing version', { reason: 'envelope_invalid' }))
    }
    return respond(envelope(40400, null, 'not found'), 404)
  }

  let client!: ReturnType<typeof createBusinessAxiosClient>
  const transport: SessionKeyTransportPort = {
    challenge: async (input) => client.post({ url: '/auth/session-key/challenge', data: input }),
    register: async (input) => client.post({ url: '/auth/session-key/register', data: input }),
    rotate: async () => {
      throw new Error('not used')
    },
    revoke: async () => true,
    status: async () => client.get({ url: '/auth/session-key/status' }),
  }

  const manager = createSessionKeyManager({
    provider: createP256Provider(),
    store: createMemorySessionKeyStore(),
    transport,
    now: () => NOW,
  })

  client = createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { baseURL: '', adapter },
    signer: createAdminHybridSigner({
      getSid: () => ((getAccessTokenRef().value ?? '') === '' ? null : SID),
      getManager: async () => manager,
      getUa: () => UA,
      isMfaPending: isAdminMfaPending,
    }),
    sessionKeyHeal:
      options.healReject === true
        ? {
            ensure: async () => {
              throw new SessionKeyError('register-rejected', 'register rejected', {
                operation: 'ensure',
                serverCode: 40127,
                reason: 'register_not_fresh',
              })
            },
          }
        : createAdminSessionKeyHealPort(),
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    effects: { notify: vi.fn() },
  })

  return {
    client,
    manager,
    calls,
    counts: () => ({ businessCalls, challengeCalls, registerCalls }),
    spki: () => registeredSpki,
    kid: () => registeredKid,
  }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected promise to reject')
}

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto)
})

beforeEach(() => {
  getAccessTokenRef().value = makeJwt({ sid: SID, userId: 'user-1' })
})

afterEach(() => {
  getAccessTokenRef().value = ''
  resetAdminSessionKeyRuntimeForTests()
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('admin 组合根：40125–40128 自愈（真实 runtime + WebCrypto + manager）', () => {
  it('40125 → sessionKeyHeal.ensure（幂等）→ 重放 v3 + 真实验签通过；不重新 challenge/register', async () => {
    const h = createHarness({
      businessSignal: (call) => (call === 1 ? 40125 : null),
    })
    setAdminSessionKeyManagerForTests(h.manager)
    await h.manager.ensureRegistered(SID)
    const before = h.counts()

    await expect(h.client.get({ url: '/system/user/me/profile' })).resolves.toEqual({ ok: true })

    const business = h.calls.filter((call) => call.url === '/system/user/me/profile')
    expect(business).toHaveLength(2)
    expect(business[0]!.version).toBe('3') // v3 请求 → 40125（服务端无 key）
    expect(business[1]!.version).toBe('3') // heal 后重放 v3
    expect(business[1]!.sign).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
    expect(business[1]!.nonce).not.toBe(business[0]!.nonce)
    expect(h.counts().challengeCalls).toBe(before.challengeCalls)
    expect(h.counts().registerCalls).toBe(before.registerCalls)
    expect(h.kid()).toMatch(/^sk1-/)
    expect(h.spki()).not.toBe('')
  })

  it('40126 → 同 key 只重签一次（新 ts + nonce）；不重新 challenge/register；第二次验签通过', async () => {
    const h = createHarness({
      businessSignal: (call) => (call === 1 ? 40126 : null),
    })
    setAdminSessionKeyManagerForTests(h.manager)
    await h.manager.ensureRegistered(SID)
    const before = h.counts()

    await expect(h.client.get({ url: '/system/user/me/profile' })).resolves.toEqual({ ok: true })

    const business = h.calls.filter((call) => call.url === '/system/user/me/profile')
    expect(business).toHaveLength(2)
    expect(business.every((call) => call.version === '3')).toBe(true)
    expect(business[0]!.nonce).not.toBe(business[1]!.nonce)
    expect(business[0]!.sign).not.toBe(business[1]!.sign)
    expect(h.counts().challengeCalls).toBe(before.challengeCalls)
    expect(h.counts().registerCalls).toBe(before.registerCalls)
  })

  it('40129 reserved：不再回退 v2 / 不重放；按 business 失败一次', async () => {
    const h = createHarness({
      businessSignal: (call) => (call === 1 ? 40129 : null),
    })
    await h.manager.ensureRegistered(SID)
    setAdminSessionKeyManagerForTests(h.manager)

    const error = await rejection(h.client.get({ url: '/system/user/me/profile' }))
    expect(isBusinessRequestError(error)).toBe(true)
    expect((error as { code?: number }).code).toBe(40129)

    const business = h.calls.filter((call) => call.url === '/system/user/me/profile')
    expect(business).toHaveLength(1)
    expect(business[0]!.version).toBe('3')
    expect(h.calls.some((call) => call.version === '2')).toBe(false)
  })

  it('register 被 40127 拒绝（non-fresh）→ heal 失败、请求失败一次；不无限重试', async () => {
    const h = createHarness({
      businessSignal: (call) => (call === 1 ? 40125 : null),
      healReject: true,
    })
    setAdminSessionKeyManagerForTests(h.manager)
    await h.manager.ensureRegistered(SID)

    const error = await rejection(h.client.get({ url: '/system/user/me/profile' }))
    expect(isBusinessRequestError(error)).toBe(true)
    expect((error as { code?: number }).code).toBe(40125)
    expect(h.counts().businessCalls).toBe(1)
  })
})
