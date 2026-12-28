import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import {
  buildSignV3Raw,
  MINIAPP_SIGN_UA,
  parseSignV3Envelope,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
} from '@walnut/sign-sdk/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAuthSession, getAccessToken, setAuthSession } from '@/api/auth-token'
import {
  createMiniAppSessionKeyController,
  resetMiniAppSessionKeyForTests,
  setMiniAppSessionKeyControllerForTests,
} from '@/api/session-key'
import {
  createMemoryStorage,
  createTestP256Provider,
  sha256HexOfText,
  TEST_DEVICE_ID,
  TEST_SID,
  TEST_USER_ID,
} from '@/api/session-key/__tests__/test-session-key-harness'
import { createMiniAppSessionKeyStore } from '@/api/session-key/session-key-store'
import { createMiniAppSessionKeyTransport } from '@/api/session-key/session-key-transport'
import {
  configureMiniAppSignHandshake,
  ensureSigningCredentials,
  resetMiniAppSignHandshakeForTests,
} from '@/api/sign-handshake'
import { axiosInstance } from '@/http/axios-client'

/**
 * V3R-02 跨层：真实 runtime（axios 拦截器）+ 真实 `@walnut/session-key-sdk` manager + 真实 pure-JS
 * P-256 + 真实 transport 预签 + 本地 fake backend（`axiosInstance.instance.defaults.adapter`）：
 * ensure → rotate（预签基准 active key + sign:'none' → 不死锁）→ 宽限内再 rotate 40127
 * rotation_in_progress（不清会话 / 回滚候选 / 旧 key 仍可签）→ 宽限后 rotate 成功 → revoke 预签。
 */

const SESSION_KEY = Buffer.alloc(32, 21).toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'

function accessTokenFor(sid: string): string {
  const payload = Buffer.from(
    JSON.stringify({ userId: TEST_USER_ID, userName: 'admin', sid, jti: 'j1', ct: 'miniapp' }),
    'utf8',
  ).toString('base64url')
  return `header.${payload}.signature`
}

interface KeyFacts {
  kid: string
  spki: string
  fp: string
}

interface FakeBackend {
  readonly active: () => KeyFacts | null
  readonly rotationSawOldKid: () => string | null
  readonly revokeSawKid: () => string | null
  readonly order: () => string[]
}

