import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { resolveSignV2Config } from '@walnut-server/security'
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
  buildSignRaw,
  buildSignV2TestHeaders,
  computeSingleFactorSign,
  generateNonce,
  WALNUT_TEST_USER_AGENT,
} from '../helpers/sign-handshake'

/**
 * Round8 · Sign v2 默认 `required`（v1 sunset）真实 HTTP（隔离 PG / Redis），**不装 spy / 不改 env**：
 * `app.signV2` 未配置 → guard 默认 required；普通端点（`GET /`、`GET /auth/permissions`）与高敏端点
 * （`GET /auth/keys`）都是 v1 → 40112、v2 → 20000；`DEFAULT_SIGN_V2_REQUIRED_PATHS` 仅显式 dual 用。
 * SEC-5 真实 Redis 副作用：v2 无效签名不写 nonce；同 nonce 随后有效签名能过；重放仍 40112。
 * 与 `sign-guard.api-spec.ts` 分工：那边 beforeEach 覆写 dual 保留 v1 历史语义；本文件不覆写，证明默认。
 */
describe('Round8 · Sign v2 默认 required（v1 sunset）真实 HTTP + SEC-5', () => {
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

  it('默认配置真源：app.signV2 未设置（无 SIGN_V2_MODE）→ resolveSignV2Config = required', () => {
    const configService = app.get(ConfigService)
    const raw = configService.get<{ mode?: string }>('app.signV2')
    expect(raw?.mode).toBeUndefined()
    const resolved = resolveSignV2Config(raw)
    expect(resolved.mode).toBe('required')
    // required 下清单不再影响判定（任何业务路径都要求 v2）
    expect(resolved.requiredPaths.length).toBeGreaterThan(0)
  })

  it('普通签名端点 GET /：v1 → 40112（且不写 nonce）；v2 → 20000', async () => {
    const url = anonClient.apiPath('/')

    // 手工 v1 有效签名（v1 校验被 required 闸在验签前拒绝），用于断言 nonce 未被写入。
    const v1Nonce = generateNonce()
    const v1Timestamp = Date.now()
    const v1Raw = buildSignRaw({
      method: 'GET',
      routePath: '/',
      body: undefined,
      timestamp: v1Timestamp,
      nonce: v1Nonce,
      ua: WALNUT_TEST_USER_AGENT,
    })
    const v1Manual = await anonClient.unsigned('GET', url, undefined, {
      'X-Sign': computeSingleFactorSign(v1Raw, anonClient.handshakeAesKey),
      'X-Timestamp': String(v1Timestamp),
      'X-Nonce': v1Nonce,
    })
    expect(bodyOf(v1Manual).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )
    expect(
      await anonClient.hasWalnutCacheKey(
        `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:${v1Nonce}`,
      ),
    ).toBe(false)

    // 标准 helper 的 v1 同样被拒；v2（helper 默认）通过。
    const v1Helper = await anonClient.anonV1('GET', url)
    expect(bodyOf(v1Helper).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )
    expectOk(await anonClient.anon('GET', url), 'default required accepts v2 on ordinary endpoint')
  })

  it('required 下高敏 / 普通已登录端点一致：GET /auth/keys 与 GET /auth/permissions 都是 v1→40112、v2→20000', async () => {
    // 高敏（dual 默认清单内）：/auth/keys
    const keysV1 = await api.rootV1('GET', api.apiPath('/auth/keys'))
    expect(bodyOf(keysV1).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
    expectOk(await api.root('GET', api.apiPath('/auth/keys')), 'v2 /auth/keys under required')

    // 普通已登录端点（dual 默认清单外）：/auth/permissions —— required 下同样只收 v2
    const permsV1 = await api.rootV1('GET', api.apiPath('/auth/permissions'))
    expect(bodyOf(permsV1).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )
    expectOk(
      await api.root('GET', api.apiPath('/auth/permissions')),
      'v2 /auth/permissions under required',
    )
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
