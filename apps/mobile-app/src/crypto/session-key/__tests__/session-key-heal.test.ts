import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type { MobileSessionKeyBackend } from '../backend'
import type { MobileSessionKeySession } from '../session'
import { randomBytes } from 'node:crypto'
import { AuthRoutes } from '@walnut/contract'
import { verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import {
  buildSessionKeyPopRaw,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
} from '@walnut/sign-sdk/protocol'
import { describe, expect, it } from 'vitest'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { makeAccessToken } from '@/test-support'
import { createMobileSessionKeyBackend } from '../backend'
import { createMobileSessionKeySession } from '../session'

/**
 * F-V3-1：mobile 40125 heal 先 `reconcile` 对齐 server/local（真实 pure-JS P-256 + 真实验签 PoP
 * + 真实 SDK manager，仅替换 HTTP transport 为内存假 server）：server 丢钥 + fresh allowed →
 * 重新 challenge+register；非 fresh → 清会话重登；无记录 → 正常登记；同 kid → 幂等复用；
 * 40127 终态 → 清会话；status 非终态失败 → 退回 ensure；MFA pending → ensureAfterLogin 提前返回。
 */

const SID = 'f'.repeat(32)
const DEVICE_ID = `d1_${'f'.repeat(32)}`
const NOW = 1_800_000_000_000

interface FakeKey {
  kid: string
  spki: string
  fp: string
}

interface FakeState {
  active: FakeKey | null
  revoked: boolean
  fresh: boolean
  mfaPending: boolean
  registerReject: { code: number; reason: string } | null
  statusDown: boolean
}

function createFakeServer() {
  const state: FakeState = {
    active: null,
    revoked: false,
    fresh: true,
    mfaPending: false,
    registerReject: null,
    statusDown: false,
  }
  const calls = { status: 0, challenge: 0, register: 0 }
  const challenges = new Map<
    string,
    { challenge: string; purpose: 'register' | 'rotate'; issuedAt: number; expiresAt: number }
  >()

  function fail(code: number, reason: string): never {
    throw Object.assign(new Error(`fake session-key ${code} ${reason}`), {
      code,
      meta: { reason },
    })
  }

  async function request<T = unknown>(config: BusinessFetchRequestConfig): Promise<T> {
    const data = config.data as Record<string, unknown> | undefined

    if (config.url === AuthRoutes.SESSION_KEY_STATUS) {
      calls.status += 1
      if (state.statusDown) fail(50000, 'status_unavailable')
      const keyState = state.revoked ? 'revoked' : state.active !== null ? 'active' : 'none'
      const registration =
        keyState === 'active'
          ? { allowed: false, reason: 'already_registered' }
          : keyState === 'revoked'
            ? { allowed: false, reason: 'key_state_revoked' }
            : state.mfaPending
              ? { allowed: false, reason: 'mfa_pending' }
              : state.fresh
                ? { allowed: true, reason: 'fresh_login_ok' }
                : { allowed: false, reason: 'register_not_fresh' }
      return {
        key: {
          state: keyState,
          activeKid: keyState === 'active' ? (state.active?.kid ?? null) : null,
          alg: keyState === 'active' ? 'ES256' : null,
          registeredAt: keyState === 'active' ? NOW : null,
          previousKid: null,
          previousRetireAt: null,
        },
        registration,
        signVersions: { accepted: [3], recommended: 3, required: true },
      } as T
    }

    if (config.url === AuthRoutes.SESSION_KEY_CHALLENGE) {
      calls.challenge += 1
      const purpose: 'register' | 'rotate' = data?.purpose === 'rotate' ? 'rotate' : 'register'
      if (purpose === 'register' && state.active !== null) fail(40127, 'already_registered')
      const challengeId = `sc_${randomBytes(16).toString('hex')}`
      const challenge = randomBytes(32).toString('base64url')
      challenges.set(challengeId, {
        challenge,
        purpose,
        issuedAt: NOW,
        expiresAt: NOW + 120_000,
      })
      return {
        challengeId,
        challenge,
        purpose,
        sid: SID,
        userId: 'user-1',
        deviceId: DEVICE_ID,
        issuedAt: NOW,
        expiresAt: NOW + 120_000,
      } as T
    }

    if (config.url === AuthRoutes.SESSION_KEY_REGISTER) {
      calls.register += 1
      const challengeId = String(data?.challengeId ?? '')
      const record = challenges.get(challengeId)
      challenges.delete(challengeId)
      if (record === undefined || record.purpose !== 'register') fail(40128, 'challenge_invalid')
      if (state.registerReject !== null)
        fail(state.registerReject.code, state.registerReject.reason)
      if (state.active !== null) fail(40127, 'already_registered')
      if (!state.fresh) fail(40127, 'register_not_fresh')
      const kid = String(data?.kid ?? '')
      const publicKey = String(data?.publicKey ?? '')
      const signature = String(data?.signature ?? '')
      if (data?.alg !== 'ES256') fail(40128, 'alg_unsupported')
      let expectedKid = ''
      let fp = ''
      try {
        expectedKid = sessionKeyKidForSpki(publicKey)
        fp = sessionKeyFingerprint(publicKey)
      } catch {
        fail(40128, 'kid_mismatch')
      }
      if (expectedKid !== kid) fail(40128, 'kid_mismatch')
      const raw = buildSessionKeyPopRaw({
        purpose: 'register',
        sid: SID,
        userId: 'user-1',
        deviceId: DEVICE_ID,
        kid,
        alg: 'ES256',
        spkiSha256Hex: fp,
        previousKid: '',
        challengeId,
        challenge: record.challenge,
        issuedAt: record.issuedAt,
        expiresAt: record.expiresAt,
      })
      let verified = false
      try {
        verified = await verifyP256Sha256(publicKey, raw, signature)
      } catch {
        verified = false
      }
      if (!verified) fail(40128, 'pop_invalid')
      state.active = { kid, spki: publicKey, fp }
      return {
        sid: SID,
        kid,
        alg: 'ES256',
        state: 'active',
        registeredAt: NOW,
      } as T
    }

    return fail(40400, 'unexpected_transport_call')
  }

  return {
    state,
    calls,
    request,
    dropActive: () => {
      state.active = null
      state.revoked = false
    },
  }
}

interface Env {
  server: ReturnType<typeof createFakeServer>
  store: ReturnType<typeof createSessionStore>
  backend: MobileSessionKeyBackend
  session: MobileSessionKeySession
  terminal: string[]
}

async function setup(): Promise<Env> {
  const server = createFakeServer()
  const store = createSessionStore(createMemoryStorage())
  store.setSession({
    accessToken: makeAccessToken({ sid: SID, expSeconds: 7200 }),
    refreshToken: 'rt-1',
    sessionKey: 'sk-test',
    userName: 'tester',
  })
  const backend = await createMobileSessionKeyBackend({
    mode: 'pure-js',
    storage: createMemoryStorage(),
  })
  const terminal: string[] = []
  const session = createMobileSessionKeySession({
    store,
    request: server.request,
    now: () => NOW,
    backend,
    onTerminalFailure: async () => {
      terminal.push('terminal')
      store.clearSession()
    },
  })
  return { server, store, backend, session, terminal }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 20))

