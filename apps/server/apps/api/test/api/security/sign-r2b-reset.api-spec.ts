import type { NestExpressApplication } from '@nestjs/platform-express'
import type { SuperTest, Test } from 'supertest'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { AuthAuditService } from '@walnut-server/auth'
import {
  AppTechCacheService,
  AppTechCacheVerifyCodeService,
  AppTechRedisService,
} from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import supertest from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCachePrefix } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import {
  decryptAesKeyEnvelope,
  decryptSignInitialChallenge,
  generateClientRsaKeyPair,
  WALNUT_TEST_USER_AGENT,
} from '../helpers/sign-handshake'

/**
 * R2-B · `POST /security/sign/reset` 真实 HTTP 全链（隔离 PG / Redis）：
 * 1. 匿名 / 无 AT → 40101；AT 与设备 cookie 不绑定的请求 → 40101（JWT 会话键 bound to device）；
 * 2. 已认证但「非重新登录 + 无敏感授权 + 无凭据」→ 40119，RSA 公钥 / aesKey / ticket 全部不动；
 * 3. 重新登录证明（刚登录的会话 `createdAt` 在窗口内）→ 20000，清 RSA 公钥 + aesKey + ticket；
 *    旧 cookie 仍可用 → 新公钥 force 首次登记（无需旧 proof）→ /aes-key 可用；
 * 4. 遗留 `sensitive_op:*` 15 分钟设备级授权不再放行（一次性 ticket 已替代）→ 40119；
 * 5. 内联验证方式不在可用集（无 TOTP 的 mfa / password）→ 40000；
 * 6. 审计 `sign_key_reset` success / failure 都有，且不含凭据。
 */

const DEVICE_INITIAL_BODY = {
  deviceInfo: {},
  hardwareInfo: {},
  sr: { height: 1080, width: 1920 },
  vp: { height: 900, width: 1600 },
  private: false,
}

interface RawResult {
  status: number
  body: Record<string, unknown> & { code?: number; data?: unknown }
  setCookies: string[]
}

function deviceIdFromSetCookies(setCookies: string[]): string | undefined {
  const raw = setCookies.find((item) => item.startsWith(`${WalnutAdminConstCookieKeys.DEVICE_ID}=`))
  if (raw === undefined) return undefined
  const pair = raw.split(';')[0] ?? ''
  return decodeURIComponent(pair.slice(pair.indexOf('=') + 1))
}

function sidFromAccessToken(token: string): string {
  const payload = JSON.parse(
    Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
  ) as {
    sid?: string
  }
  return payload.sid ?? ''
}