function installFakeBackend(clock: { now: number }): FakeBackend {
  let active: KeyFacts | null = null
  let retiring: { kid: string; retireAt: number } | null = null
  let rotationSawOldKid: string | null = null
  let revokeSawKid: string | null = null
  const order: string[] = []
  const challenges = new Map<
    string,
    { challenge: string; purpose: 'register' | 'rotate'; issuedAt: number; expiresAt: number }
  >()
  const GRACE_MS = 120_000

  const readHeader = (config: InternalAxiosRequestConfig, name: string): string => {
    const headers = config.headers as unknown as { get?: (key: string) => unknown }
    const value = headers?.get?.(name)
    return typeof value === 'string' ? value : ''
  }
  const bodyOf = (config: InternalAxiosRequestConfig): Record<string, unknown> => {
    if (typeof config.data === 'string') return JSON.parse(config.data) as Record<string, unknown>
    if (config.data !== null && typeof config.data === 'object') {
      return config.data as Record<string, unknown>
    }
    return {}
  }
  const pathOf = (config: InternalAxiosRequestConfig): string => {
    const url = String(config.url ?? '')
    const index = url.indexOf('/w/v1')
    return index >= 0 ? url.slice(index + 5) : url
  }
  const signResponseHeader = (
    config: InternalAxiosRequestConfig,
    bodyText: string,
  ): string | null => {
    const sign = readHeader(config, 'x-sign')
    const nonce = readHeader(config, 'x-nonce')
    const timestamp = Number(readHeader(config, 'x-timestamp'))
    if (
      !/^v3\.(?:sk1|pk1)-[\w-]{16}\.[\w-]{86}$/.test(sign) ||
      nonce === '' ||
      !Number.isFinite(timestamp)
    ) {
      return null
    }
    const epoch = Math.floor(timestamp / (12 * 60 * 60 * 1000))
    const ikm = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
    const key = Buffer.from(
      hkdfSync(
        'sha256',
        ikm,
        Buffer.from(AES_KEY, 'utf8'),
        Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
        32,
      ),
    )
    const method = String(config.method ?? 'get').toUpperCase()
    const path = pathOf(config).split('?')[0]!.toLowerCase() || '/'
    const bodyHash = createHash('sha256').update(bodyText, 'utf8').digest('hex')
    const raw =
      `resp-v3\n${Buffer.byteLength(method)}:${method}\n` +
      `${Buffer.byteLength(path)}:${path}\n` +
      `${Buffer.byteLength(nonce)}:${nonce}\n3:200\n64:${bodyHash}\n`
    const header = `v3.e${epoch}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
    return header
  }
  const ok = (config: InternalAxiosRequestConfig, data: unknown) => {
    const body = { code: Code.SUCCESS, msg: 'ok', data }
    const bodyText = JSON.stringify(body)
    const signature = signResponseHeader(config, bodyText)
    return {
      // 已签名 v3 会话（含预签 rotate/revoke）成功响应必须带 X-Response-Sign；未签请求保持对象。
      data: signature === null ? body : bodyText,
      status: 200,
      statusText: 'OK',
      headers: signature === null ? {} : { 'x-response-sign': signature },
      config,
    }
  }
  const fail = (config: InternalAxiosRequestConfig, code: number, reason: string) => ({
    data: { code, msg: `code ${code}`, data: null, meta: { reason } },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  })
  const challengeFor = (purpose: 'register' | 'rotate') => {
    const now = clock.now
    const id = `sc_${randomBytes(16).toString('hex')}`
    const record = {
      challenge: randomBytes(32).toString('base64url'),
      purpose,
      issuedAt: now,
      expiresAt: now + 120_000,
    }
    challenges.set(id, record)
    return {
      challengeId: id,
      challenge: record.challenge,
      purpose,
      sid: TEST_SID,
      userId: TEST_USER_ID,
      deviceId: TEST_DEVICE_ID,
      issuedAt: record.issuedAt,
      expiresAt: record.expiresAt,
    }
  }

  const adapter: AxiosAdapter = async (config) => {
    const path = pathOf(config)
    const method = String(config.method ?? 'get').toUpperCase()
    order.push(`${method} ${path}`)

    if (method === 'GET' && path === AuthRoutes.SESSION_KEY_STATUS) {
      const state = active === null ? 'none' : 'active'
      return ok(config, {
        key: {
          state,
          activeKid: active?.kid ?? null,
          alg: active === null ? null : 'ES256',
          registeredAt: active === null ? null : clock.now,
          previousKid: retiring !== null && clock.now < retiring.retireAt ? retiring.kid : null,
          previousRetireAt:
            retiring !== null && clock.now < retiring.retireAt ? retiring.retireAt : null,
        },
        registration: { allowed: active === null, reason: 'fresh_login_ok' },
        signVersions: { mode: 'prefer', accepted: [2, 3], required: false, recommended: 3 },
      })
    }

    if (method === 'POST' && path === AuthRoutes.SESSION_KEY_CHALLENGE) {
      const body = bodyOf(config)
      const purpose = body.purpose === 'rotate' ? 'rotate' : 'register'
      if (purpose === 'register' && active !== null) {
        return fail(config, Code.UNAUTHORIZED_SESSION_KEY_REVOKED, 'already_registered')
      }
      if (purpose === 'rotate') {
        if (active === null) {
          return fail(config, Code.UNAUTHORIZED_SESSION_KEY_REVOKED, 'rotation_old_key_mismatch')
        }
        if (retiring !== null && clock.now < retiring.retireAt) {
          return fail(config, Code.UNAUTHORIZED_SESSION_KEY_REVOKED, 'rotation_in_progress')
        }
      }
      return ok(config, challengeFor(purpose))
    }

    if (method === 'POST' && path === AuthRoutes.SESSION_KEY_REGISTER) {
      const body = bodyOf(config)
      const pending = challenges.get(String(body.challengeId))
      challenges.delete(String(body.challengeId))
      if (pending === undefined || pending.purpose !== 'register') {
        return fail(config, Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID, 'challenge_invalid')
      }
      const spki = String(body.publicKey)
      const kid = sessionKeyKidForSpki(spki)
      if (kid !== body.kid) {
        return fail(config, Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID, 'kid_mismatch')
      }
      active = { kid, spki, fp: sessionKeyFingerprint(spki) }
      return ok(config, {
        sid: TEST_SID,
        kid,
        alg: 'ES256',
        state: 'active',
        registeredAt: clock.now,
      })
    }

    if (method === 'POST' && path === AuthRoutes.SESSION_KEY_ROTATE) {
      const body = bodyOf(config)
      // 预签断言：X-Sign 必须是基准 active key 签的 v3，请求 layer 走 sign:'none'（不触 manager signer）。
      const envelope = parseSignV3Envelope(readHeader(config, 'x-sign'))
      const rawBody = typeof config.data === 'string' ? config.data : JSON.stringify(config.data)
      const rawCanonical = buildSignV3Raw({
        method: 'POST',
        path,
        contentType: 'application/json',
        bodySha256Hex: sha256HexOfText(rawBody),
        timestamp: readHeader(config, 'x-timestamp'),
        nonce: readHeader(config, 'x-nonce'),
        kid: envelope?.kid ?? '',
        sid: TEST_SID,
        ua: MINIAPP_SIGN_UA,
      })
      if (
        envelope === null ||
        active === null ||
        envelope.kid !== active.kid ||
        readHeader(config, 'x-sign-version') !== '3' ||
        rawCanonical.length === 0
      ) {
        return fail(config, Code.UNAUTHORIZED_SESSION_KEY_INVALID, 'signature_invalid')
      }
      rotationSawOldKid = envelope.kid
      const pending = challenges.get(String(body.challengeId))
      challenges.delete(String(body.challengeId))
      if (pending === undefined || pending.purpose !== 'rotate') {
        return fail(config, Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID, 'challenge_invalid')
      }
      const spki = String(body.publicKey)
      const kid = sessionKeyKidForSpki(spki)
      if (kid !== body.kid || body.previousKid !== active.kid) {
        return fail(config, Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID, 'kid_mismatch')
      }
      const previous = active
      const retireAt = clock.now + GRACE_MS
      active = { kid, spki, fp: sessionKeyFingerprint(spki) }
      retiring = { kid: previous.kid, retireAt }
      return ok(config, { activeKid: kid, previousKid: previous.kid, previousRetireAt: retireAt })
    }

    if (method === 'DELETE' && path === AuthRoutes.SESSION_KEY) {
      const envelope = parseSignV3Envelope(readHeader(config, 'x-sign'))
      revokeSawKid = envelope?.kid ?? null
      if (envelope === null || active === null || envelope.kid !== active.kid) {
        return fail(config, Code.UNAUTHORIZED_SESSION_KEY_INVALID, 'signature_invalid')
      }
      return ok(config, true)
    }

    return fail(config, Code.NOT_FOUND_DATA_NOT_FOUND, 'not_found')
  }

  ;(
    axiosInstance as unknown as { instance: { defaults: { adapter: AxiosAdapter } } }
  ).instance.defaults.adapter = adapter

  return {
    active: () => active,
    rotationSawOldKid: () => rotationSawOldKid,
    revokeSawKid: () => revokeSawKid,
    order: () => order,
  }
}

function installController(clock: { now: number }) {
  const provider = createTestP256Provider()
  const store = createMiniAppSessionKeyStore({
    provider,
    storage: createMemoryStorage(),
    prepare: async () => true,
  })
  const relogin: unknown[] = []
  let controller: ReturnType<typeof createMiniAppSessionKeyController> | null = null
  const transport = createMiniAppSessionKeyTransport(
    async (config) =>
      (await axiosInstance.request({
        method: config.method,
        url: config.url,
        ...(config.data === undefined ? {} : { data: config.data }),
        ...(config.headers === undefined ? {} : { headers: config.headers }),
        ...(config.policy === undefined ? {} : { _walnut: { policy: config.policy } }),
      } as never)) as unknown,
    {
      lifecycle: {
        signLifecycle: async (input) =>
          controller === null ? null : await controller.signLifecycleRequest(input),
      },
    },
  )
  controller = createMiniAppSessionKeyController({
    provider,
    store,
    transport,
    getSid: () => TEST_SID,
    now: () => clock.now,
    randomBytes: (length: number) => new Uint8Array(randomBytes(length)),
    onReloginRequired: (input) => {
      relogin.push(input)
    },
  })
  return { controller, store, relogin }
}

const originalAdapter = (
  axiosInstance as unknown as { instance: { defaults: { adapter?: AxiosAdapter } } }
).instance.defaults.adapter

async function seedHandshake(): Promise<void> {
  configureMiniAppSignHandshake({
    post: async (config) => {
      if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
        return {
          challengeId: 'challenge-1',
          challenge: 'Y2hhbGxlbmdl',
          expiresAt: Date.now() + 60_000,
        }
      }
      if (config.url === SecurityRoutes.SIGN_INITIAL) return true
      if (config.url === SecurityRoutes.SIGN_AES_KEY) {
        return { aesKey: 'ZW5jcnlwdGVkLWFlcw==', hkdfInfo: 'walnut-reqsign-v2' }
      }
      throw new Error(`unexpected handshake url: ${config.url}`)
    },
    devicePort: {
      ensure: async () => ({
        publicKeyPem: '-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----',
        decryptChallenge: async () => 'nonce-from-challenge',
        decryptResponseField: async () => AES_KEY,
      }),
    },
  })
  await ensureSigningCredentials()
}

beforeEach(async () => {
  resetMiniAppSignHandshakeForTests()
  clearAuthSession()
  setAuthSession({
    accessToken: accessTokenFor(TEST_SID),
    sessionKey: SESSION_KEY,
    userName: 'admin',
  })
  await seedHandshake()
})

afterEach(() => {
  ;(
    axiosInstance as unknown as { instance: { defaults: { adapter?: AxiosAdapter } } }
  ).instance.defaults.adapter = originalAdapter
  vi.restoreAllMocks()
  setMiniAppSessionKeyControllerForTests(null)
  resetMiniAppSessionKeyForTests()
  resetMiniAppSignHandshakeForTests()
  clearAuthSession()
})

describe('miniapp V3R-02 跨层：真实 manager.rotate + 生命周期预签（不重入 signer 死锁）', () => {
  it('ensure → rotate（预签基准 active）→ 宽限内 40127 rotation_in_progress 不清会话/旧 key 可签 → 宽限后 rotate 成功', async () => {
    // 响应签验签按真实时钟校验响应 epoch 窗口，测试时钟需与真实时间同窗（仅需秒级一致）。
    const clock = { now: Date.now() }
    const backend = installFakeBackend(clock)
    const { controller, store, relogin } = installController(clock)

    // ensure 也走真实 HTTP 层（status/challenge/register，SignFree）。
    const ensured = await controller.ensureAfterLogin()
    if (ensured.status !== 'active') throw new Error(`expected active, got ${ensured.status}`)
    const k1 = ensured.kid
    expect(backend.active()?.kid).toBe(k1)

    // 1) rotate：manager.rotate 持 sid 锁期间，rotate 请求用**基准 active key（k1）预签 + sign:'none'**。
    const rotated = await controller.rotate()
    const k2 = rotated.kid
    expect(k2).not.toBe(k1)
    expect(backend.rotationSawOldKid()).toBe(k1)
    expect((await store.load(TEST_SID))?.kid).toBe(k2)
    expect((await store.load(TEST_SID))?.rotation).toBeUndefined()

    // 2) 宽限内再次 rotate → challenge(rotate) 40127 rotation_in_progress：不清会话、不重登、回滚候选。
    await expect(controller.rotate()).rejects.toMatchObject({ code: 'rotation-in-progress' })
    expect(relogin).toEqual([])
    expect(getAccessToken()).not.toBe('')
    const afterFail = await store.load(TEST_SID)
    expect(afterFail?.kid).toBe(k2)
    expect(afterFail?.rotation).toBeUndefined()
    expect(backend.active()?.kid).toBe(k2)

    // 旧 key（k2）在宽限内仍可签：signRequest 用本地 active k2 产出可验 v3 头。
    const signed = await controller.signRequest(TEST_SID, {
      method: 'GET',
      path: '/x',
      wireBody: null,
      headers: {},
      now: clock.now,
      nonce: 'a'.repeat(32),
    })
    expect(parseSignV3Envelope(signed['X-Sign'] ?? '')?.kid).toBe(k2)

    // 3) 宽限后再 rotate → 成功（新 k3）。
    clock.now += 121_000
    const rotatedAgain = await controller.rotate()
    const k3 = rotatedAgain.kid
    expect(k3).not.toBe(k2)
    expect(backend.rotationSawOldKid()).toBe(k2)
    expect((await store.load(TEST_SID))?.kid).toBe(k3)

    // 4) revoke 同样预签（基准 active k3）+ sign:'none'。
    await expect(controller.revoke()).resolves.toMatchObject({ sid: TEST_SID, revoked: true })
    expect(backend.revokeSawKid()).toBe(k3)
    expect(await store.listSids()).toEqual([])
  })

  it('rotate 成功（无 rotation 候选时）不会经由 manager signer 重入：请求日志里只有预签 v3 头', async () => {
    const clock = { now: Date.now() }
    const backend = installFakeBackend(clock)
    const { controller } = installController(clock)
    await controller.ensureAfterLogin()
    const before = backend.order().length
    await controller.rotate()
    const requests = backend.order().slice(before)
    // rotate 只发 challenge(rotate) + rotate 两个 HTTP；无 signer / reconcile 额外请求。
    expect(requests).toEqual(['POST /auth/session-key/challenge', 'POST /auth/session-key/rotate'])
  })
})
