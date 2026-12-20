import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type { SignerInput } from '@walnut/request/types'
import type { StoredSessionKey } from '@walnut/session-key-sdk'
import type { MobileSessionKeySession } from './session'
import type { KeyValueStorage } from '@/session/storage'
import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { AuthRoutes } from '@walnut/contract'
import { verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import {
  buildSessionKeyPopRaw,
  buildSignV3Raw,
  parseSignV3Envelope,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
} from '@walnut/sign-sdk/protocol'
import { describe, expect, it } from 'vitest'
import { MOBILE_APP_SIGN_UA } from '@/http/clientType'
import { createSessionStore, SESSION_STORAGE_KEYS } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { createFakeIdbFactory } from './__tests__/fake-idb'
import { createMobileSessionKeySession } from './session'

/**
 * mobile-app Sign v3 编排层的真实 P-256 集成测试（不 mock 加密、不走 HTTP transport）：
 * - 真实 WebCrypto/PureJS 生成 key + PoP 签名；假服务端用独立 `verifyP256Sha256` 真实验签 PoP；
 * - `sign()` 返回的 v3 头由测试用 `buildSignV3Raw` 独立重建 canonical + 真实 ECDSA 验签；
 * - 覆盖：登录登记 / 幂等单飞 / 40128 challenge 重试 / 40127 非 fresh 清会话 / 40129 auto 回退 /
 *   sessionKeyHeal / fallbackToV2 / 登出 revoke / reload 复用 / 换会话清理 / 损坏记录重登。
 */

const SID_A = 'a'.repeat(32)
const SID_B = 'b'.repeat(32)
const USER_ID = 'user-1'
const DEVICE_ID = `d1_${'d'.repeat(32)}`

function makeAccessToken(sid: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
    userId: USER_ID,
    userName: 'tester',
    sid,
    realm: 'app',
    ct: 'mobile-app',
    mfaSetup: false,
    mfaVerified: false,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.sig`
}

function setSession(
  store: ReturnType<typeof createSessionStore>,
  sid: string,
  refreshToken = 'rt-1',
): void {
  store.setSession({
    accessToken: makeAccessToken(sid),
    refreshToken,
    sessionKey: Buffer.from('mobile-session-root-0123456789abcd').toString('base64'),
    userName: 'tester',
  })
}

function signedSid(store: ReturnType<typeof createSessionStore>): string | null {
  const token = store.getSession()?.accessToken
  if (token === undefined) return null
  const segment = token.split('.')[1]
  if (segment === undefined) return null
  const payload = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as { sid?: string }
  return payload.sid ?? null
}

class FakeServerError extends Error {
  readonly code: number
  readonly meta: Record<string, unknown> | undefined

  constructor(code: number, reason?: string, message = 'fake backend error') {
    super(message)
    this.name = 'FakeServerError'
    this.code = code
    this.meta = reason === undefined ? undefined : { reason }
  }
}

interface FakeChallenge {
  challengeId: string
  challenge: string
  purpose: 'register'
  sid: string
  userId: string
  deviceId: string
  issuedAt: number
  expiresAt: number
}

function createFakeSessionKeyServer(store: ReturnType<typeof createSessionStore>) {
  const challenges = new Map<string, FakeChallenge>()
  const state = {
    mode: 'required' as 'off' | 'observe' | 'prefer' | 'required',
    active: null as {
      sid: string
      kid: string
      spki: string
      fp: string
      state: 'active' | 'revoked'
    } | null,
    challengeCalls: 0,
    registerCalls: 0,
    statusCalls: 0,
    revokeCalls: 0,
    verifiedPopCount: 0,
    register40128Remaining: 0,
    registerRejectReason: null as string | null,
    /** 非空 → status 请求抛该业务码（模拟旧服务端无 status 路由 404 / 40112）。 */
    statusError: null as { code: number; reason?: string } | null,
  }

  function capability() {
    if (state.mode === 'off') return { mode: 'off', accepted: [2], recommended: 2, required: false }
    if (state.mode === 'observe') {
      return { mode: 'observe', accepted: [2, 3], recommended: 2, required: false }
    }
    if (state.mode === 'prefer') {
      return { mode: 'prefer', accepted: [2, 3], recommended: 3, required: false }
    }
    return { mode: 'required', accepted: [3], recommended: 3, required: true }
  }

  async function request<T = unknown>(config: BusinessFetchRequestConfig): Promise<T> {
    const method = (config.method ?? 'GET').toUpperCase()
    const url = config.url
    const sid = signedSid(store)
    if (sid === null) throw new FakeServerError(40101, undefined, 'unauthenticated')

    if (method === 'POST' && url === AuthRoutes.SESSION_KEY_CHALLENGE) {
      state.challengeCalls += 1
      if (state.mode === 'off') throw new FakeServerError(40129, 'v3_disabled')
      const body = config.data as { purpose?: string } | undefined
      if (body?.purpose !== 'register') throw new FakeServerError(40127, 'rotation_in_progress')
      if (state.active !== null && state.active.state === 'active') {
        throw new FakeServerError(40127, 'already_registered')
      }
      if (state.active !== null && state.active.state === 'revoked') {
        throw new FakeServerError(40127, 'key_state_revoked')
      }
      const now = Date.now()
      const created: FakeChallenge = {
        challengeId: `sc_${randomBytes(16).toString('hex')}`,
        challenge: randomBytes(32).toString('base64url'),
        purpose: 'register',
        sid,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        issuedAt: now,
        expiresAt: now + 120_000,
      }
      challenges.set(created.challengeId, created)
      return created as unknown as T
    }

    if (method === 'POST' && url === AuthRoutes.SESSION_KEY_REGISTER) {
      state.registerCalls += 1
      if (state.mode === 'off') throw new FakeServerError(40129, 'v3_disabled')
      if (state.register40128Remaining > 0) {
        state.register40128Remaining -= 1
        throw new FakeServerError(40128, 'pop_invalid')
      }
      if (state.registerRejectReason !== null) {
        throw new FakeServerError(40127, state.registerRejectReason)
      }
      const body = config.data as {
        challengeId: string
        kid: string
        alg: string
        publicKey: string
        signature: string
      }
      const challenge = challenges.get(body.challengeId)
      if (challenge === undefined) throw new FakeServerError(40128, 'challenge_invalid')
      challenges.delete(body.challengeId)
      if (challenge.expiresAt < Date.now()) throw new FakeServerError(40128, 'challenge_expired')
      if (challenge.sid !== sid) throw new FakeServerError(40128, 'challenge_binding_mismatch')
      if (body.alg !== 'ES256') throw new FakeServerError(40128, 'alg_unsupported')
      if (body.kid !== sessionKeyKidForSpki(body.publicKey)) {
        throw new FakeServerError(40128, 'kid_mismatch')
      }
      const fp = sessionKeyFingerprint(body.publicKey)
      const raw = buildSessionKeyPopRaw({
        purpose: 'register',
        sid: challenge.sid,
        userId: challenge.userId,
        deviceId: challenge.deviceId,
        kid: body.kid,
        alg: 'ES256',
        spkiSha256Hex: fp,
        previousKid: '',
        challengeId: challenge.challengeId,
        challenge: challenge.challenge,
        issuedAt: challenge.issuedAt,
        expiresAt: challenge.expiresAt,
      })
      const verified = await verifyP256Sha256(body.publicKey, raw, body.signature)
      if (!verified) throw new FakeServerError(40128, 'pop_invalid')
      state.verifiedPopCount += 1
      if (
        state.active !== null &&
        state.active.state === 'active' &&
        state.active.kid !== body.kid
      ) {
        throw new FakeServerError(40127, 'already_registered')
      }
      state.active = { sid, kid: body.kid, spki: body.publicKey, fp, state: 'active' }
      return {
        sid,
        kid: body.kid,
        alg: 'ES256',
        state: 'active',
        registeredAt: Date.now(),
      } as unknown as T
    }

    if (method === 'GET' && url === AuthRoutes.SESSION_KEY_STATUS) {
      state.statusCalls += 1
      if (state.statusError !== null) {
        throw new FakeServerError(
          state.statusError.code,
          state.statusError.reason,
          'fake status error',
        )
      }
      const key =
        state.active === null
          ? {
              state: 'none',
              activeKid: null,
              alg: null,
              registeredAt: null,
              previousKid: null,
              previousRetireAt: null,
            }
          : {
              state: state.active.state,
              activeKid: state.active.state === 'active' ? state.active.kid : null,
              alg: 'ES256',
              registeredAt: 1,
              previousKid: null,
              previousRetireAt: null,
            }
      return {
        key,
        registration: { allowed: true, reason: 'fresh_login_ok' },
        signVersions: capability(),
      } as unknown as T
    }

    if (method === 'DELETE' && url === AuthRoutes.SESSION_KEY) {
      state.revokeCalls += 1
      if (state.active !== null) state.active = { ...state.active, state: 'revoked' }
      return true as unknown as T
    }

    throw new FakeServerError(40400, undefined, `unhandled ${method} ${url}`)
  }

  return { state, request }
}

interface EnvOptions {
  sid?: string
  preference?: 'auto' | 2 | 3
  storage?: KeyValueStorage
  server?: ReturnType<typeof createFakeSessionKeyServer>
  onTerminalFailure?: () => Promise<void> | void
}

function createEnv(options: EnvOptions = {}) {
  const sid = options.sid ?? SID_A
  const storage = options.storage ?? createMemoryStorage()
  const store = createSessionStore(storage)
  setSession(store, sid)
  const server = options.server ?? createFakeSessionKeyServer(store)
  const cleared: number[] = []
  const session: MobileSessionKeySession = createMobileSessionKeySession({
    store,
    request: (config) => server.request(config),
    // Node 无 IndexedDB → 真实纯 JS P-256 + 加密保存槽（与 Android WebCrypto 不可用时同路径）。
    backendOptions: { mode: 'pure-js', storage },
    ...(options.preference === undefined ? {} : { preference: options.preference }),
    onTerminalFailure: async () => {
      cleared.push(1)
      store.clearSession()
      await store.flush?.()
      options.onTerminalFailure?.()
    },
  })
  return { sid, storage, store, server, session, cleared }
}

function signerInput(
  overrides: Partial<SignerInput> & { method: string; path: string },
): SignerInput {
  return {
    url: overrides.path,
    headers: {},
    material: null,
    now: Date.now(),
    ...overrides,
  }
}

async function expectVerifiedV3(
  server: ReturnType<typeof createFakeSessionKeyServer>,
  headers: Record<string, string> | null,
  expected: {
    method: string
    path: string
    query?: string
    wireBody?: string
    contentType?: string
    ticketId?: string
  },
): Promise<string> {
  expect(headers).not.toBeNull()
  const h = headers!
  expect(h['X-Sign-Version']).toBe('3')
  expect(h['X-Timestamp']).toMatch(/^\d+$/)
  expect(h['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
  expect(h['X-Sign']).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
  const envelope = parseSignV3Envelope(h['X-Sign']!)
  expect(envelope).not.toBeNull()
  const active = server.state.active
  expect(active).not.toBeNull()
  expect(active!.state).toBe('active')
  expect(envelope!.kid).toBe(active!.kid)
  const raw = buildSignV3Raw({
    method: expected.method,
    path: expected.path,
    ...(expected.query === undefined ? {} : { query: expected.query }),
    ...(expected.contentType === undefined ? {} : { contentType: expected.contentType }),
    bodySha256Hex: createHash('sha256')
      .update(expected.wireBody ?? '', 'utf8')
      .digest('hex'),
    timestamp: h['X-Timestamp']!,
    nonce: h['X-Nonce']!,
    kid: envelope!.kid,
    sid: active!.sid,
    ...(expected.ticketId === undefined ? {} : { ticketId: expected.ticketId }),
    ua: MOBILE_APP_SIGN_UA,
  })
  await expect(verifyP256Sha256(active!.spki, raw, envelope!.signature)).resolves.toBe(true)
  return raw
}

describe('mobile session-key 编排（真实 P-256 / 真实验签的 fake backend）', () => {
  it('登录完成 → ensureRegistered(sid)：真实 PoP 登记；v3 头可独立重建 canonical 并验签（UA=walnut-miniapp）', async () => {
    const env = createEnv()
    await env.session.ensureAfterLogin()
    expect(env.server.state.challengeCalls).toBe(1)
    expect(env.server.state.registerCalls).toBe(1)
    expect(env.server.state.verifiedPopCount).toBe(1)
    expect(env.server.state.active?.state).toBe('active')
    const diag = await env.session.diagnose()
    expect(diag.mode).toBe('pure-js')
    expect(diag.storeKind).toBe('secure-storage')
    expect(diag.activeKid).toBe(env.server.state.active?.kid)
    expect(diag.v2Fallback).toBe(false)
    expect(env.cleared).toEqual([])

    const headers = await env.session.sign(signerInput({ method: 'GET', path: '/system/user/me' }))
    await expectVerifiedV3(env.server, headers, { method: 'GET', path: '/system/user/me' })
    expect(MOBILE_APP_SIGN_UA).toBe('walnut-miniapp')
    env.session.dispose()
  }, 30_000)

  it('ensure 幂等 + 单飞：并发 / 重复调用只 challenge + register 一次；不重复生成 key', async () => {
    const env = createEnv()
    await Promise.all([env.session.ensureAfterLogin(), env.session.ensureAfterLogin()])
    await env.session.ensureAfterLogin()
    expect(env.server.state.challengeCalls).toBe(1)
    expect(env.server.state.registerCalls).toBe(1)
    const kid = env.server.state.active?.kid

    const first = await env.session.sign(signerInput({ method: 'GET', path: '/x' }))
    const second = await env.session.sign(signerInput({ method: 'GET', path: '/x' }))
    expect(parseSignV3Envelope(first!['X-Sign']!)?.kid).toBe(kid)
    expect(parseSignV3Envelope(second!['X-Sign']!)?.kid).toBe(kid)
    // 每次签名都是新 timestamp/nonce（不复用旧 X-Sign）。
    expect(first!['X-Sign']).not.toBe(second!['X-Sign'])
    expect(first!['X-Nonce']).not.toBe(second!['X-Nonce'])
    env.session.dispose()
  }, 30_000)

  it('v3 canonical 与 wire 一致：query / JSON wireBody / content-type 归一 / X-Sign-Ticket 原值 / UA 固定', async () => {
    const env = createEnv()
    await env.session.ensureAfterLogin()
    const wireBody = JSON.stringify({ name: '中文', n: 1 })
    const headers = await env.session.sign(
      signerInput({
        method: 'POST',
        path: '/auth/example',
        query: 'a=1&b=%E4%B8%AD',
        wireBody,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Sign-Ticket': 'st_ticket_123',
          Authorization: 'Bearer should-not-leak-into-sign',
        },
      }),
    )
    const raw = await expectVerifiedV3(env.server, headers, {
      method: 'POST',
      path: '/auth/example',
      query: 'a=1&b=%E4%B8%AD',
      wireBody,
      contentType: 'application/json',
      ticketId: 'st_ticket_123',
    })
    expect(raw).toContain('st_ticket_123')
    expect(raw).toContain('walnut-miniapp')
    expect(raw).not.toContain('should-not-leak-into-sign')
    expect(raw.startsWith('v3\n')).toBe(true)
    // 任一字段被改 → 验签失败（canonical 真正绑定 body 哈希 / query / ticket）。
    const envelope = parseSignV3Envelope(headers!['X-Sign']!)!
    const bodyHash = createHash('sha256').update(wireBody, 'utf8').digest('hex')
    expect(raw).toContain(bodyHash)
    await expect(
      verifyP256Sha256(
        env.server.state.active!.spki,
        raw.replace(bodyHash, '0'.repeat(64)),
        envelope.signature,
      ),
    ).resolves.toBe(false)
    await expect(
      verifyP256Sha256(
        env.server.state.active!.spki,
        raw.replace('st_ticket_123', 'st_ticket_124'),
        envelope.signature,
      ),
    ).resolves.toBe(false)
    expect(headers!['X-Sign-Ticket']).toBe('st_ticket_123')
    env.session.dispose()
  }, 30_000)

  it('refresh 同 sid 不换 key：新 AT/RT 后仍用同一 kid；不重新 challenge / register', async () => {
    const env = createEnv()
    await env.session.ensureAfterLogin()
    const kid = env.server.state.active?.kid
    const before = await env.session.sign(signerInput({ method: 'GET', path: '/before' }))

    // 模拟 refresh 落盘：同 sid，新 AT / RT。
    setSession(env.store, SID_A, 'rt-refreshed')
    const after = await env.session.sign(signerInput({ method: 'GET', path: '/after' }))
    expect(parseSignV3Envelope(before!['X-Sign']!)?.kid).toBe(kid)
    expect(parseSignV3Envelope(after!['X-Sign']!)?.kid).toBe(kid)
    expect(env.server.state.challengeCalls).toBe(1)
    expect(env.server.state.registerCalls).toBe(1)
    expect(env.server.state.active?.kid).toBe(kid)
    env.session.dispose()
  }, 30_000)

  it('40128 challenge 重试：首次 register 被拒不丢 pending key → 换 challenge 重试一次成功', async () => {
    const env = createEnv()
    env.server.state.register40128Remaining = 1
    await env.session.ensureAfterLogin()
    expect(env.server.state.challengeCalls).toBe(2)
    expect(env.server.state.registerCalls).toBe(2)
    expect(env.server.state.verifiedPopCount).toBe(1)
    expect(env.server.state.active?.state).toBe('active')
    const headers = await env.session.sign(signerInput({ method: 'GET', path: '/after-retry' }))
    await expectVerifiedV3(env.server, headers, { method: 'GET', path: '/after-retry' })
    env.session.dispose()
  }, 30_000)

  it('40127 register_not_fresh：登录时登记失败 → 清会话（重登）+ 抛出；不伪造已登录', async () => {
    const env = createEnv()
    env.server.state.registerRejectReason = 'register_not_fresh'
    await expect(env.session.ensureAfterLogin()).rejects.toThrow()
    expect(env.cleared.length).toBe(1)
    expect(env.store.getSession()).toBeNull()
    expect(env.server.state.active).toBeNull()
    env.session.dispose()
  }, 30_000)

  it('40129 自动回退：auto 下服务端 v3 off → ensure 不抛错、清 pending、后续 sign 返回 null 走 v2；force=3 则清会话', async () => {
    const env = createEnv()
    env.server.state.mode = 'off'
    await expect(env.session.ensureAfterLogin()).resolves.toBeUndefined()
    expect(env.cleared).toEqual([])
    expect(env.store.getSession()).not.toBeNull()
    expect((await env.session.diagnose()).v2Fallback).toBe(true)
    await expect(
      env.session.sign(signerInput({ method: 'GET', path: '/v2-fallback' })),
    ).resolves.toBeNull()
    // pending 候选已清（不把一次失败 keygen 的 pending 留成「丢钥」）。
    await expect(env.session.diagnose()).resolves.toMatchObject({
      activeKid: null,
      v2Fallback: true,
    })

    const forced = createEnv({ preference: 3 })
    forced.server.state.mode = 'off'
    await expect(forced.session.ensureAfterLogin()).rejects.toThrow()
    expect(forced.cleared.length).toBe(1)
    expect(forced.store.getSession()).toBeNull()
    env.session.dispose()
    forced.session.dispose()
  }, 30_000)

  it('sessionKeyHeal：无本地 key 的已登录会话（40125 路径）→ ensure 登记后即可签 v3', async () => {
    const env = createEnv()
    // 未调用 ensureAfterLogin：模拟老会话 / 本地记录丢失，服务端 required 下首个 v2 请求会被 40125。
    await expect(env.session.sign(signerInput({ method: 'GET', path: '/x' }))).resolves.toBeNull()
    await env.session.heal()
    expect(env.server.state.active?.state).toBe('active')
    expect(env.server.state.challengeCalls).toBe(1)
    const headers = await env.session.sign(signerInput({ method: 'GET', path: '/x' }))
    await expectVerifiedV3(env.server, headers, { method: 'GET', path: '/x' })
    // 再次 heal：已有 active → 复用，不再 challenge。
    await env.session.heal()
    expect(env.server.state.challengeCalls).toBe(1)
    env.session.dispose()
  }, 30_000)

  it('sessionKeyHeal 终态：40127 register_not_fresh → 清会话并抛出（不原地循环重登）', async () => {
    const env = createEnv()
    env.server.state.registerRejectReason = 'register_not_fresh'
    await expect(env.session.heal()).rejects.toThrow()
    expect(env.cleared.length).toBe(1)
    expect(env.store.getSession()).toBeNull()
    env.session.dispose()
  }, 30_000)

  it('sessionKeyHeal 遇 40129：auto 下切 v2（不抛错），随后 sign 返回 null；force=3 清会话并抛', async () => {
    const env = createEnv()
    env.server.state.mode = 'off'
    await expect(env.session.heal()).resolves.toBeUndefined()
    expect(env.cleared).toEqual([])
    expect(env.store.getSession()).not.toBeNull()
    await expect(env.session.sign(signerInput({ method: 'GET', path: '/x' }))).resolves.toBeNull()

    const forced = createEnv({ preference: 3 })
    forced.server.state.mode = 'off'
    await expect(forced.session.heal()).rejects.toThrow()
    expect(forced.cleared.length).toBe(1)
    env.session.dispose()
    forced.session.dispose()
  }, 30_000)

  it('auto 回退后服务端恢复 v3：40125 heal 解除回退标记（复用本地 active key），sign 重新产 v3 头', async () => {
    const env = createEnv()
    await env.session.ensureAfterLogin()
    env.server.state.mode = 'off'
    await expect(env.session.fallbackToV2()).resolves.toBe(true)
    await expect(
      env.session.sign(signerInput({ method: 'GET', path: '/still-v2' })),
    ).resolves.toBeNull()

    env.server.state.mode = 'required'
    await expect(env.session.heal()).resolves.toBeUndefined()
    const headers = await env.session.sign(signerInput({ method: 'GET', path: '/back-to-v3' }))
    await expectVerifiedV3(env.server, headers, { method: 'GET', path: '/back-to-v3' })
    expect(env.server.state.challengeCalls).toBe(1)
    expect(env.server.state.registerCalls).toBe(1)
    expect((await env.session.diagnose()).v2Fallback).toBe(false)
    env.session.dispose()
  }, 30_000)

  it('fallbackToV2（40129 端口）：仅 auto 且服务端 off/recommended=2 返回 true；required / force 返回 false', async () => {
    const env = createEnv()
    await env.session.ensureAfterLogin()
    await expect(env.session.fallbackToV2()).resolves.toBe(false) // required → 不回退
    env.server.state.mode = 'off'
    await expect(env.session.fallbackToV2()).resolves.toBe(true)
    expect(env.server.state.statusCalls).toBeGreaterThanOrEqual(1)
    await expect(env.session.sign(signerInput({ method: 'GET', path: '/x' }))).resolves.toBeNull()

    const forced = createEnv({ preference: 3 })
    await forced.session.ensureAfterLogin()
    forced.server.state.mode = 'off'
    await expect(forced.session.fallbackToV2()).resolves.toBe(false)

    const forced2 = createEnv({ preference: 2 })
    await forced2.session.ensureAfterLogin()
    await expect(forced2.session.fallbackToV2()).resolves.toBe(false)
    expect(forced2.server.state.challengeCalls).toBe(0)
    env.session.dispose()
    forced.session.dispose()
    forced2.session.dispose()
  }, 30_000)

  it('v3R-06 40112 旧服务端：status 探针失败（404 / 40112）→ auto 粘性切 v2；40129 仍要求 status 确认', async () => {
    const env = createEnv()
    await env.session.ensureAfterLogin()
    env.server.state.statusError = { code: 40400 }
    await expect(env.session.fallbackToV2({ code: 40112 })).resolves.toBe(true)
    await expect(
      env.session.sign(signerInput({ method: 'GET', path: '/after-40112' })),
    ).resolves.toBeNull()
    expect((await env.session.diagnose()).v2Fallback).toBe(true)
    expect(env.cleared).toEqual([])
    expect(env.store.getSession()).not.toBeNull()

    // 40129 没有 status 确认 → 不降级（保持原语义）。
    const probeFail = createEnv()
    await probeFail.session.ensureAfterLogin()
    probeFail.server.state.statusError = { code: 40400 }
    await expect(probeFail.session.fallbackToV2({ code: 40129 })).resolves.toBe(false)
    await expect(probeFail.session.fallbackToV2()).resolves.toBe(false)

    // 旧服务端对 status 也回 40112（若探针走了签名路径）→ 40112 来源同样可切。
    const legacy = createEnv()
    await legacy.session.ensureAfterLogin()
    legacy.server.state.statusError = { code: 40112, reason: 'signature_invalid' }
    await expect(legacy.session.fallbackToV2({ code: 40112 })).resolves.toBe(true)
    env.session.dispose()
    probeFail.session.dispose()
    legacy.session.dispose()
  }, 30_000)

  it('v3R-06 40112 required 不降级；prefer（接受 v2）可切，40129 仍按原语义', async () => {
    const required = createEnv()
    await required.session.ensureAfterLogin()
    await expect(required.session.fallbackToV2({ code: 40112 })).resolves.toBe(false)
    await expect(
      required.session.sign(signerInput({ method: 'GET', path: '/required' })),
    ).resolves.not.toBeNull()
    expect(required.cleared).toEqual([])

    const prefer = createEnv()
    await prefer.session.ensureAfterLogin()
    prefer.server.state.mode = 'prefer'
    await expect(prefer.session.fallbackToV2({ code: 40112 })).resolves.toBe(true)

    const prefer29 = createEnv()
    await prefer29.session.ensureAfterLogin()
    prefer29.server.state.mode = 'prefer'
    await expect(prefer29.session.fallbackToV2({ code: 40129 })).resolves.toBe(false)
    required.session.dispose()
    prefer.session.dispose()
    prefer29.session.dispose()
  }, 30_000)

  it('登出 revoke（best-effort）：DELETE 撤销当前 key + 本地清空；之后 sign 返回 null；失败不抛', async () => {
    const env = createEnv()
    await env.session.ensureAfterLogin()
    await env.session.revokeForLogout()
    expect(env.server.state.revokeCalls).toBe(1)
    expect(env.server.state.active?.state).toBe('revoked')
    await expect(
      env.session.sign(signerInput({ method: 'GET', path: '/after-logout' })),
    ).resolves.toBeNull()
    await expect(env.session.diagnose()).resolves.toMatchObject({ activeKid: null })

    // 无 active key / 服务端 revoke 抛错：revokeForLogout 仍 resolve（best-effort）。
    const env2 = createEnv()
    await env2.session.revokeForLogout()
    expect(env2.server.state.revokeCalls).toBe(0)
    env.session.dispose()
    env2.session.dispose()
  }, 30_000)

  it('reload / 冷启动复用：同一存储的新 store + 新编排实例直接读回 local active，仍签同一 kid 且不挑战', async () => {
    const storage = createMemoryStorage()
    const env1 = createEnv({ storage })
    await env1.session.ensureAfterLogin()
    const kid = env1.server.state.active?.kid
    const coldStore = createSessionStore(storage)
    const coldSession = createMobileSessionKeySession({
      store: coldStore,
      request: (config) => env1.server.request(config),
      backendOptions: { mode: 'pure-js', storage },
    })
    const headers = await coldSession.sign(signerInput({ method: 'GET', path: '/cold' }))
    await expectVerifiedV3(env1.server, headers, { method: 'GET', path: '/cold' })
    expect(parseSignV3Envelope(headers!['X-Sign']!)?.kid).toBe(kid)
    expect(env1.server.state.challengeCalls).toBe(1)
    env1.session.dispose()
    coldSession.dispose()
  }, 30_000)

  it('换会话清理：新 sid 登录登记时清掉旧 sid 的 key，sign 使用新 key', async () => {
    const env = createEnv({ sid: SID_A })
    await env.session.ensureAfterLogin()
    const kidA = env.server.state.active?.kid

    setSession(env.store, SID_B, 'rt-b')
    // fake backend 只模拟「当前会话」的 key 槽；新 sid = 服务端侧还没有 key。
    env.server.state.active = null
    await env.session.ensureAfterLogin()
    // 经过一次 async 调用后重新读取（上面的 `active = null` 让 TS 把属性窄成 null）。
    const registeredAfter = env.server.state.active as { kid: string; sid: string } | null
    const kidB = registeredAfter?.kid
    expect(kidB).not.toBe(kidA)
    expect(registeredAfter?.sid).toBe(SID_B)
    const headers = await env.session.sign(signerInput({ method: 'GET', path: '/sid-b' }))
    await expectVerifiedV3(env.server, headers, { method: 'GET', path: '/sid-b' })
    // 旧 sid 记录已被清（避免换号后残留）。
    const stored = JSON.parse(
      env.storage.getItem(SESSION_STORAGE_KEYS.SESSION_KEYS) ?? '{"records":{}}',
    ) as { records: Record<string, StoredSessionKey> }
    expect(Object.keys(stored.records)).toEqual([SID_B])
    env.session.dispose()
  }, 30_000)

  it('丢钥 / 损坏记录 → 清会话重登（sign 抛错 + onTerminalFailure；不静默换新 key）', async () => {
    const env = createEnv()
    // 不登记，直接写入一条损坏记录（kid 为空 / 形态非法）→ SDK 校验判 key-lost。
    env.storage.setItem(
      SESSION_STORAGE_KEYS.SESSION_KEYS,
      JSON.stringify({ v: 1, records: { [SID_A]: { v: 1, sid: SID_A, kid: 'bad' } } }),
    )
    await expect(
      env.session.sign(signerInput({ method: 'GET', path: '/corrupt' })),
    ).rejects.toThrow(/corrupted/)
    expect(env.cleared.length).toBe(1)
    expect(env.store.getSession()).toBeNull()
    expect(env.server.state.challengeCalls).toBe(0)
    expect(env.server.state.active).toBeNull()

    // 登录时遇到损坏记录：ensureAfterLogin 也清会话（不把 corrupt 当无记录重新生成）。
    const env2 = createEnv()
    env2.storage.setItem(
      SESSION_STORAGE_KEYS.SESSION_KEYS,
      JSON.stringify({ v: 1, records: { [SID_A]: { v: 1, sid: SID_A, kid: 'bad' } } }),
    )
    await expect(env2.session.ensureAfterLogin()).rejects.toThrow()
    expect(env2.cleared.length).toBe(1)
    expect(env2.store.getSession()).toBeNull()
    env.session.dispose()
    env2.session.dispose()
  }, 30_000)

  it('未登录 / 无 sid：sign 返回 null（走既有 v2 / sign-free），ensureAfterLogin 不触碰网络', async () => {
    const storage = createMemoryStorage()
    const store = createSessionStore(storage)
    const server = createFakeSessionKeyServer(store)
    const session = createMobileSessionKeySession({
      store,
      request: (config) => server.request(config),
      backendOptions: { mode: 'pure-js', storage },
    })
    await expect(
      session.sign(signerInput({ method: 'GET', path: '/anonymous' })),
    ).resolves.toBeNull()
    await expect(session.ensureAfterLogin()).resolves.toBeUndefined()
    expect(server.state.challengeCalls).toBe(0)

    // 登录但历史 AT 无 sid（滚动升级窗口）：不登记、不阻塞登录，sign 返回 null。
    store.setSession({
      accessToken: `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(
        JSON.stringify({ userName: 'legacy', exp: Math.floor(Date.now() / 1000) + 3600 }),
      ).toString('base64url')}.sig`,
      refreshToken: 'rt-legacy',
      sessionKey: 'legacy',
      userName: 'legacy',
    })
    await expect(session.ensureAfterLogin()).resolves.toBeUndefined()
    await expect(session.sign(signerInput({ method: 'GET', path: '/legacy' }))).resolves.toBeNull()
    expect(server.state.challengeCalls).toBe(0)
    session.dispose()
  }, 30_000)
})

/** webcrypto 后端 + 同一编排层的冒烟（fake IDB 句柄持久化；真实 WebCrypto non-extractable 签名）。 */
describe('mobile session-key 编排 · WebCrypto non-extractable + IndexedDB 路径', () => {
  it('ensure → sign（真实 ECDSA）→ reload 复用 non-extractable 句柄；私钥不在记录 JSON 里', async () => {
    const storage = createMemoryStorage()
    const store = createSessionStore(storage)
    setSession(store, SID_A)
    const server = createFakeSessionKeyServer(store)
    const idb = createFakeIdbFactory()
    const session = createMobileSessionKeySession({
      store,
      request: (config) => server.request(config),
      backendOptions: { mode: 'webcrypto', idbFactory: idb.factory },
    })
    await session.ensureAfterLogin()
    expect(server.state.verifiedPopCount).toBe(1)
    const diag = await session.diagnose()
    expect(diag.mode).toBe('webcrypto')
    expect(diag.storeKind).toBe('indexeddb')
    const headers = await session.sign(signerInput({ method: 'GET', path: '/webcrypto' }))
    await expectVerifiedV3(server, headers, { method: 'GET', path: '/webcrypto' })

    // 记录里没有 JWK / d 等私钥字段（CryptoKey 句柄只经 IDB 结构化克隆）。
    expect(storage.getItem(SESSION_STORAGE_KEYS.SESSION_KEYS)).toBeNull()
    const rawIdb = JSON.stringify([
      ...(idb.raw.databases
        .get('walnut-mobile-session-keys')
        ?.stores.get('session_keys')
        ?.values() ?? []),
    ])
    expect(rawIdb).not.toContain('"d"')

    // reload：新 store / 新 session / 新 backend（同一 IDB）。
    const coldStore = createSessionStore(storage)
    const cold = createMobileSessionKeySession({
      store: coldStore,
      request: (config) => server.request(config),
      backendOptions: { mode: 'webcrypto', idbFactory: idb.factory },
    })
    const coldHeaders = await cold.sign(signerInput({ method: 'GET', path: '/webcrypto-cold' }))
    await expectVerifiedV3(server, coldHeaders, { method: 'GET', path: '/webcrypto-cold' })
    expect(parseSignV3Envelope(coldHeaders!['X-Sign']!)?.kid).toBe(server.state.active?.kid)
    expect(server.state.challengeCalls).toBe(1)
    session.dispose()
    cold.dispose()
  }, 30_000)
})