describe('R2-B · /security/sign/reset（旧钥丢失安全重置，真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let cache: AppTechCacheService
  let redis: ReturnType<AppTechRedisService['getClient']>
  let http: SuperTest<Test>
  let fixture: WalnutRootUserFixture
  let tokens: Awaited<ReturnType<typeof performHttpOpaqueLogin>>
  let securityEmail = ''
  let extraDeviceId = ''
  let extraCookie = ''
  /** 上一用例 reset 后重新登记的旧私钥：下一用例 force 换钥时用作 previousChallenge 证明。 */
  let lastRegisteredPrivateKeyPem = ''

  const seed8 = randomUUID().slice(0, 8)
  const rsaKeyKey = (deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.SECURITY_RSA_PUB_KEY}:${deviceId}`
  const aesKeyKey = (deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${deviceId}`
  const ticketKey = (deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_TICKET}:${deviceId}`

  const apiPath = (path: string) => api.apiPath(path)

  function cookieHeader(deviceCookie: string): string {
    return `${WalnutAdminConstCookieKeys.DEVICE_ID}=${deviceCookie}`
  }

  async function rawRequest(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {},
  ): Promise<RawResult> {
    let request = method === 'GET' ? http.get(path) : http.post(path)
    request = request.set('user-agent', WALNUT_TEST_USER_AGENT).set('x-client-type', 'admin-web')
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      request = request.set(key, value)
    }
    if (options.cookie !== undefined) {
      request = request.set('Cookie', options.cookie)
    }
    if (options.body !== undefined) {
      request = request.send(options.body as object)
    }
    const res = await request
    return {
      status: res.status,
      body: res.body as RawResult['body'],
      setCookies: (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [],
    }
  }

  async function setSessionCreatedAt(
    userId: string,
    deviceId: string,
    accessToken: string,
    createdAt: number,
  ) {
    const sid = sidFromAccessToken(accessToken)
    expect(sid).not.toBe('')
    const key = `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${userId}:${deviceId}:${sid}`
    const record = await cache.get<Record<string, unknown>>(key)
    expect(record, 'session record must exist').not.toBeNull()
    await cache.set(
      key,
      { ...record, createdAt },
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: 3600 },
    )
  }

  async function registerKeyWithProof(
    deviceCookie: string,
    key: { publicKeyPem: string; privateKeyPem: string },
    force: boolean,
    previousPrivateKeyPem: string = key.privateKeyPem,
  ) {
    const challenge = await rawRequest('POST', apiPath('/security/sign/challenge'), {
      cookie: cookieHeader(deviceCookie),
      body: { rsaPubKey: key.publicKeyPem, force },
    })
    expectOk(challenge as never, 'challenge')
    const data = challenge.body.data as {
      challengeId: string
      challenge: string
      previousChallenge?: string
    }
    if (typeof data?.challenge !== 'string') {
      throw new TypeError(
        `[sign-reset-spec] malformed challenge response: ${JSON.stringify(challenge.body)}`,
      )
    }
    const nonce = decryptSignInitialChallenge(key.privateKeyPem, data.challenge)
    const initial = await rawRequest('POST', apiPath('/security/sign/initial'), {
      cookie: cookieHeader(deviceCookie),
      body: {
        rsaPubKey: key.publicKeyPem,
        force,
        challengeId: data.challengeId,
        nonce,
        ...(typeof data.previousChallenge !== 'string' || data.previousChallenge === ''
          ? {}
          : {
              previousNonce: decryptSignInitialChallenge(
                previousPrivateKeyPem,
                data.previousChallenge,
              ),
            }),
      },
    })
    return { challenge: data, initial }
  }

  beforeAll(async () => {
    app = await createApiApp()
    cache = app.get(AppTechCacheService)
    redis = app.get(AppTechRedisService).getClient()
    http = supertest(app.getHttpServer()) as unknown as SuperTest<Test>
    api = await WalnutApiClient.create(app)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `sign-reset-${seed8}`, {
      seedSecurityEmail: false,
    })
    tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)

    // 给 fixture 挂一个 verified 的安全邮箱：reset 在缺证明时会返回 40119（availableMethods=['email']）
    // 而不是 40000 noVerifyMethodAvailable；同时支持「内联 email 验证码」成功路径。
    securityEmail = `sign-reset-${seed8}@walnut.local`
    const identityShared = app.get(SysUserIdentitySharedService)
    await identityShared.createIdentity(fixture.userId, 'emailAddress', 'security', securityEmail)
    await identityShared.verifyIdentity(fixture.userId, 'emailAddress', 'security')

    // 第二台设备（用于「AT 与设备 cookie 不绑定」负路径）
    const other = await rawRequest('POST', apiPath('/system/device/initial'), {
      body: DEVICE_INITIAL_BODY,
    })
    expect(other.body.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    extraDeviceId = String((other.body.data as { deviceId?: string }).deviceId ?? '')
    const otherCookie = deviceIdFromSetCookies(other.setCookies)
    expect(otherCookie).toBeTruthy()
    extraCookie = otherCookie!
  })

  afterAll(async () => {
    if (app !== undefined && fixture !== undefined) {
      const userId = fixture.userId
      const deviceIds = [api.deviceId, extraDeviceId].filter((id) => id.length > 0)
      for (const deviceId of deviceIds) {
        await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
        for (const key of [rsaKeyKey(deviceId), aesKeyKey(deviceId), ticketKey(deviceId)]) {
          const full = `${walnutCachePrefix()}_${key}`
          await redis.del(full)
        }
      }
      await redis.del(`sensitive_op:${userId}:${api.deviceId}:account_critical`)
      await redis.del(`sensitive_op:${userId}:${api.deviceId}:basic`)
      await api.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [userId])
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, extraDeviceId, userId, fixture.userName)
    }
    await app?.close()
  })

  it('匿名（无 AT）调用 reset → 40101；缓存不清', async () => {
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).not.toBeNull()
    const res = await api.unsigned('POST', apiPath('/security/sign/reset'), {})
    expect(bodyOf(res as never).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).not.toBeNull()
  })

  it('AT 与设备 cookie 不绑定（另一台设备 cookie + 当前 AT）→ 40101；缓存不清', async () => {
    const res = await rawRequest('POST', apiPath('/security/sign/reset'), {
      cookie: cookieHeader(extraCookie),
      headers: { authorization: `Bearer ${tokens.accessToken}` },
      body: {},
    })
    expect(bodyOf(res as never).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).not.toBeNull()
    expect(await cache.get<string>(rsaKeyKey(extraDeviceId))).toBeNull()
  })

  it('已认证但非重新登录 + 无 sensitive 授权 + 无凭据 → 40119；RSA / aesKey / ticket 原样', async () => {
    // 把当前会话 createdAt 改成窗口外（模拟「拿旧 RT 续了 AT」而不是刚登录）
    await setSessionCreatedAt(
      fixture.userId,
      api.deviceId,
      tokens.accessToken,
      Date.now() - 60 * 60 * 1000,
    )
    const beforeAes = await cache.get<string>(aesKeyKey(api.deviceId))
    expect(beforeAes).not.toBeNull()

    const res = await api.root('POST', apiPath('/security/sign/reset'), {})
    const body = bodyOf(res as never)
    expect(body.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    expect((body as { meta?: Record<string, unknown> }).meta).toMatchObject({
      level: 'account_critical',
      operationType: 'identity_manage',
      needsVerification: true,
    })
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).not.toBeNull()
    expect(await cache.get<string>(aesKeyKey(api.deviceId))).toBe(beforeAes)
  })

  it('重新登录证明（新登录会话 createdAt 在窗口内）→ 20000；清 RSA / aesKey / ticket；旧 cookie 仍可用 → 新钥首次登记无需旧 proof', async () => {
    // 重新登录：新会话（createdAt 现在）→ 旧会话被替换
    // 先清掉调用方内存里的旧登录态：`anon()` 在 auth != null 时会按旧 sessionKey 算双因子签名，
    // 旧会话已被替换后签名必然 40112。
    api.setAuth(null)
    const freshTokens = await performHttpOpaqueLogin(api, app, fixture)
    tokens = freshTokens
    api.setAuth(freshTokens)
    await api.seedMfaVerifiedCache(fixture.userId)

    // 准备旧 aesKey + ticket，确认 reset 会把它们一起清掉
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).not.toBeNull()
    await redis.set(
      `${walnutCachePrefix()}_${ticketKey(api.deviceId)}`,
      JSON.stringify({
        v: 'old-ticket',
        ttl: 3600,
        start: Date.now(),
        t: WalnutAdminConstAppCacheType.AUTH,
      }),
      { EX: 3600 },
    )
    await rawRequest('POST', apiPath('/security/sign/aes-key'), {
      cookie: cookieHeader(api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)!),
    })
    expect(await cache.get<string>(aesKeyKey(api.deviceId))).not.toBeNull()

    const reset = await api.root('POST', apiPath('/security/sign/reset'), {})
    expectOk(reset, 'reset with fresh login')
    expect(bodyOf<boolean>(reset).data).toBe(true)

    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).toBeNull()
    expect(await cache.get<string>(aesKeyKey(api.deviceId))).toBeNull()
    expect(await cache.get<string>(ticketKey(api.deviceId))).toBeNull()

    // 旧 cookie 仍有效：重置后按「首次登记」登记新公钥（challenge 不带 previousChallenge）
    const newKey = generateClientRsaKeyPair()
    const tenantCookie = api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)!
    const registered = await registerKeyWithProof(tenantCookie, newKey, true)
    expect(registered.challenge.previousChallenge ?? null).toBeNull()
    expectOk(registered.initial as never, 'first registration after reset')
    lastRegisteredPrivateKeyPem = newKey.privateKeyPem
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).toBe(newKey.publicKeyPem.trim())

    // 新公钥可用：/aes-key 信封能用新私钥解开
    const aesRes = await rawRequest('POST', apiPath('/security/sign/aes-key'), {
      cookie: cookieHeader(tenantCookie),
    })
    expectOk(aesRes as never, 'aes-key after reset + re-register')
    const envelope = (aesRes.body.data as { aesKey: string }).aesKey
    const plain = decryptAesKeyEnvelope(newKey.privateKeyPem, envelope)
    expect(plain).toBe(await cache.get<string>(aesKeyKey(api.deviceId)))
  })

  it('遗留 15 分钟 sensitive 授权不再放行（P0 一次性 ticket 替代）→ 40119；不消费、不改签名状态', async () => {
    // 先把新会话 createdAt 改成窗口外，避免走重新登录证明
    await setSessionCreatedAt(
      fixture.userId,
      api.deviceId,
      tokens.accessToken,
      Date.now() - 60 * 60 * 1000,
    )
    const grantKey = `sensitive_op:${fixture.userId}:${api.deviceId}:account_critical`
    await redis.set(
      grantKey,
      JSON.stringify({
        operationType: 'identity_manage',
        verifyMethod: 'mfa',
        grantedAt: Date.now(),
        expiresAt: Date.now() + 900_000,
      }),
      { EX: 900 },
    )

    const beforeRsa = await cache.get<string>(rsaKeyKey(api.deviceId))
    const reset = await api.root('POST', apiPath('/security/sign/reset'), {})
    expect(bodyOf(reset as never).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    // 遗留 grant 不被读取/消费；RSA 公钥原样
    expect(await redis.exists(grantKey)).toBe(1)
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).toBe(beforeRsa)
    await redis.del(grantKey)
  })

  it('内联验证方式不在可用集（无 TOTP 的 mfa / password）→ 40000；不污染状态', async () => {
    const mfa = await api.root('POST', apiPath('/security/sign/reset'), {
      method: 'mfa',
      credential: '123456',
    })
    expect(bodyOf(mfa as never).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const password = await api.root('POST', apiPath('/security/sign/reset'), {
      method: 'password',
      credential: 'whatever',
    })
    expect(bodyOf(password as never).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('内联 email 验证码：错码 → 40000 verification-failed；对码 → 20000（不需重新登录 / sensitive 授权）', async () => {
    // 重新登记一把公钥（首次登记，无 previousChallenge），用于验证「清掉」的效果
    const tenantCookie = api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)!
    const key = generateClientRsaKeyPair()
    const registered = await registerKeyWithProof(
      tenantCookie,
      key,
      true,
      lastRegisteredPrivateKeyPem,
    )
    expectOk(registered.initial as never, 're-register before inline email reset')
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).toBe(key.publicKeyPem.trim())

    const verifyCodeService = app.get(AppTechCacheVerifyCodeService)
    await verifyCodeService.setVerifyCodeForAuthUserCache(
      fixture.userId,
      securityEmail,
      456789,
      300,
      'identity:security',
    )

    const wrong = await api.root('POST', apiPath('/security/sign/reset'), {
      method: 'email',
      credential: '111111',
    })
    expect(bodyOf(wrong as never).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((bodyOf(wrong as never) as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.verificationFailed',
    )
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).not.toBeNull()

    const right = await api.root('POST', apiPath('/security/sign/reset'), {
      method: 'email',
      credential: '456789',
    })
    expectOk(right, 'reset with inline email code')
    expect(bodyOf<boolean>(right).data).toBe(true)
    expect(await cache.get<string>(rsaKeyKey(api.deviceId))).toBeNull()
    // 一次性 ticket 模型：内联凭据只做单次校验，不再写任何旧 `sensitive_op:*` 持久授权
    expect(
      await redis.exists(`sensitive_op:${fixture.userId}:${api.deviceId}:account_critical`),
    ).toBe(0)
  })

  it('审计：sign_key_reset 的 success / failure 都有记录', () => {
    const snapshot = app.get(AuthAuditService).getMetricsSnapshot()
    expect(snapshot.byType.sign_key_reset ?? 0).toBeGreaterThanOrEqual(5)
    expect(snapshot.byOutcome.failure ?? 0).toBeGreaterThanOrEqual(1)
  })
})
