import type { NestExpressApplication } from '@nestjs/platform-express'
import type { KeyObject } from 'node:crypto'
import type { WalnutAuthTokens } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { Buffer } from 'node:buffer'
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  hkdfSync,
  randomUUID,
  sign,
} from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  buildSessionKeyPopRaw,
  buildSignV3RequestHeaders,
  prepareSignV3Request,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
} from '@walnut/sign-sdk/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { resignAccessToken } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'
import { generateNonce, WALNUT_TEST_USER_AGENT } from '../helpers/sign-handshake'

/**
 * Round12 · Sign v3（每会话 P-256）+ `/auth/session-key/*` 生命周期真实 HTTP API spec
 * 覆盖：off/observe/prefer/required 与回滚；challenge 一次性；register 错 PoP/kid/sid/alg/过期；
 * v3 请求成功 + 响应签仍 HMAC v2（响应 kid=`e<epoch>`）；错 sid/未知 kid/重放/越窗/缺设备；
 * rotate 错旧 proof→成功→宽限→rotation_in_progress；required 防降级 + MFA-pending 宽限；revoke。
 * 测试侧用 Node crypto 生成 P-256 key + 共享 protocol 拼 canonical/PoP 原文，不复制服务端 canonical。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */
const RESPONSE_SIGN_HEADER = 'x-response-sign'
const RESPONSE_ENVELOPE_PATTERN = /^v2\.(e\d+)\.([0-9a-f]{64})$/

interface TestP256Key {
  privateKey: KeyObject
  spki: string
  kid: string
}

interface ChallengeData {
  challengeId: string
  challenge: string
  purpose: 'register' | 'rotate'
  sid: string
  userId: string
  deviceId: string
  issuedAt: number
  expiresAt: number
}

function makeP256Key(): TestP256Key {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  return { privateKey, spki, kid: sessionKeyKidForSpki(spki) }
}

