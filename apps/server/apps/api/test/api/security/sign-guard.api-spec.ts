import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutTestP256Key } from '../helpers/sign-handshake'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract/response-code'
import { buildSignV3PreRequestHeaders, prepareSignV3PreRequest } from '@walnut/sign-sdk/protocol'
import { stripApiPrefix } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { createApiApp } from '../helpers/create-api-app'
import { generateNonce, signTestP256, WALNUT_TEST_USER_AGENT } from '../helpers/sign-handshake'

/**
 * Sign 家族 **v3-only** 真实 HTTP（匿名 v3-pre 为主；已认证 v3 见 session-key-v3.api-spec）：
 * 版本门（缺 / 1 / 2 / 4 / 02 / v2 → 40112）；v3-pre 正反向；时间窗 40113；query / rawBody / ticket
 * 进 canonical；`:V3P:` nonce 重放 / 并发 SET NX / SEC-5；无 v2 请求签、无 40129。
 */
const PREAUTH_NONCE_KEY = (kid: string, nonce: string) =>
  `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V3P:${kid}:${nonce}`

describe('Sign 家族 v3-only 真实 HTTP（版本门 / 匿名 v3-pre / 时间窗 / nonce / SEC-5）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let cache: AppTechCacheService
  let apiPrefix = ''
  let apiVersion: string | number = ''

  interface V3PreOptions {
    method?: 'GET' | 'POST'
    url?: string
    body?: unknown
    timestamp?: number
    nonce?: string
    ticketId?: string
    key?: WalnutTestP256Key
  }

  /** 手工构造 v3-pre 请求头（共享 protocol canonical；客户端当前 pk1 真签）。 */
  function v3PreHeaders(options: V3PreOptions = {}) {
    const key = options.key ?? api.getTestPreAuthKey()
    const url = options.url ?? api.apiPath('/')
    const routePath = stripApiPrefix(url, apiPrefix, apiVersion) || '/'
    const wireBody =
      options.body === undefined
        ? undefined
        : typeof options.body === 'string'
          ? options.body
          : JSON.stringify(options.body)
    const prepared = prepareSignV3PreRequest(
      {
        method: options.method ?? 'GET',
        path: routePath,
        ...(wireBody === undefined ? {} : { wireBody }),
        ...(options.ticketId === undefined
          ? {}
          : { headers: { 'X-Sign-Ticket': options.ticketId } }),
      },
      {
        timestamp: options.timestamp ?? Date.now(),
        nonce: options.nonce ?? generateNonce(),
        kid: key.kid,
        deviceId: api.deviceId,
      },
      WALNUT_TEST_USER_AGENT,
    )
    return {
      headers: {
        ...buildSignV3PreRequestHeaders(prepared, signTestP256(key, prepared.raw)),
        ...(options.ticketId === undefined ? {} : { 'X-Sign-Ticket': options.ticketId }),
      },
      nonce: prepared.nonce,
      kid: key.kid,
    }
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    cache = app.get(AppTechCacheService)
    const configService = app.get(ConfigService)
    apiPrefix = configService.get<string>('app.api.prefix')!
    apiVersion = configService.get<string>('app.api.version')!
    // 首请求把真实 CAP 验证缓存落 Redis（后续走完整 guard 链）。
    expectOk(await api.anon('GET', api.apiPath('/')), 'warm-up anonymous v3-pre')
  })

  afterAll(async () => {
    if (api !== undefined) {
      const pg = api.pgDataSource
      if (typeof api.deviceId === 'string' && api.deviceId !== '') {
        await pg.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
        await api.cleanupWalnutCacheKeys(api.deviceId)
      }
    }
    void cache
    await app?.close()
  })

  it('版本门：缺 / 1 / 2 / 4 / 02 / v2 → 40112（不消费 nonce；无 v1/v2 回退）', async () => {
    const url = api.apiPath('/')
    const noVersion = await api.unsigned('GET', url)
    expect(bodyOf(noVersion).code).toBe(Code.UNAUTHORIZED_INVALID_SIGNATURE)

    for (const version of ['1', '2', '4', '02', '2.0', 'v2']) {
      const signed = v3PreHeaders()
      const res = await api.unsigned('GET', url, undefined, {
        ...signed.headers,
        'X-Sign-Version': version,
      })
      expect(bodyOf(res).code, `version=${version}`).toBe(Code.UNAUTHORIZED_INVALID_SIGNATURE)
      expect(await api.hasWalnutCacheKey(PREAUTH_NONCE_KEY(signed.kid, signed.nonce))).toBe(false)
    }

    // 版本头 2 + 旧 v2 信封（即使形状合法）→ 40112；不再有 v2 verifier
    const legacy = await api.unsigned('GET', url, undefined, {
      'X-Sign-Version': '2',
      'X-Sign': `v2.e41614.${'a'.repeat(64)}`,
      'X-Timestamp': String(Date.now()),
      'X-Nonce': generateNonce(),
    })
    expect(bodyOf(legacy).code).toBe(Code.UNAUTHORIZED_INVALID_SIGNATURE)
  })

  it('匿名 v3-pre 通过；畸形 X-Sign → 40126 envelope_invalid；未知 pk1 kid → 40126 preauth_key_unknown', async () => {
    expectOk(await api.anon('GET', api.apiPath('/')), 'anonymous v3-pre GET /')

    const malformed = await api.unsigned('GET', api.apiPath('/'), undefined, {
      'X-Sign-Version': '3',
      'X-Sign': 'v3.bad',
      'X-Timestamp': String(Date.now()),
      'X-Nonce': generateNonce(),
    })
    expect(bodyOf(malformed).code).toBe(Code.UNAUTHORIZED_SESSION_KEY_INVALID)
    expect(bodyOf(malformed).meta?.reason).toBe('preauth_envelope_invalid')

    // 用未登记 pk1 kid 替换信封（kid 不在设备 preauth 记录）→ 40126 preauth_key_unknown
    const signed = v3PreHeaders()
    const swapped = await api.unsigned('GET', api.apiPath('/'), undefined, {
      ...signed.headers,
      'X-Sign': `v3.pk1-AAAAAAAAAAAAAAAA.${signed.headers['X-Sign'].split('.')[2]!}`,
    })
    expect(bodyOf(swapped).code).toBe(Code.UNAUTHORIZED_SESSION_KEY_INVALID)
    expect(bodyOf(swapped).meta?.reason).toBe('preauth_key_unknown')
  })

  it('时间窗：past 120s / future 60s 内通过；越窗 → 40113（不是 40112，且不消费 nonce）', async () => {
    const now = Date.now()
    for (const offset of [-119_000, 59_000]) {
      const signed = v3PreHeaders({ timestamp: now + offset })
      expectOk(
        await api.unsigned('GET', api.apiPath('/'), undefined, signed.headers),
        `timestamp offset=${offset}`,
      )
    }
    for (const offset of [-121_000, 61_000]) {
      const signed = v3PreHeaders({ timestamp: now + offset })
      const res = await api.unsigned('GET', api.apiPath('/'), undefined, signed.headers)
      expect(bodyOf(res).code, `offset=${offset}`).toBe(Code.UNAUTHORIZED_EXPIRED_SIGNATURE)
      expect(await api.hasWalnutCacheKey(PREAUTH_NONCE_KEY(signed.kid, signed.nonce))).toBe(false)
    }
  })

  it('query 原文进 canonical：同签名换 query → 40126 preauth_signature_invalid', async () => {
    const signed = v3PreHeaders({ url: api.apiPath('/?probe=1') })
    expectOk(
      await api.unsigned('GET', api.apiPath('/?probe=1'), undefined, signed.headers),
      'query ok',
    )
    const changed = await api.unsigned('GET', api.apiPath('/?probe=2'), undefined, signed.headers)
    expect(bodyOf(changed).code).toBe(Code.UNAUTHORIZED_SESSION_KEY_INVALID)
    expect(bodyOf(changed).meta?.reason).toBe('preauth_signature_invalid')
  })

  it('rawBody hash 绑定实际 wire 字节：同签名换空白 → 40126；原字节 → 20000', async () => {
    const url = api.apiPath('/')
    const wireText = '{"probe":"wire"}'
    const spacedText = '{ "probe": "wire" }'
    const jsonHeader = { 'Content-Type': 'application/json' }
    const signed = v3PreHeaders({ method: 'GET', url, body: wireText })

    expectOk(
      await api.unsigned('GET', url, wireText, { ...signed.headers, ...jsonHeader }),
      'exact wire bytes signed',
    )
    const spaced = await api.unsigned('GET', url, spacedText, { ...signed.headers, ...jsonHeader })
    expect(bodyOf(spaced).code).toBe(Code.UNAUTHORIZED_SESSION_KEY_INVALID)
    expect(bodyOf(spaced).meta?.reason).toBe('preauth_signature_invalid')
  })

  it('X-Sign-Ticket 进 canonical：带票通过；改票 → 40126', async () => {
    const signed = v3PreHeaders({ ticketId: 'st_probe_ticket' })
    const ok = await api.unsigned('GET', api.apiPath('/'), undefined, signed.headers)
    expectOk(ok, 'ticket signed')

    const signed2 = v3PreHeaders({ ticketId: 'st_probe_ticket' })
    const changed = await api.unsigned('GET', api.apiPath('/'), undefined, {
      ...signed2.headers,
      'X-Sign-Ticket': 'st_other_ticket',
    })
    expect(bodyOf(changed).code).toBe(Code.UNAUTHORIZED_SESSION_KEY_INVALID)
    expect(bodyOf(changed).meta?.reason).toBe('preauth_signature_invalid')
  })

  it('nonce：重复 → 40126 preauth_nonce_replay；Redis `:V3P:` 键 TTL ~240s；无效签名不写 nonce（SEC-5）', async () => {
    const nonce = generateNonce()
    const signed = v3PreHeaders({ nonce })
    expectOk(await api.unsigned('GET', api.apiPath('/'), undefined, signed.headers), 'first use')
    expect(await api.hasWalnutCacheKey(PREAUTH_NONCE_KEY(signed.kid, nonce))).toBe(true)
    const ttl = await api.getWalnutCacheTtl(PREAUTH_NONCE_KEY(signed.kid, nonce))
    expect(ttl).toBeGreaterThan(200)
    expect(ttl).toBeLessThanOrEqual(240)

    const replay = await api.unsigned('GET', api.apiPath('/'), undefined, signed.headers)
    expect(bodyOf(replay).code).toBe(Code.UNAUTHORIZED_SESSION_KEY_INVALID)
    expect(bodyOf(replay).meta?.reason).toBe('preauth_nonce_replay')

    // 无效签名 → 40126，nonce 不写
    const badNonce = generateNonce()
    const bad = v3PreHeaders({ nonce: badNonce })
    const tampered = await api.unsigned('GET', api.apiPath('/'), undefined, {
      ...bad.headers,
      'X-Sign': `v3.${bad.kid}.${'A'.repeat(86)}`,
    })
    expect(bodyOf(tampered).code).toBe(Code.UNAUTHORIZED_SESSION_KEY_INVALID)
    expect(await api.hasWalnutCacheKey(PREAUTH_NONCE_KEY(bad.kid, badNonce))).toBe(false)
  })

  it('并发同 nonce：真实 Redis SET NX 只放行一路，其余 40126（原子判重）', async () => {
    const nonce = generateNonce()
    const signed = v3PreHeaders({ nonce })
    const results = await Promise.all(
      Array.from({ length: 6 }, async () =>
        api.unsigned('GET', api.apiPath('/'), undefined, signed.headers),
      ),
    )
    const codes = results.map((res) => bodyOf(res).code)
    expect(codes.filter((code) => code === Code.SUCCESS)).toHaveLength(1)
    expect(codes.filter((code) => code === Code.UNAUTHORIZED_SESSION_KEY_INVALID)).toHaveLength(5)
    expect(await api.hasWalnutCacheKey(PREAUTH_NONCE_KEY(signed.kid, nonce))).toBe(true)
  })

  it('nonce 形态错 / 缺时间戳 → 40126；不写 nonce、不消费', async () => {
    const signed = v3PreHeaders()
    const badNonce = await api.unsigned('GET', api.apiPath('/'), undefined, {
      ...signed.headers,
      'X-Nonce': 'NOT-A-NONCE',
    })
    expect(bodyOf(badNonce).code).toBe(Code.UNAUTHORIZED_SESSION_KEY_INVALID)
    expect(bodyOf(badNonce).meta?.reason).toBe('nonce_invalid')

    const noTimestamp = await api.unsigned('GET', api.apiPath('/'), undefined, {
      ...signed.headers,
      'X-Timestamp': '',
    })
    expect(bodyOf(noTimestamp).code).toBe(Code.UNAUTHORIZED_SESSION_KEY_INVALID)
    expect(await api.hasWalnutCacheKey(PREAUTH_NONCE_KEY(signed.kid, signed.nonce))).toBe(false)
  })

  it('测试辅助：pk1 kid / 域自洽', () => {
    const key = api.getTestPreAuthKey()
    expect(key.kid).toMatch(/^pk1-[\w-]{16}$/)
    expect(key.spki).not.toBe('')
    expect(key.fp).toMatch(/^[0-9a-f]{64}$/)
  })
})