describe('mobile F-V3-1 · 40125 heal：reconcile → ensureRegistered（真实 pure-JS P-256 + 真实验签）', () => {
  it('本地 active + 服务端 key 丢失（fresh allowed）→ reconcile 清旧记录 → 重新 challenge/register → 新 kid 生效', async () => {
    const env = await setup()
    await env.session.ensureAfterLogin()
    const firstKid = (await env.backend.store.load(SID))?.kid
    expect(firstKid).toMatch(/^sk1-/)
    const before = { ...env.server.calls }
    expect(env.server.state.active?.kid).toBe(firstKid)

    env.server.dropActive() // 服务端 sessionKeys 丢失；本地仍 active k1。
    await expect(env.session.heal()).resolves.toBeUndefined()

    const healed = await env.backend.store.load(SID)
    expect(healed?.state).toBe('active')
    expect(healed?.kid).not.toBe(firstKid)
    expect(env.server.state.active?.kid).toBe(healed?.kid)
    expect(env.server.calls.status).toBe(before.status + 1)
    expect(env.server.calls.challenge).toBe(before.challenge + 1)
    expect(env.server.calls.register).toBe(before.register + 1)
    expect(env.terminal).toEqual([])
    expect(env.store.getSession()).not.toBeNull()
  })

  it('server none + registration 不允许（非 fresh）→ 清会话重登，不重新登记', async () => {
    const env = await setup()
    await env.session.ensureAfterLogin()
    env.server.state.fresh = false
    env.server.dropActive()
    const before = { ...env.server.calls }

    await expect(env.session.heal()).rejects.toMatchObject({
      code: 'key-lost',
      reason: 'server-key-diverged',
      retryable: false,
    })
    expect(env.terminal).toEqual(['terminal'])
    expect(env.store.getSession()).toBeNull()
    await tick()
    expect(await env.backend.store.load(SID)).toBeNull()
    expect(env.server.calls.challenge).toBe(before.challenge)
    expect(env.server.calls.register).toBe(before.register)
  })

  it('本地无记录 → heal 正常登记（challenge + 真实验签 PoP register）', async () => {
    const env = await setup()

    await expect(env.session.heal()).resolves.toBeUndefined()

    const record = await env.backend.store.load(SID)
    expect(record?.state).toBe('active')
    expect(env.server.state.active?.kid).toBe(record?.kid)
    expect(env.server.calls.status).toBe(1)
    expect(env.server.calls.challenge).toBe(1)
    expect(env.server.calls.register).toBe(1)
    expect(env.terminal).toEqual([])
  })

  it('正常 server active 同 kid → reconcile 不改本地，ensureRegistered 幂等复用（不再 challenge/register）', async () => {
    const env = await setup()
    await env.session.ensureAfterLogin()
    const kid = (await env.backend.store.load(SID))?.kid
    const before = { ...env.server.calls }

    await expect(env.session.heal()).resolves.toBeUndefined()

    expect(env.server.calls.status).toBe(before.status + 1)
    expect(env.server.calls.challenge).toBe(before.challenge)
    expect(env.server.calls.register).toBe(before.register)
    expect((await env.backend.store.load(SID))?.kid).toBe(kid)
    expect(env.terminal).toEqual([])
  })

  it('40127 register 拒绝（终态）→ 清会话重登，不退还为 skipped', async () => {
    const env = await setup()
    await env.session.ensureAfterLogin()
    env.server.dropActive()
    env.server.state.registerReject = { code: 40127, reason: 'register_not_fresh' }
    const before = { ...env.server.calls }

    await expect(env.session.heal()).rejects.toMatchObject({ code: 'register-rejected' })
    expect(env.terminal).toEqual(['terminal'])
    expect(env.store.getSession()).toBeNull()
    await tick()
    expect(await env.backend.store.load(SID)).toBeNull()
    expect(env.server.calls.challenge).toBe(before.challenge + 1)
    expect(env.server.calls.register).toBe(before.register + 1)
  })

  it('status 暂时不可用（非终态）→ 退回 ensureRegistered（本地无记录仍可登记），不误清会话', async () => {
    const env = await setup()
    env.server.state.statusDown = true

    await expect(env.session.heal()).resolves.toBeUndefined()

    const record = await env.backend.store.load(SID)
    expect(record?.state).toBe('active')
    expect(env.server.calls.status).toBe(1)
    expect(env.server.calls.challenge).toBe(1)
    expect(env.server.calls.register).toBe(1)
    expect(env.terminal).toEqual([])
    expect(env.store.getSession()).not.toBeNull()
  })

  it('mfa pending 不回归：ensureAfterLogin 提前返回（不登记 / 不清会话 / 本地无记录）', async () => {
    const env = await setup()
    env.server.state.mfaPending = true

    await expect(env.session.ensureAfterLogin()).resolves.toBeUndefined()

    expect(env.server.calls.challenge).toBe(0)
    expect(env.server.calls.register).toBe(0)
    expect(env.terminal).toEqual([])
    expect(env.store.getSession()).not.toBeNull()
    expect(await env.backend.store.load(SID)).toBeNull()
  })
})
