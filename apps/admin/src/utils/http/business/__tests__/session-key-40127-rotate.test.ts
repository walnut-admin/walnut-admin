import type { SessionPort } from '@walnut/request/types'
import type {
  SessionKeyRotateRequest,
  SessionKeyStatus,
  SessionKeyTransportPort,
} from '@walnut/session-key-sdk'
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { Buffer } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { createP256Provider } from '@walnut/crypto-sdk/p256'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import {
  createMemorySessionKeyStore,
  createSessionKeyManager,
  isSessionKeyError,
} from '@walnut/session-key-sdk'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccessTokenRef } from '@/store/modules/user/access-token'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'
import {
  createAdminSessionKeyHealPort,
  createAdminSignVersionFallbackPort,
  resetAdminSessionKeyRuntimeForTests,
  setAdminSessionKeyManagerForTests,
  signAdminSessionKeyLifecycleRequest,
} from '../session-key'
import { createAdminHybridSigner } from '../session-key-signer'

/**
 * V3R-02 跨层：admin 真实请求 runtime + 真实 session-key-sdk manager + 真实 WebCrypto，
 * adapter 模拟 server 的 rotate 状态机：
 * - 第一次 rotate 成功 → server 进入 120s retiring 宽限；
 * - 宽限内再次 rotate → 40127 `rotation_in_progress`：
 *   → request 不得 terminal / 不得 `clearSession` / 不得 `onSessionExpired`；
 *   → SDK 回滚在途候选、抛 `rotation-in-progress`（retryable），旧 active key 仍可签 v3；
 * - 宽限过期后再次 rotate → 成功（新 active kid）。
 * 另：非 rotation 的 40127 仍 terminal（本文件末尾）。
 */