function es256Sign(key: TestP256Key, message: string): string {
  return sign('sha256', Buffer.from(message, 'utf8'), {
    key: key.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')
}

function sidOfAccessToken(accessToken: string): string {
  const payload = JSON.parse(
    Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
  ) as { sid?: string }
  return payload.sid ?? ''
}

/** 客户端侧响应签验证（独立复刻 kResp / resp-v2 raw；不 import 服务端 helper）。 */
function verifyResponseSign(input: {
  header: string | undefined
  rawBody: string
  nonce: string
  status: number
  sessionKey: string
  aesKey: string
}): boolean {
  const matched = RESPONSE_ENVELOPE_PATTERN.exec(input.header ?? '')
  if (matched === null) return false
  const epoch = Number(matched[1]!.slice(1))
  const ikm = createHash('sha256').update(Buffer.from(input.sessionKey, 'base64')).digest()
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      Buffer.from(input.aesKey, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
      32,
    ),
  )
  const bodyHash = createHash('sha256').update(input.rawBody, 'utf8').digest('hex')
  const raw =
    `resp-v2\n${Buffer.byteLength(input.nonce, 'utf8')}:${input.nonce}\n` +
    `${Buffer.byteLength(String(input.status), 'utf8')}:${input.status}\n` +
    `${Buffer.byteLength(bodyHash, 'utf8')}:${bodyHash}\n`
  return createHmac('sha256', key).update(raw, 'utf8').digest('hex') === matched[2]
}

describe('Round12 · Sign v3 会话 P-256 生命周期与验签（真实 HTTP / 隔离 PG+Redis）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let pendingClient: WalnutApiClient
  let fixture: WalnutRootUserFixture
  let pendingFixture: WalnutRootUserFixture
  let authTokens: WalnutAuthTokens
  let token: string
  let sid: string
  let actor: { userId: string; sid: string; deviceId: string }

  const seed8 = randomUUID().slice(0, 8)
  const keyA = makeP256Key()
  const keyB = makeP256Key()
  const keyC = makeP256Key()

  function setMode(mode: 'off' | 'observe' | 'prefer' | 'required'): void {
    const raw = app.get(ConfigService).get<{ mode?: string }>('app.signV3')
    if (raw === undefined) throw new Error('app.signV3 config missing')
    raw.mode = mode
  }

  function authHeader(): Record<string, string> {
    return { Authorization: `Bearer ${token}` }
  }

  async function issueChallenge(
    purpose: 'register' | 'rotate',
    previousKid?: string,
  ): Promise<ChallengeData> {
    const res = await api.root('POST', api.apiPath('/auth/session-key/challenge'), {
      purpose,
      ...(previousKid === undefined ? {} : { previousKid }),
    })
    expectOk(res, `challenge(${purpose})`)
    return bodyOf<ChallengeData>(res).data
  }

  function popRawFor(
    purpose: 'register' | 'rotate',
    key: TestP256Key,
    challenge: ChallengeData,
    overrides: { sid?: string; previousKid?: string } = {},
  ): string {
    return buildSessionKeyPopRaw({
      purpose,
      sid: overrides.sid ?? sid,
      userId: actor.userId,
      deviceId: actor.deviceId,
      kid: key.kid,
      alg: 'ES256',
      spkiSha256Hex: sessionKeyFingerprint(key.spki),
      previousKid: overrides.previousKid ?? '',
      challengeId: challenge.challengeId,
      challenge: challenge.challenge,
      issuedAt: challenge.issuedAt,
      expiresAt: challenge.expiresAt,
    })
  }

  async function registerKey(
    key: TestP256Key,
    challenge: ChallengeData,
    overrides: {
      signature?: string
      kid?: string
      alg?: string
      publicKey?: string
      sid?: string
    } = {},
  ) {
    const raw = popRawFor('register', key, challenge, {
      ...(overrides.sid === undefined ? {} : { sid: overrides.sid }),
    })
    const res = await api.root('POST', api.apiPath('/auth/session-key/register'), {
      challengeId: challenge.challengeId,
      kid: overrides.kid ?? key.kid,
      alg: overrides.alg ?? 'ES256',
      publicKey: overrides.publicKey ?? key.spki,
      signature: overrides.signature ?? es256Sign(key, raw),
    })
    return { res, raw }
  }

  interface V3FetchOptions {
    method: 'GET' | 'POST' | 'DELETE'
    path: string
    body?: unknown
    key: TestP256Key
    sid?: string
    timestamp?: number
    nonce?: string
    kid?: string
  }

  async function v3Fetch(options: V3FetchOptions) {
    const url = api.apiPath(options.path)
    const wireBody = options.body === undefined ? null : JSON.stringify(options.body)
    const prepared = prepareSignV3Request(
      {
        method: options.method,
        path: options.path,
        ...(options.body === undefined ? {} : { wireBody }),
      },
      {
        timestamp: options.timestamp ?? Date.now(),
        nonce: options.nonce ?? generateNonce(),
        kid: options.kid ?? options.key.kid,
        sid: options.sid ?? sid,
      },
      WALNUT_TEST_USER_AGENT,
    )
    const headers: Record<string, string> = {
      ...buildSignV3RequestHeaders(prepared, es256Sign(options.key, prepared.raw)),
      ...authHeader(),
    }
    const res = await api.unsigned(options.method, url, options.body, headers)
    return { res, headers, nonce: prepared.nonce }
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    fixture = await registerRootUserFixture(app, api.pgDataSource, `session-key-${seed8}`)
    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
    // 第二个真实会话（同账号另一设备）：**不** seed MFA verified cache → 真正的「MFA 未完成」fresh pending。
    // 用独立账号避免同账号同端新登录触发 `onNewLogin: replace` 把主会话顶掉（主会话需保持有效）。
    pendingFixture = await registerRootUserFixture(
      app,
      api.pgDataSource,
      `session-key-pending-${seed8}`,
    )
    pendingClient = await WalnutApiClient.create(app)
    pendingClient.setAuth(await performHttpOpaqueLogin(pendingClient, app, pendingFixture))
    authTokens = tokens
    token = tokens.accessToken
    sid = sidOfAccessToken(token)
    actor = { userId: fixture.userId, sid, deviceId: api.deviceId }
    expect(sid).toMatch(/^[0-9a-f]{32}$/)
  })

  afterAll(async () => {
    setMode('off')
    if (api !== undefined) {
      const pg = api.pgDataSource
      if (fixture !== undefined) {
        await pg.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      }
      if (pendingFixture !== undefined) {
        await pg.query('DELETE FROM sys_user WHERE id = $1', [pendingFixture.userId])
      }
      const deviceIds = [api.deviceId, pendingClient?.deviceId].filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      )
      for (const deviceId of deviceIds) {
        await pg.query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
      }
      if (fixture !== undefined) {
        await cleanupRootUserFixture(pg, fixture)
      }
      if (pendingFixture !== undefined) {
        await cleanupRootUserFixture(pg, pendingFixture)
      }
      const fragments = [seed8, ...deviceIds, fixture?.userId, pendingFixture?.userId].filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      )
      await api.cleanupWalnutCacheKeys(...fragments)
    }
    await app?.close()
  })

  it('off（默认）：challenge → 40129 v3_disabled；v3 请求 → 40129；status 可读且 accepted=[2]；v2 照旧', async () => {
    setMode('off')

    const challengeRes = await api.root('POST', api.apiPath('/auth/session-key/challenge'), {
      purpose: 'register',
    })
    expect(bodyOf(challengeRes).code).toBe(40129)
    expect(bodyOf(challengeRes).meta?.reason).toBe('v3_disabled')

    const v3 = await v3Fetch({
      method: 'GET',
      path: '/auth/permissions',
      key: keyA,
    })
    expect(bodyOf(v3.res).code).toBe(40129)
    expect(bodyOf(v3.res).meta?.reason).toBe('v3_disabled')

    const statusRes = await api.root('GET', api.apiPath('/auth/session-key/status'))
    expectOk(statusRes, 'status under off')
    const status = bodyOf<{
      key: { state: string }
      registration: { allowed: boolean; reason: string }
      signVersions: { mode: string; accepted: number[]; recommended: number; required: boolean }
    }>(statusRes).data
    expect(status.key.state).toBe('none')
    expect(status.registration).toEqual({ allowed: false, reason: 'v3_disabled' })
    expect(status.signVersions).toEqual({
      mode: 'off',
      accepted: [2],
      recommended: 2,
      required: false,
    })

    // MFA-pending 登录死锁回归：status 为 MFAFree 只读端点 —— fresh MFA-pending 会话在
    // off 下也能安全读取（20000，registration.allowed=false），不再 40115 触发全局 MFA effect。
    const pendingStatusRes = await pendingClient.root(
      'GET',
      pendingClient.apiPath('/auth/session-key/status'),
    )
    expectOk(pendingStatusRes, 'MFA-pending status under off (MFAFree)')
    const pendingStatus = bodyOf<{
      key: { state: string }
      registration: { allowed: boolean; reason: string }
      signVersions: { mode: string }
    }>(pendingStatusRes).data
    expect(pendingStatus.key.state).toBe('none')
    expect(pendingStatus.registration).toEqual({ allowed: false, reason: 'v3_disabled' })
    expect(pendingStatus.signVersions.mode).toBe('off')

    // status MFAFree 不泄漏登记能力：MFA-pending 的 challenge 仍被 MFA guard 拒绝（不能登记 sk1）。
    const pendingChallenge = await pendingClient.root(
      'POST',
      pendingClient.apiPath('/auth/session-key/challenge'),
      { purpose: 'register' },
    )
    expect([40114, 40115]).toContain(bodyOf(pendingChallenge).code)

    // v2 回归：off 只拒 v3，v2 已认证请求仍通过
    expectOk(await api.root('GET', api.apiPath('/auth/permissions')), 'v2 under v3 off')
  })

  it('observe：challenge 模板 / 错 PoP / 错 kid / 错 sid / 错 alg / 过期 challenge 全部 40128', async () => {
    setMode('observe')

    // challenge 模板：绑定 sid / userId / deviceId / purpose，TTL 120s
    const challenge = await issueChallenge('register')
    expect(challenge.challengeId).toMatch(/^sc_[0-9a-f]{32}$/)
    expect(challenge.challenge).toMatch(/^[\w-]{43}$/)
    expect(challenge.purpose).toBe('register')
    expect(challenge.sid).toBe(sid)
    expect(challenge.userId).toBe(actor.userId)
    expect(challenge.deviceId).toBe(actor.deviceId)
    expect(challenge.expiresAt - challenge.issuedAt).toBe(120_000)

    // 错 PoP：用另一把私钥签 PoP 原文 → 40128 pop_invalid
    const wrongPop = await registerKey(keyA, challenge, {
      signature: (() => {
        const raw = popRawFor('register', keyA, challenge)
        return es256Sign(keyB, raw)
      })(),
    })
    expect(bodyOf(wrongPop.res).code).toBe(40128)
    expect(bodyOf(wrongPop.res).meta?.reason).toBe('pop_invalid')

    // 同 challenge 重放（已消费）→ 40128 challenge_invalid（一次性）
    const replayed = await registerKey(keyA, challenge)
    expect(bodyOf(replayed.res).code).toBe(40128)
    expect(bodyOf(replayed.res).meta?.reason).toBe('challenge_invalid')

    // 错 kid：SPKI 属于 keyA，却提交 keyB.kid → 40128 kid_mismatch
    const kidMismatch = await registerKey(keyA, await issueChallenge('register'), {
      kid: keyB.kid,
    })
    expect(bodyOf(kidMismatch.res).code).toBe(40128)
    expect(bodyOf(kidMismatch.res).meta?.reason).toBe('kid_mismatch')

    // 错 sid：PoP 原文用另一个 sid 签 → 服务端用 AT 的 sid 重建 → 40128 pop_invalid
    const wrongSid = await registerKey(keyA, await issueChallenge('register'), {
      sid: 'f'.repeat(32),
    })
    expect(bodyOf(wrongSid.res).code).toBe(40128)
    expect(bodyOf(wrongSid.res).meta?.reason).toBe('pop_invalid')

    // 错 alg：不是 ES256 → 40128 alg_unsupported
    const wrongAlg = await registerKey(keyA, await issueChallenge('register'), {
      alg: 'ES384',
    })
    expect(bodyOf(wrongAlg.res).code).toBe(40128)
    expect(bodyOf(wrongAlg.res).meta?.reason).toBe('alg_unsupported')

    // 过期 challenge：把 challenge 记录的 expiresAt 改成过去 → 40128 challenge_expired
    const expiring = await issueChallenge('register')
    const cache = app.get(AppTechCacheService)
    const challengeKey = `${WalnutAdminConstAppCacheKeys.SECURITY_SESSION_KEY_CHALLENGE}:${expiring.challengeId}`
    const stored = await cache.get<Record<string, unknown>>(challengeKey)
    expect(stored).not.toBeNull()
    await cache.set(
      challengeKey,
      { ...stored, expiresAt: Date.now() - 1_000 },
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: 120 },
    )
    const expired = await registerKey(keyA, expiring)
    expect(bodyOf(expired.res).code).toBe(40128)
    expect(bodyOf(expired.res).meta?.reason).toBe('challenge_expired')

    // 未登记时 v3 请求 → 40125 no_session_key（升级登记路径）
    const noKey = await v3Fetch({ method: 'GET', path: '/auth/permissions', key: keyA })
    expect(bodyOf(noKey.res).code).toBe(40125)
    expect(bodyOf(noKey.res).meta?.reason).toBe('no_session_key')
  })

  it('register 成功：active + status；同 challenge 不可复用；缺 DEVICE_ID cookie 被拒', async () => {
    const challenge = await issueChallenge('register')
    const { res } = await registerKey(keyA, challenge)
    expectOk(res, 'register keyA')
    const data = bodyOf<{
      sid: string
      kid: string
      alg: string
      state: string
      registeredAt: number
    }>(res).data
    expect(data).toMatchObject({
      sid,
      kid: keyA.kid,
      alg: 'ES256',
      state: 'active',
    })
    expect(typeof data.registeredAt).toBe('number')

    const statusRes = await api.root('GET', api.apiPath('/auth/session-key/status'))
    expectOk(statusRes, 'status active')
    const status = bodyOf<{
      key: {
        state: string
        activeKid: string
        alg: string
        registeredAt: number
        previousKid: string | null
        previousRetireAt: number | null
      }
      registration: { allowed: boolean; reason: string }
      signVersions: { mode: string; accepted: number[]; recommended: number; required: boolean }
    }>(statusRes).data
    expect(status.key).toMatchObject({
      state: 'active',
      activeKid: keyA.kid,
      alg: 'ES256',
      previousKid: null,
      previousRetireAt: null,
    })
    expect(status.registration).toEqual({ allowed: false, reason: 'already_registered' })
    expect(status.signVersions).toEqual({
      mode: 'observe',
      accepted: [2, 3],
      recommended: 2,
      required: false,
    })

    // 同一 challenge 再注册 → 已消费 40128（不因已有 active key 变成幂等）
    const reuse = await registerKey(keyA, challenge)
    expect(bodyOf(reuse.res).code).toBe(40128)
    expect(bodyOf(reuse.res).meta?.reason).toBe('challenge_invalid')

    // 缺 DEVICE_ID cookie：设备绑定失败（非 20000；不写入 key）
    const savedDeviceCookie = api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    expect(savedDeviceCookie).toBeDefined()
    api.dropCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    let rejectedCode = 0
    try {
      const missingDevice = await api.root('POST', api.apiPath('/auth/session-key/challenge'), {
        purpose: 'register',
      })
      rejectedCode = bodyOf(missingDevice).code
    } finally {
      if (savedDeviceCookie !== undefined) {
        api.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, savedDeviceCookie)
      }
    }
    expect(rejectedCode).not.toBe(20000)
    expect(rejectedCode).toBeGreaterThan(0)
  })

  it('v3 签名请求成功；响应签仍 HMAC v2 且响应 kid = e<epoch>（不是 sk1-…）', async () => {
    // 白名单端点 GET /auth/sessions → 成功响应带 v2 信封响应签
    const sessions = await v3Fetch({ method: 'GET', path: '/auth/sessions', key: keyA })
    expectOk(sessions.res, 'v3 GET /auth/sessions')

    const header = sessions.res.headers[RESPONSE_SIGN_HEADER]
    expect(header).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
    expect(header).not.toContain(keyA.kid)
    expect(sessions.res.headers['cache-control']).toBe('no-store')

    const auth = api.getAuth()
    expect(auth).not.toBeNull()
    expect(
      verifyResponseSign({
        header,
        rawBody: sessions.res.text,
        nonce: sessions.nonce,
        status: sessions.res.status,
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }),
    ).toBe(true)

    // 非白名单端点：v3 仍通过，但不签响应
    const permissions = await v3Fetch({ method: 'GET', path: '/auth/permissions', key: keyA })
    expectOk(permissions.res, 'v3 GET /auth/permissions')
    expect(permissions.res.headers[RESPONSE_SIGN_HEADER]).toBeUndefined()

    // v2 回归：observe 下已认证 v2 仍通过
    expectOk(await api.root('GET', api.apiPath('/auth/permissions')), 'v2 under observe')
  })

  it('v3 负向：错 sid / 未知 kid / 重放 / 越窗 / 缺设备 → 40126 / 40113，且失败不写 nonce', async () => {
    // 错 sid：用另一个 sid 签 canonical → 服务端用 AT 的 sid 重建 → 40126 signature_invalid
    const wrongSid = await v3Fetch({
      method: 'GET',
      path: '/auth/permissions',
      key: keyA,
      sid: '0'.repeat(32),
    })
    expect(bodyOf(wrongSid.res).code).toBe(40126)
    expect(bodyOf(wrongSid.res).meta?.reason).toBe('signature_invalid')
    const cache = app.get(AppTechCacheService)
    // 失败签名不写 nonce（错 sid / 未知 kid / 越窗都不消费 nonce 命名空间）
    expect(
      await cache.get(
        `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V3:${keyA.kid}:${wrongSid.nonce}`,
      ),
    ).toBeNull()

    // 未知 kid：格式合法但本会话未登记 → 40126 unknown_kid（绝不自动登记）
    const unknownKid = await v3Fetch({
      method: 'GET',
      path: '/auth/permissions',
      key: keyA,
      kid: 'sk1-AAAAAAAAAAAAAAAA',
    })
    expect(bodyOf(unknownKid.res).code).toBe(40126)
    expect(bodyOf(unknownKid.res).meta?.reason).toBe('unknown_kid')
    expect(
      await cache.get(
        `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V3:sk1-AAAAAAAAAAAAAAAA:${unknownKid.nonce}`,
      ),
    ).toBeNull()

    // 越窗：过去 121s（>120s）→ 40113（与 v2 同窗口语义；只重签）
    const stale = await v3Fetch({
      method: 'GET',
      path: '/auth/permissions',
      key: keyA,
      timestamp: Date.now() - 121_000,
    })
    expect(bodyOf(stale.res).code).toBe(40113)

    // 有效请求 → 重放同一签名头 → 40126 nonce_replay
    const valid = await v3Fetch({ method: 'GET', path: '/auth/permissions', key: keyA })
    expectOk(valid.res, 'valid v3 request')
    const replay = await api.unsigned(
      'GET',
      api.apiPath('/auth/permissions'),
      undefined,
      valid.headers,
    )
    expect(bodyOf(replay).code).toBe(40126)
    expect(bodyOf(replay).meta?.reason).toBe('nonce_replay')

    // 有效请求验签通过后才写 nonce（V3 独立命名空间）
    expect(
      await cache.get(
        `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V3:${keyA.kid}:${valid.nonce}`,
      ),
    ).not.toBeNull()

    // 缺 DEVICE_ID cookie：v3 请求在 JWT / 设备绑定层被拒（非 20000）
    const savedDeviceCookie = api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    api.dropCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    let missingDeviceCode = 0
    try {
      const missing = await v3Fetch({ method: 'GET', path: '/auth/permissions', key: keyA })
      missingDeviceCode = bodyOf(missing.res).code
    } finally {
      if (savedDeviceCookie !== undefined) {
        api.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, savedDeviceCookie)
      }
    }
    expect(missingDeviceCode).not.toBe(20000)
    expect([40101, 40121, 40126, 40605]).toContain(missingDeviceCode)
  })

  it('rotate：错旧 proof 40128 → 篡改 body 40126（不消耗 nonce）→ 原签名成功；旧 key 宽限内仍可验；再 rotate 40127', async () => {
    // 1) 错旧 proof：新钥 PoP 正确、previousSignature 是错的 → 40128 previous_proof_invalid
    const badProofChallenge = await issueChallenge('rotate')
    const badProofRaw = popRawFor('rotate', keyB, badProofChallenge, {
      previousKid: keyA.kid,
    })
    const badProof = await api.root('POST', api.apiPath('/auth/session-key/rotate'), {
      challengeId: badProofChallenge.challengeId,
      kid: keyB.kid,
      alg: 'ES256',
      publicKey: keyB.spki,
      signature: es256Sign(keyB, badProofRaw),
      previousKid: keyA.kid,
      previousSignature: es256Sign(keyC, badProofRaw),
    })
    expect(bodyOf(badProof).code).toBe(40128)
    expect(bodyOf(badProof).meta?.reason).toBe('previous_proof_invalid')

    // 2) 正确 rotate 请求：用旧 keyA 签 v3 请求；先发篡改 body → 40126 signature_invalid（nonce 不写）
    //    再用原 body + 原签名头重发 → 20000（证明失败请求没有消耗 nonce / challenge）
    const rotateChallenge = await issueChallenge('rotate')
    const rotateRaw = popRawFor('rotate', keyB, rotateChallenge, { previousKid: keyA.kid })
    const rotateBody = {
      challengeId: rotateChallenge.challengeId,
      kid: keyB.kid,
      alg: 'ES256',
      publicKey: keyB.spki,
      signature: es256Sign(keyB, rotateRaw),
      previousKid: keyA.kid,
      previousSignature: es256Sign(keyA, rotateRaw),
    }
    const prepared = prepareSignV3Request(
      {
        method: 'POST',
        path: '/auth/session-key/rotate',
        wireBody: JSON.stringify(rotateBody),
      },
      { timestamp: Date.now(), nonce: generateNonce(), kid: keyA.kid, sid },
      WALNUT_TEST_USER_AGENT,
    )
    const rotateHeaders: Record<string, string> = {
      ...buildSignV3RequestHeaders(prepared, es256Sign(keyA, prepared.raw)),
      ...authHeader(),
    }

    // 篡改 body（改 previousSignature 一个字符）→ 40126 signature_invalid
    const tamperedBody = {
      ...rotateBody,
      previousSignature:
        rotateBody.previousSignature.slice(0, -1) +
        (rotateBody.previousSignature.endsWith('A') ? 'B' : 'A'),
    }
    const tampered = await api.unsigned(
      'POST',
      api.apiPath('/auth/session-key/rotate'),
      tamperedBody,
      rotateHeaders,
    )
    expect(bodyOf(tampered).code).toBe(40126)
    expect(bodyOf(tampered).meta?.reason).toBe('signature_invalid')

    // 原 body + 原签名头 → rotate 成功（旧 key 宽限 120s）
    const rotated = await api.unsigned(
      'POST',
      api.apiPath('/auth/session-key/rotate'),
      rotateBody,
      rotateHeaders,
    )
    expectOk(rotated, 'v3 rotate')
    const rotateData = bodyOf<{
      activeKid: string
      previousKid: string
      previousRetireAt: number
    }>(rotated).data
    expect(rotateData.activeKid).toBe(keyB.kid)
    expect(rotateData.previousKid).toBe(keyA.kid)
    expect(rotateData.previousRetireAt).toBeGreaterThan(Date.now())
    expect(rotateData.previousRetireAt).toBeLessThanOrEqual(Date.now() + 120_000 + 5_000)

    // 3) 旧 keyA 在 120s 宽限内仍可验；新 keyB 生效
    expectOk(
      (await v3Fetch({ method: 'GET', path: '/auth/permissions', key: keyA })).res,
      'retiring old key within grace',
    )
    expectOk(
      (await v3Fetch({ method: 'GET', path: '/auth/permissions', key: keyB })).res,
      'new active key',
    )

    // status：activeKid = keyB，previousKid = keyA + retireAt
    const statusRes = await api.root('GET', api.apiPath('/auth/session-key/status'))
    expectOk(statusRes, 'status after rotate')
    const statusKey = bodyOf<{
      key: { activeKid: string; previousKid: string | null; previousRetireAt: number | null }
    }>(statusRes).data.key
    expect(statusKey.activeKid).toBe(keyB.kid)
    expect(statusKey.previousKid).toBe(keyA.kid)
    expect(statusKey.previousRetireAt).toBe(rotateData.previousRetireAt)

    // 4) 已有未过期 retiring key → 新 rotate challenge 40127 rotation_in_progress
    const inProgress = await api.root('POST', api.apiPath('/auth/session-key/challenge'), {
      purpose: 'rotate',
    })
    expect(bodyOf(inProgress).code).toBe(40127)
    expect(bodyOf(inProgress).meta?.reason).toBe('rotation_in_progress')

    // 5) 把 retiring 记录的 retireAt 改到过去 → 旧 key → 40126 kid_expired（宽限到期）
    const cache = app.get(AppTechCacheService)
    const sessionKey = `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${actor.userId}:${actor.deviceId}:${sid}`
    const record = await cache.get<{
      sessionKeys: { state: string; activeKid: string; keys: Array<Record<string, unknown>> }
    }>(sessionKey)
    expect(record).not.toBeNull()
    const expiredRecord = {
      ...record!,
      sessionKeys: {
        ...record!.sessionKeys,
        keys: record!.sessionKeys.keys.map((key) =>
          key.kid === keyA.kid ? Object.assign({}, key, { retireAt: Date.now() - 1_000 }) : key,
        ),
      },
    }
    await cache.set(sessionKey, expiredRecord, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: 3600,
    })
    const expired = await v3Fetch({ method: 'GET', path: '/auth/permissions', key: keyA })
    expect(bodyOf(expired.res).code).toBe(40126)
    expect(bodyOf(expired.res).meta?.reason).toBe('kid_expired')
  })

  it('prefer / required：prefer recommended=3；required 下已认证 v2 → 40125（防降级），v3 通过，匿名 v2 → 40125 preauth_key_required', async () => {
    setMode('prefer')
    const preferStatus = await api.root('GET', api.apiPath('/auth/session-key/status'))
    expectOk(preferStatus, 'status prefer')
    expect(
      bodyOf<{ signVersions: { mode: string; recommended: number; accepted: number[] } }>(
        preferStatus,
      ).data.signVersions,
    ).toEqual({ mode: 'prefer', accepted: [2, 3], recommended: 3, required: false })

    setMode('required')
    const requiredStatus = await api.root('GET', api.apiPath('/auth/session-key/status'))
    expectOk(requiredStatus, 'status required')
    expect(
      bodyOf<{ signVersions: { mode: string; recommended: number; accepted: number[] } }>(
        requiredStatus,
      ).data.signVersions,
    ).toEqual({ mode: 'required', accepted: [3], recommended: 3, required: true })

    // V3R-01（服务端状态口径）：主会话 state=active（已登记 sk1）+ verified cache 命中，
    // 即使 AT `mfaVerified=false`（设备不信任）也不再享受宽限 → 40125 v3_required。
    const activeV2 = await api.root('GET', api.apiPath('/auth/mfa/status'))
    expect(bodyOf(activeV2).code).toBe(40125)
    expect(bodyOf(activeV2).meta?.reason).toBe('v3_required')

    // 真正的 fresh pending 会话（pendingClient：同一账号另一设备，未 seed verified cache、
    // state=none、createdAt 在 5min 内）→ 唯一宽限：v2 调 MFAFree `/auth/mfa/status` → 20000。
    // status 为 MFAFree：MFA-pending 可安全读取（required 下 v2 fresh pending 宽限），不触发 40115。
    const pendingStatusRes = await pendingClient.root(
      'GET',
      pendingClient.apiPath('/auth/session-key/status'),
    )
    expectOk(pendingStatusRes, 'MFA-pending status under required (MFAFree)')
    const pendingStatus = bodyOf<{
      key: { state: string }
      registration: { allowed: boolean; reason: string }
      signVersions: { mode: string; accepted: number[]; required: boolean }
    }>(pendingStatusRes).data
    expect(pendingStatus.key.state).toBe('none')
    expect(pendingStatus.registration).toEqual({
      allowed: false,
      reason: 'register_not_fresh',
    })
    expect(pendingStatus.signVersions).toEqual({
      mode: 'required',
      accepted: [3],
      recommended: 3,
      required: true,
    })
    // MFA-pending 仍不能登记：challenge / register 仍受 MFA guard 保护（status MFAFree 不放行登记）。
    const pendingChallenge = await pendingClient.root(
      'POST',
      pendingClient.apiPath('/auth/session-key/challenge'),
      { purpose: 'register' },
    )
    expect([40114, 40115]).toContain(bodyOf(pendingChallenge).code)

    expectOk(
      await pendingClient.root('GET', pendingClient.apiPath('/auth/mfa/status')),
      'fresh MFA-pending session may use v2 on /auth/mfa/status under required',
    )
    // 该会话完成 MFA（verified cache 命中）后：AT 仍 mfaVerified=false（设备不信任）也必须拒 → 40125
    await pendingClient.seedMfaVerifiedCache(pendingFixture.userId)
    // MFA 完成后（verified cache 命中）：status 预检 registration.allowed=true（fresh 窗口内可登记）。
    const postMfaStatusRes = await pendingClient.root(
      'GET',
      pendingClient.apiPath('/auth/session-key/status'),
    )
    expectOk(postMfaStatusRes, 'post-MFA untrusted status allowed')
    expect(
      bodyOf<{ registration: { allowed: boolean } }>(postMfaStatusRes).data.registration.allowed,
    ).toBe(true)
    const postMfaV2 = await pendingClient.root('GET', pendingClient.apiPath('/auth/mfa/status'))
    expect(bodyOf(postMfaV2).code).toBe(40125)
    expect(bodyOf(postMfaV2).meta?.reason).toBe('v3_required')

    // v1 仍 40112
    expect(bodyOf(await api.rootV1('GET', api.apiPath('/auth/mfa/status'))).code).toBe(40112)

    // 已满足 MFA 的会话（重签一枚 mfaVerified=true 的 AT；同一 sid / 会话）：v2 → 40125 v3_required
    // （不验 v2、不回落）。不能拿 MFA-pending AT 做此断言 —— 那正是上面宽限覆盖的会话。
    const verifiedToken = await resignAccessToken(app, token, { mfaVerified: true })
    const savedAuth = api.getAuth()
    api.setAuth({ ...authTokens, accessToken: verifiedToken })
    let downgradeCode = 0
    let downgradeReason: unknown
    try {
      const downgrade = await api.root('GET', api.apiPath('/auth/permissions'))
      downgradeCode = bodyOf(downgrade).code
      downgradeReason = bodyOf(downgrade).meta?.reason
    } finally {
      api.setAuth(savedAuth)
    }
    expect(downgradeCode).toBe(40125)
    expect(downgradeReason).toBe('v3_required')

    // V3R-05：required + SIGN_V2_MODE=dual 下，v1 仍被 required 封堵（不再依赖 v2 高敏清单）
    const signV2Raw = app.get(ConfigService).get<{ mode?: string }>('app.signV2')
    const previousSignV2Mode = signV2Raw?.mode
    if (signV2Raw !== undefined) signV2Raw.mode = 'dual'
    try {
      const v1ByDual = await api.rootV1('GET', api.apiPath('/auth/permissions'))
      expect(bodyOf(v1ByDual).code).toBe(40112)
    } finally {
      if (signV2Raw !== undefined) signV2Raw.mode = previousSignV2Mode
    }

    // v3 通过
    expectOk(
      (await v3Fetch({ method: 'GET', path: '/auth/permissions', key: keyB })).res,
      'v3 under required',
    )

    // pre-auth B2 修订：required 下**匿名 v2** 也拒 → 40125 `preauth_key_required`（新客户端走 v3-pre）。
    const savedAuth2 = api.getAuth()
    api.setAuth(null)
    let anonCode = 0
    let anonReason: unknown
    try {
      const anon = await api.anon('GET', api.apiPath('/'))
      anonCode = bodyOf(anon).code
      anonReason = bodyOf(anon).meta?.reason
    } finally {
      api.setAuth(savedAuth2)
    }
    expect(anonCode).toBe(40125)
    expect(anonReason).toBe('preauth_key_required')

    // 回滚到 off：v3 → 40129；已认证 v2 恢复可用
    setMode('off')
    const v3Off = await v3Fetch({ method: 'GET', path: '/auth/permissions', key: keyB })
    expect(bodyOf(v3Off.res).code).toBe(40129)
    expectOk(await api.root('GET', api.apiPath('/auth/permissions')), 'v2 after v3 off rollback')
    setMode('observe')
  })

  it('revoke：DELETE（v3 签名）→ 后续 v3 40127；status revoked；同 sid 不可再 register；v2 仍可用', async () => {
    // 先用有效 keyB 签 DELETE → true
    const revoked = await v3Fetch({ method: 'DELETE', path: '/auth/session-key', key: keyB })
    expectOk(revoked.res, 'v3 DELETE /auth/session-key')
    expect(bodyOf<boolean>(revoked.res).data).toBe(true)

    // 后续 v3 → 40127 key_state_revoked（即使 keyB 本可验）
    const afterRevoke = await v3Fetch({ method: 'GET', path: '/auth/permissions', key: keyB })
    expect(bodyOf(afterRevoke.res).code).toBe(40127)
    expect(bodyOf(afterRevoke.res).meta?.reason).toBe('key_state_revoked')

    // status：state=revoked，activeKid=null，不可登记
    const statusRes = await api.root('GET', api.apiPath('/auth/session-key/status'))
    expectOk(statusRes, 'status revoked')
    const status = bodyOf<{
      key: { state: string; activeKid: string | null; alg: string | null }
      registration: { allowed: boolean; reason: string }
    }>(statusRes).data
    expect(status.key).toMatchObject({ state: 'revoked', activeKid: null, alg: null })
    expect(status.registration).toEqual({ allowed: false, reason: 'key_state_revoked' })

    // 同 sid 不可再 register → 40127 key_state_revoked
    const challengeRes = await api.root('POST', api.apiPath('/auth/session-key/challenge'), {
      purpose: 'register',
    })
    expect(bodyOf(challengeRes).code).toBe(40127)
    expect(bodyOf(challengeRes).meta?.reason).toBe('key_state_revoked')

    // DELETE 幂等：再次 DELETE（v3 已不可验，但用 v2 签名的 DELETE 仍可调用）→ true
    const secondRevoke = await api.root('DELETE', api.apiPath('/auth/session-key'))
    expectOk(secondRevoke, 'idempotent DELETE revoke')
    expect(bodyOf<boolean>(secondRevoke).data).toBe(true)

    // 会话仍在：v2 已认证请求照常通过（revoke 只撤 key，不删会话）
    expectOk(await api.root('GET', api.apiPath('/auth/permissions')), 'v2 after key revoke')
  })
})
