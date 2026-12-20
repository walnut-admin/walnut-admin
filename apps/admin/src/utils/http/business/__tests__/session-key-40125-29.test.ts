import type { SignerInput } from '@walnut/request/types'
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
import { createMemorySessionKeyStore, createSessionKeyManager } from '@walnut/session-key-sdk'
import { prepareSignV3Request } from '@walnut/sign-sdk/protocol'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccessTokenRef } from '@/store/modules/user/access-token'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'
import {
  createAdminSessionKeyHealPort,
  createAdminSignVersionFallbackPort,
  isAdminV3Suppressed,
  resetAdminSessionKeyRuntimeForTests,
  setAdminSessionKeyManagerForTests,
} from '../session-key'
import { createAdminHybridSigner } from '../session-key-signer'

/**
 * admin 组合根 40125–40129 自愈接线（真实 `@walnut/request` runtime + 真实 WebCrypto P-256 +
 * 真实 session-key-sdk manager；axios adapter 模拟 server 的信号 / 验签，无网络）：
 * - 40125 → `sessionKeyHeal.ensure` → challenge + register → 重放为 v3（真实 ECDSA 验签）；
 * - 40126 → 同 key 只重签（新 ts/nonce），不重新 challenge/register；
 * - 40129 → 仅 auto 查 status 切 v2 重放，且粘性回退 v2（之后请求不再发 v3）；
 * - 预算 1：登记失败不无限重试（register 40127 → heal 抛错 → 原请求失败一次）。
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

function statusResponse(mode: 'off' | 'prefer' | 'required'): SessionKeyStatus {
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
    signVersions:
      mode === 'off'
        ? { mode: 'off', accepted: [2], recommended: 2, required: false }
        : mode === 'required'
          ? { mode: 'required', accepted: [3], recommended: 3, required: true }
          : { mode: 'prefer', accepted: [2, 3], recommended: 3, required: false },
  }
}

interface HarnessOptions {
  mode?: 'off' | 'prefer' | 'required'
  /** 第 N 次业务请求（1-based）要返回的 401xx 码；缺省成功。 */
  businessSignal?: (call: number) => 40125 | 40126 | 40129 | null
  /** register 是否被 40127 拒绝（non-fresh / already_registered）。 */
  rejectRegister?: boolean
}

function createHarness(options: HarnessOptions = {}) {
  const mode = options.mode ?? 'required'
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
  let v2SignCalls = 0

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
      return respond(envelope(20000, statusResponse(mode)))
    }
    if (url === '/system/user/me/profile') {
      businessCalls += 1
      const signal = options.businessSignal?.(businessCalls) ?? null
      if (signal !== null) {
        return respond(
          envelope(signal, null, `signal ${signal}`, {
            reason:
              signal === 40125
                ? 'v3_required'
                : signal === 40126
                  ? 'signature_invalid'
                  : 'v3_disabled',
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
      if (headers.version === '2') return respond(BODY_OK)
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

  const v2Signer = {
    sign: async (_input: SignerInput): Promise<Record<string, string>> => {
      v2SignCalls += 1
      return {
        'X-Sign-Version': '2',
        'X-Sign': `v2.e${Math.floor(NOW / (12 * 60 * 60 * 1000))}.${'a'.repeat(64)}`,
        'X-Timestamp': String(NOW),
        'X-Nonce': 'f'.repeat(32),
      }
    },
  }

  client = createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { baseURL: '', adapter },
    signer: createAdminHybridSigner({
      v2Signer,
      getSid: () => ((getAccessTokenRef().value ?? '') === '' ? null : SID),
      getManager: async () => manager,
      getUa: () => UA,
      isV3Suppressed: isAdminV3Suppressed,
    }),
    sessionKeyHeal: createAdminSessionKeyHealPort(),
    signVersionFallback: createAdminSignVersionFallbackPort(),
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    effects: { notify: vi.fn() },
  })

  return {
    client,
    manager,
    calls,
    counts: () => ({ businessCalls, challengeCalls, registerCalls, v2SignCalls }),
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

describe('admin 组合根：40125–40129 自愈（真实 runtime + WebCrypto + manager）', () => {
  it('40125 → sessionKeyHeal.ensure（challenge + register）→ 重放 v3 + 真实验签通过；只登记一次', async () => {
    const h = createHarness({
      businessSignal: (call) => (call === 1 ? 40125 : null),
    })
    setAdminSessionKeyManagerForTests(h.manager)

    await expect(h.client.get({ url: '/system/user/me/profile' })).resolves.toEqual({ ok: true })

    const business = h.calls.filter((call) => call.url === '/system/user/me/profile')
    expect(business).toHaveLength(2)
    expect(business[0]!.version).toBe('2') // 登记前 v2 → 40125
    expect(business[1]!.version).toBe('3') // heal 后重放 v3
    expect(business[1]!.sign).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
    expect(business[1]!.nonce).not.toBe(business[0]!.nonce)
    expect(h.counts()).toMatchObject({ challengeCalls: 1, registerCalls: 1 })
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

  it('40129 → 查 status（off）→ 切 v2 重放一次；之后请求粘性 v2，不再发 v3', async () => {
    const h = createHarness({
      mode: 'off',
      businessSignal: (call) => (call === 1 ? 40129 : null),
    })
    await h.manager.ensureRegistered(SID)
    setAdminSessionKeyManagerForTests(h.manager)

    await expect(h.client.get({ url: '/system/user/me/profile' })).resolves.toEqual({ ok: true })

    const business = h.calls.filter((call) => call.url === '/system/user/me/profile')
    expect(business).toHaveLength(2)
    expect(business[0]!.version).toBe('3') // 先发 v3 → 40129
    expect(business[1]!.version).toBe('2') // auto 回退 v2 重放
    expect(h.calls.some((call) => call.url === '/auth/session-key/status')).toBe(true)

    // 粘性：后续请求直接 v2，不再先发 v3。
    await expect(h.client.get({ url: '/system/user/me/profile' })).resolves.toEqual({ ok: true })
    const after = h.calls.filter((call) => call.url === '/system/user/me/profile')
    expect(after).toHaveLength(3)
    expect(after[2]!.version).toBe('2')
  })

  it('register 被 40127 拒绝（non-fresh）→ heal 失败、请求失败一次；不无限重试', async () => {
    const h = createHarness({
      businessSignal: (call) => (call === 1 ? 40125 : null),
      rejectRegister: true,
    })
    setAdminSessionKeyManagerForTests(h.manager)

    const error = await rejection(h.client.get({ url: '/system/user/me/profile' }))
    expect(isBusinessRequestError(error)).toBe(true)
    expect((error as { code?: number }).code).toBe(40125)
    expect(h.counts()).toMatchObject({ businessCalls: 1, challengeCalls: 1, registerCalls: 1 })
  })
})