const SID = '0123456789abcdef0123456789abcdef'
const UA = 'WalnutAdminRotateTest/1.0'
const NOW = 1_800_000_000_000
const AT = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(
  JSON.stringify({ sid: SID, userId: 'u1' }),
).toString('base64url')}.sig`
const BODY_OK = JSON.stringify({ code: 20000, data: { ok: true }, msg: 'ok', requestId: 'r1' })

const provider = createP256Provider()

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

interface KeyState {
  kid: string
  spki: string
}

function createHarness() {
  getAccessTokenRef().value = AT
  const now = { value: NOW }
  const server: {
    active: KeyState | null
    retiring: { kid: string; spki: string; retireAt: number } | null
    pending: Map<string, { purpose: 'register' | 'rotate'; kid?: string }>
    revokedOnce: boolean
  } = { active: null, retiring: null, pending: new Map(), revokedOnce: false }
  let challengeSeq = 0
  const cleared: Array<string | undefined> = []
  const sessionExpired: unknown[] = []
  const notify = vi.fn()
  const businessCalls: Array<{ version?: string; kid?: string; nonce?: string }> = []

  const session: SessionPort = {
    getSnapshot: () => ({
      status: 'authenticated',
      version: 1,
      session: {
        userName: 'u',
        userId: 'u1',
        realm: 'admin',
        clientType: 'admin-web',
        sid: SID,
        mfaVerified: true,
      },
    }),
    getCredentials: () => ({ accessToken: 'AT1', refreshToken: '', deviceId: null, version: 1 }),
    refresh: async () => undefined,
    ensureSignMaterial: async () => null,
    invalidateSignMaterial: async () => undefined,
    clearSession: async (reason) => {
      cleared.push(reason)
    },
  }

  const adapter: AxiosAdapter = async (config) => {
    const url = config.url ?? ''
    const body =
      typeof config.data === 'string' ? (JSON.parse(config.data) as Record<string, unknown>) : {}
    const respond = (text: string): AxiosResponse => ({
      data: text,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      config,
    })

    if (server.revokedOnce) {
      server.revokedOnce = false
      return respond(envelope(40127, null, 'key revoked', { reason: 'key_state_revoked' }))
    }

    if (url === '/auth/session-key/challenge') {
      const purpose = body.purpose as 'register' | 'rotate'
      if (purpose === 'register' && server.active !== null) {
        return respond(
          envelope(40127, null, 'already registered', { reason: 'already_registered' }),
        )
      }
      if (purpose === 'rotate') {
        if (server.active === null) {
          return respond(
            envelope(40127, null, 'no active key', { reason: 'rotation_old_key_mismatch' }),
          )
        }
        if (server.retiring !== null && now.value < server.retiring.retireAt) {
          return respond(
            envelope(40127, null, 'rotation in progress', { reason: 'rotation_in_progress' }),
          )
        }
        if (server.retiring !== null && now.value >= server.retiring.retireAt)
          server.retiring = null
      }
      challengeSeq += 1
      const challengeId = `sc_${challengeSeq.toString(16).padStart(32, 'a')}`
      server.pending.set(challengeId, { purpose })
      return respond(
        envelope(20000, {
          challengeId,
          challenge: 'A'.repeat(43),
          purpose,
          sid: SID,
          userId: 'u1',
          deviceId: 'd1_0123456789abcdef0123456789abcdef',
          issuedAt: now.value,
          expiresAt: now.value + 120_000,
        }),
      )
    }

    if (url === '/auth/session-key/register') {
      const challenge = server.pending.get(body.challengeId as string)
      server.pending.delete(body.challengeId as string)
      if (challenge === undefined || challenge.purpose !== 'register') {
        return respond(envelope(40128, null, 'challenge invalid', { reason: 'challenge_invalid' }))
      }
      server.active = { kid: body.kid as string, spki: body.publicKey as string }
      server.retiring = null
      return respond(
        envelope(20000, {
          sid: SID,
          kid: body.kid,
          alg: 'ES256',
          state: 'active',
          registeredAt: now.value,
        }),
      )
    }

    if (url === '/auth/session-key/rotate') {
      const challenge = server.pending.get(body.challengeId as string)
      server.pending.delete(body.challengeId as string)
      if (challenge === undefined || challenge.purpose !== 'rotate' || server.active === null) {
        return respond(
          envelope(40127, null, 'rotate rejected', { reason: 'rotation_old_key_mismatch' }),
        )
      }
      const oldActive = server.active
      server.retiring = {
        kid: oldActive.kid,
        spki: oldActive.spki,
        retireAt: now.value + 120_000,
      }
      server.active = { kid: body.kid as string, spki: body.publicKey as string }
      return respond(
        envelope(20000, {
          activeKid: body.kid,
          previousKid: oldActive.kid,
          previousRetireAt: now.value + 120_000,
        }),
      )
    }

    if (url === '/auth/session-key/status') {
      const key = server.active
      const status: SessionKeyStatus = {
        key: {
          state: key === null ? 'none' : 'active',
          activeKid: key?.kid ?? null,
          alg: key === null ? null : 'ES256',
          registeredAt: key === null ? null : now.value,
          previousKid: server.retiring?.kid ?? null,
          previousRetireAt: server.retiring?.retireAt ?? null,
        },
        registration: {
          allowed: key === null,
          reason: key === null ? 'fresh_login_ok' : 'already_registered',
        },
        signVersions: { mode: 'required', accepted: [3], recommended: 3, required: true },
      }
      return respond(envelope(20000, status))
    }

    if (url === '/x') {
      const version = headerOf(config, 'X-Sign-Version')
      const sign = headerOf(config, 'X-Sign') ?? ''
      businessCalls.push({
        ...(version === undefined ? {} : { version }),
        ...(sign === '' ? {} : { kid: /^v3\.(sk1-[\w-]{16})\./.exec(sign)?.[1] }),
        ...(headerOf(config, 'X-Nonce') === undefined
          ? {}
          : { nonce: headerOf(config, 'X-Nonce') }),
      })
      return respond(BODY_OK)
    }

    return respond(envelope(40400, null, 'not found'))
  }

  let client!: ReturnType<typeof createBusinessAxiosClient>
  const store = createMemorySessionKeyStore()
  const signNone = (signed: Record<string, string>) =>
    ({ headers: signed, _walnut: { policy: { sign: 'none' as const } } }) as const
  const transport: SessionKeyTransportPort = {
    challenge: async (input) => {
      // 真实组合根 transport 的等价路径：rotate challenge 由「基准 active 记录」预签 v3 + sign:'none'
      //（避免 manager.rotate 持 sid 锁期间 signer 的 reconcile 重入死锁）。
      if (input.purpose === 'rotate') {
        const signed = await signAdminSessionKeyLifecycleRequest({
          method: 'POST',
          url: '/auth/session-key/challenge',
          data: input,
          loadRecord: (sid) => store.load(sid),
        })
        if (signed !== null) {
          return client.post({
            url: '/auth/session-key/challenge',
            data: input,
            ...signNone(signed),
          })
        }
      }
      return client.post({ url: '/auth/session-key/challenge', data: input })
    },
    register: async (input) => client.post({ url: '/auth/session-key/register', data: input }),
    rotate: async (input: SessionKeyRotateRequest) => {
      const signed = await signAdminSessionKeyLifecycleRequest({
        method: 'POST',
        url: '/auth/session-key/rotate',
        data: input,
        loadRecord: (sid) => store.load(sid),
      })
      return signed === null
        ? client.post({ url: '/auth/session-key/rotate', data: input })
        : client.post({ url: '/auth/session-key/rotate', data: input, ...signNone(signed) })
    },
    revoke: async () => true,
    status: async () => client.get({ url: '/auth/session-key/status' }),
  }

  const manager = createSessionKeyManager({
    provider,
    store,
    transport,
    now: () => now.value,
  })

  client = createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { baseURL: '', adapter },
    session,
    signer: createAdminHybridSigner({
      v2Signer: {
        // 登记前 / challenge 的 pending 阶段 hybrid 会回退 v2（服务端 SignFree）；业务请求必须仍走 v3。
        sign: async () => ({
          'X-Sign-Version': '2',
          'X-Sign': `v2.e1.${'a'.repeat(64)}`,
          'X-Timestamp': '1',
          'X-Nonce': 'f'.repeat(32),
        }),
      },
      getSid: () => SID,
      getManager: async () => manager,
      getUa: () => UA,
      isV3Suppressed: () => false,
    }),
    sessionKeyHeal: createAdminSessionKeyHealPort(),
    signVersionFallback: createAdminSignVersionFallbackPort(),
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    effects: {
      notify,
      onSessionExpired: (input) => {
        sessionExpired.push(input)
      },
    },
  })

  return {
    client,
    manager,
    server,
    now,
    cleared,
    sessionExpired,
    notify,
    businessCalls,
  }
}

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto)
})

beforeEach(() => {
  resetAdminSessionKeyRuntimeForTests()
})

afterEach(() => {
  resetAdminSessionKeyRuntimeForTests()
  getAccessTokenRef().value = ''
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('v3r-02：admin runtime + SDK manager rotate 40127 rotation_in_progress', () => {
  it('宽限内 rotate 40127 不清会话、旧 key 仍可签 v3；宽限过期后可再次 rotate 成功', async () => {
    const h = createHarness()
    setAdminSessionKeyManagerForTests(h.manager)

    // 登记初始 key（真实 WebCrypto PoP + 真实 manager）。
    const ensured = await h.manager.ensureRegistered(SID)
    expect(ensured.kid).toMatch(/^sk1-/)

    // 第一次 rotate 成功：server 进入 120s retiring 宽限。
    await h.manager.rotate(SID)
    const activeAfterFirstRotate = await h.manager.getActiveKid(SID)
    expect(activeAfterFirstRotate).not.toBe(ensured.kid)
    expect(h.server.retiring).not.toBeNull()
    expect(h.cleared).toEqual([])

    // 宽限内再次 rotate → server 40127 rotation_in_progress → SDK 回滚并抛 retryable；
    // runtime 不得 terminal / 清会话 / 登出。
    const error = await h.manager.rotate(SID).catch((reason: unknown) => reason)
    expect(isSessionKeyError(error)).toBe(true)
    expect(error).toMatchObject({
      code: 'rotation-in-progress',
      retryable: true,
      serverCode: 40127,
    })
    expect(h.cleared).toEqual([])
    expect(h.sessionExpired).toEqual([])
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ code: 40127, kind: 'business' }),
    )

    // 回滚：本地 active 仍是第一次 rotate 后的 key；旧 key 仍可签 v3 业务请求。
    expect(await h.manager.getActiveKid(SID)).toBe(activeAfterFirstRotate)
    await expect(h.client.get({ url: '/x' })).resolves.toEqual({ ok: true })
    expect(h.businessCalls).toHaveLength(1)
    expect(h.businessCalls[0]).toMatchObject({
      version: '3',
      kid: activeAfterFirstRotate,
    })
    expect(h.cleared).toEqual([])

    // 宽限过期（> 120s）后再次 rotate → 成功，新 active kid。
    h.now.value += 121_000
    await h.manager.rotate(SID)
    const activeAfterGrace = await h.manager.getActiveKid(SID)
    expect(activeAfterGrace).not.toBe(activeAfterFirstRotate)
    expect(activeAfterGrace).not.toBe(ensured.kid)
    expect(h.cleared).toEqual([])
    expect(h.sessionExpired).toEqual([])
  })

  it('非 rotation 的 40127（key_state_revoked）仍 terminal：清会话 + onSessionExpired(session-key-revoked)', async () => {
    const h = createHarness()
    setAdminSessionKeyManagerForTests(h.manager)
    await h.manager.ensureRegistered(SID)

    // server 把会话 key 标 revoked：业务请求返回 40127 key_state_revoked → 仍终态清会话。
    h.server.revokedOnce = true
    const error = await h.client.get({ url: '/x' }).catch((reason: unknown) => reason)
    expect(error).toMatchObject({ code: 40127, kind: 'session-terminal' })
    expect(h.cleared).toEqual(['session-key-revoked'])
    expect(h.sessionExpired).toEqual([
      expect.objectContaining({ reason: 'session-key-revoked', code: 40127 }),
    ])
    // 终态：业务请求不重放 / 不发 v3 签名（adapter 在业务分支前已返回 40127）。
    expect(h.businessCalls).toEqual([])
  })
})
