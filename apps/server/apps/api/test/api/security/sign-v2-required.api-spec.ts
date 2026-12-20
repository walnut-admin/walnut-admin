import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import {
  buildSignV2TestHeaders,
  generateNonce,
  WALNUT_TEST_USER_AGENT,
} from '../helpers/sign-handshake'

/**
 * Round12 C3 · 版本分派（v1 已删除）：真实 HTTP（隔离 PG / Redis），**不装 spy / 不改 env**。
 * - `X-Sign-Version` 缺失 / 未知（1、4、2.0 …）→ 40112，即使 `X-Sign` 是合法 v2 签名也不放行、
 *   不消费 nonce；v1 裸 hex 不再有缺省回退。
 * - `X-Sign-Version: 2` 是唯一回退版本：普通端点（`GET /`、`GET /auth/permissions`）与高敏端点
 *   （`GET /auth/keys`）都 20000。
 * - `app.signV2`（`SIGN_V2_MODE` 双读档位）已删除，config 不再暴露该键；`app.signV3` 仍在（默认 off
 *   → 显式 v3 请求 40129）。
 * - SEC-5 真实 Redis 副作用：v2 无效签名不写 nonce；同 nonce 随后有效签名能过；重放仍 40112。
 */
describe('Round12 C3 · 版本分派（缺版本 / 未知版本拒 + v2 唯一回退）真实 HTTP + SEC-5', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  /** 未登录（无 sessionKey）客户端：`api.setAuth()` 之后 `api.anon` 也会按双因子签名，
   *  匿名单因子端点（GET /）必须用独立无 auth 的客户端，否则会话绑定签名与 req.user=null 不符。 */
  let anonClient: WalnutApiClient
  let fixture: WalnutRootUserFixture
  const seed8 = randomUUID().slice(0, 8)

  const nonceKey = (kid: string, nonce: string) =>
    `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V2:${kid}:${nonce}`

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    anonClient = await WalnutApiClient.create(app)
    fixture = await registerRootUserFixture(app, api.pgDataSource, `sign-required-${seed8}`)
    api.setAuth(await performHttpOpaqueLogin(api, app, fixture))
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (api !== undefined) {
      const pg = api.pgDataSource
      if (fixture !== undefined) {
        await pg.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      }
      const deviceIds = [api.deviceId, anonClient?.deviceId].filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      )
      for (const deviceId of deviceIds) {
        await pg.query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
      }
      if (fixture !== undefined) {
        await cleanupRootUserFixture(pg, fixture)
      }
      const fragments = [seed8, ...deviceIds, fixture?.userId].filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      )
      await api.cleanupWalnutCacheKeys(...fragments)
    }
    await app?.close()
  })

  it('config 真源：app.signV2 已删除；app.signV3 存在且默认未配置（→ off）', () => {
    const configService = app.get(ConfigService)
    expect(configService.get('app.signV2')).toBeUndefined()
    const signV3 = configService.get<{ mode?: string }>('app.signV3')
    expect(signV3?.mode).toBeUndefined()
  })

  it('缺 X-Sign-Version → 40112，且不消费 v2 nonce；合法 v2 带版本头 → 20000', async () => {
    const configService = app.get(ConfigService)
    const apiPrefix = configService.get<string>('app.api.prefix')!
    const apiVersion = configService.get<string>('app.api.version')!
    const url = anonClient.apiPath('/')
    const nonce = generateNonce()
    const timestamp = Date.now()
    const signed = buildSignV2TestHeaders({
      method: 'GET',
      url,
      aesKey: anonClient.handshakeAesKey,
      timestamp,
      nonce,
      ua: WALNUT_TEST_USER_AGENT,
      apiPrefix,
      apiVersion,
    })
    const { kid } = signed
    const withoutVersion: Record<string, string> = { ...signed.headers }
    delete withoutVersion['X-Sign-Version']

    // 缺版本头（签名本身对 v2 合法）→ 40112：不再有「缺省 = v1」缺失回退。
    const missing = await anonClient.unsigned('GET', url, undefined, withoutVersion)
    expect(bodyOf(missing).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )
    expect(await anonClient.hasWalnutCacheKey(nonceKey(kid, nonce))).toBe(false)

    // 同 nonce / 同签名、补回 X-Sign-Version: 2 → 20000（上面缺版本失败没有烧掉 nonce）。
    expectOk(
      await anonClient.unsigned('GET', url, undefined, signed.headers),
      'v2 signed request with explicit version',
    )
    expect(await anonClient.hasWalnutCacheKey(nonceKey(kid, nonce))).toBe(true)
  })

  it('未知 / 已退役版本（1 / 4 / 2.0 / 02）→ 40112，不消费 nonce（即使 X-Sign 是合法 v2 签名）', async () => {
    const configService = app.get(ConfigService)
    const apiPrefix = configService.get<string>('app.api.prefix')!
    const apiVersion = configService.get<string>('app.api.version')!
    const url = anonClient.apiPath('/')

    for (const version of ['1', '4', '2.0', '02']) {
      const nonce = generateNonce()
      const timestamp = Date.now()
      const signed = buildSignV2TestHeaders({
        method: 'GET',
        url,
        aesKey: anonClient.handshakeAesKey,
        timestamp,
        nonce,
        ua: WALNUT_TEST_USER_AGENT,
        apiPrefix,
        apiVersion,
      })
      const res = await anonClient.unsigned('GET', url, undefined, {
        ...signed.headers,
        'X-Sign-Version': version,
      })
      expect(bodyOf(res).code, `version=${version}`).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
      )
      expect(
        await anonClient.hasWalnutCacheKey(nonceKey(signed.kid, nonce)),
        `version=${version} must not consume nonce`,
      ).toBe(false)
    }

    // 旧 v1 裸 64hex（无版本头）同样 40112：v1 验签路径已删除。
    const v1Shaped = await anonClient.unsigned('GET', url, undefined, {
      'X-Sign': 'a'.repeat(64),
      'X-Timestamp': String(Date.now()),
      'X-Nonce': generateNonce(),
    })
    expect(bodyOf(v1Shaped).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )
  })

  it('v3 请求在默认 SIGN_V3_MODE=off 下 → 40129（v3_disabled），不是 40112', async () => {
    const res = await anonClient.unsigned('GET', anonClient.apiPath('/'), undefined, {
      'X-Sign-Version': '3',
      'X-Sign': `v3.sk1-AAAAAAAAAAAAAAAA.${'A'.repeat(86)}`,
      'X-Timestamp': String(Date.now()),
      'X-Nonce': generateNonce(),
    })
    expect(bodyOf(res).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED,
    )
  })

  it('v2 唯一回退版：普通与已登录端点（GET /、/auth/keys、/auth/permissions）均 20000', async () => {
    expectOk(await anonClient.anon('GET', anonClient.apiPath('/')), 'anon v2 on GET /')
    expectOk(await api.root('GET', api.apiPath('/auth/keys')), 'v2 /auth/keys')
    expectOk(await api.root('GET', api.apiPath('/auth/permissions')), 'v2 /auth/permissions')
  })

  it('sec-5 真实 HTTP：v2 无效签名不写 nonce；同 nonce 有效签名通过；重放仍 40112', async () => {
    const configService = app.get(ConfigService)
    const apiPrefix = configService.get<string>('app.api.prefix')!
    const apiVersion = configService.get<string>('app.api.version')!
    const url = api.apiPath('/')
    const nonce = generateNonce()
    const timestamp = Date.now()
    const signed = buildSignV2TestHeaders({
      method: 'GET',
      url,
      aesKey: api.handshakeAesKey,
      timestamp,
      nonce,
      ua: WALNUT_TEST_USER_AGENT,
      apiPrefix,
      apiVersion,
    })
    const [envelope, kid, hmac] = signed.headers['X-Sign']!.split('.')
    const tamperedHmac = `${hmac!.startsWith('0') ? '1' : '0'}${hmac!.slice(1)}`
    const nonceRedisKey = nonceKey(kid!, nonce)

    // 1) 篡改 HMAC（其余头/canonical 完全合法）→ 40112，nonce 键不落（旧实现先记后验会烧掉）。
    const rejected = await api.unsigned('GET', url, undefined, {
      ...signed.headers,
      'X-Sign': `${envelope}.${kid}.${tamperedHmac}`,
    })
    expect(bodyOf(rejected).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )
    expect(
      await api.hasWalnutCacheKey(nonceRedisKey),
      'SEC-5: invalid v2 signature must not consume the nonce',
    ).toBe(false)

    // 2) 同一 nonce + 原有效签名 → 20000（未被坏签名烧掉），SET NX 后键存在（TTL ≤ 240s）。
    expectOk(
      await api.unsigned('GET', url, undefined, signed.headers),
      'same nonce + valid signature after failed attempt',
    )
    expect(await api.hasWalnutCacheKey(nonceRedisKey)).toBe(true)
    const ttl = await api.getWalnutCacheTtl(nonceRedisKey)
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(240)

    // 3) 重放同一有效请求 → SET NX 失败 → 40112（重放防护不依赖「先记后验」）。
    const replay = await api.unsigned('GET', url, undefined, signed.headers)
    expect(bodyOf(replay).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
  })
})
