import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutApiClient } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync, randomUUID } from 'node:crypto'
import { Controller, Get, Module, Res } from '@nestjs/common'
import { AuthenticatedOnly, WalnutAdminDecoratorFreeResponse } from '@walnut-server/guards'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient as WalnutApiClientClass } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * 响应签名（X-Response-Sign）真实 HTTP 全链（隔离 PG + Redis，**v3-only / 无白名单**）：
 * 已登录 root 走 v3 会话签名 → **任意路径**成功壳（含字段加密后的 `/auth/keys`）都带
 * `X-Response-Sign: v3.<e-epoch>.<hmac>`，HMAC 覆盖「METHOD + 归一化业务 path + 请求 nonce +
 * status + 实际响应文本」；已验签会话默认签安全错误壳（4xxxx / data=null / 无诊断字段）；
 * 开发态错误壳带 `_devMsg` → 不签；`@FreeResponse` 最先短路不签；设备材料（sign-free refresh）
 * 成功壳用 kRespDevice 签；带签响应 `Cache-Control: no-store`。客户端缺头 / 验签失败 fail-closed
 * 由 `@walnut/request` response-sign 单测覆盖（本 spec 守服务端 wire）。测试侧用 Node crypto
 * 独立实现校验，与客户端单测共享同一协议与固定向量 —— 证明真实 wire 与客户端约定逐字节一致。
 */

const RESPONSE_SIGN_HEADER = 'x-response-sign'
const EPOCH_MS = 12 * 60 * 60 * 1000
const V3_ENVELOPE_PATTERN = /^v3\.(e\d+)\.([0-9a-f]{64})$/
const FIXTURE_SAFE_ERROR_PATH = '/__response_sign_fixture/safe-error'
const FIXTURE_FREE_PATH = '/__response_sign_fixture/free'

/** fixture 只需要的最小 Response 面（@Res() 注入的 express response 结构兼容） */
interface FixtureResponse {
  status: (code: number) => FixtureResponse
  json: (body: unknown) => unknown
}

@Controller('__response_sign_fixture')
@AuthenticatedOnly()
class ResponseSignFixtureController {
  /** 手工写出安全错误壳：4xxxx + data=null + msg，且无 `_devMsg`（不走 dev 异常处理器） */
  @Get('safe-error')
  safeError(@Res() res: FixtureResponse): void {
    res.status(200).json({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
      data: null,
      msg: 'response.40105',
      requestId: 'response-sign-fixture',
    })
  }

  /** `@FreeResponse`：显式不签，即使请求带完整 v3 会话上下文 */
  @Get('free')
  @WalnutAdminDecoratorFreeResponse()
  free(@Res() res: FixtureResponse): void {
    res.status(200).json({ ok: true })
  }
}

@Module({ controllers: [ResponseSignFixtureController] })
class ResponseSignFixtureModule {}

/** 测试侧独立 v3 验签（resp-v3：METHOD + 归一化 path + nonce + status + bodyHash）。 */
function verifyResponseSignV3(input: {
  header: string | undefined
  rawBody: string
  nonce: string
  status: number
  method: string
  path: string
  aesKey: string
  sessionKey?: string
  keyKind?: 'session' | 'device'
  now?: number
}): { ok: boolean; reason?: string } {
  const matched = V3_ENVELOPE_PATTERN.exec(input.header ?? '')
  if (matched === null) return { ok: false, reason: 'malformed' }
  const kid = matched[1]!
  const hmac = matched[2]!
  const epoch = Number(kid.slice(1))
  const nowEpoch = Math.floor((input.now ?? Date.now()) / EPOCH_MS)
  if (Math.abs(nowEpoch - epoch) > 1) return { ok: false, reason: 'epoch-out-of-window' }
  const key =
    input.keyKind === 'device'
      ? Buffer.from(
          hkdfSync(
            'sha256',
            createHash('sha256').update(Buffer.from(input.aesKey, 'utf8')).digest(),
            Buffer.from(input.aesKey, 'utf8'),
            Buffer.from(`walnut-reqsign-v2:anon:resp:${epoch}`, 'utf8'),
            32,
          ),
        )
      : Buffer.from(
          hkdfSync(
            'sha256',
            createHash('sha256')
              .update(Buffer.from(input.sessionKey ?? '', 'base64'))
              .digest(),
            Buffer.from(input.aesKey, 'utf8'),
            Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
            32,
          ),
        )
  const method = input.method.toUpperCase()
  const path = input.path.toLowerCase()
  const bodyHash = createHash('sha256').update(input.rawBody, 'utf8').digest('hex')
  const raw =
    `resp-v3\n${Buffer.byteLength(method, 'utf8')}:${method}\n` +
    `${Buffer.byteLength(path, 'utf8')}:${path}\n` +
    `${Buffer.byteLength(input.nonce, 'utf8')}:${input.nonce}\n` +
    `${Buffer.byteLength(String(input.status), 'utf8')}:${input.status}\n` +
    `64:${bodyHash}\n`
  const expected = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
  return expected === hmac ? { ok: true } : { ok: false, reason: 'bad-signature' }
}

describe('响应签名 X-Response-Sign v3-only（真实 HTTP / 隔离 PG+Redis）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture
  const seed8 = randomUUID().slice(0, 8)

  beforeAll(async () => {
    app = await createApiApp([], [ResponseSignFixtureModule])
    api = await WalnutApiClientClass.create(app)
    fixture = await registerRootUserFixture(app, api.pgDataSource, `resp-sign-${seed8}`)
    api.setAuth(await performHttpOpaqueLogin(api, app, fixture))
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (api !== undefined) {
      const pg = api.pgDataSource
      await pg.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await pg.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await cleanupRootUserFixture(pg, fixture)
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, fixture.userId)
    }
    await app?.close()
  })

  it('GET /auth/sessions → v3 会话请求 + v3 响应签可验 + Cache-Control: no-store', async () => {
    const res = await api.root('GET', api.apiPath('/auth/sessions'))
    expectOk(res, 'list sessions')

    const sign = api.lastSignHeaders
    const auth = api.getAuth()
    expect(auth?.sessionKey).toBeTruthy()
    expect(sign['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(sign['X-Sign-Version']).toBe('3')
    expect(sign['X-Sign']).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
    expect(sign['X-Timestamp']).toMatch(/^\d+$/)

    const header = res.headers[RESPONSE_SIGN_HEADER]
    expect(header).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)
    // 响应 kid = e<floor(X-Timestamp / 12h)>，绝不是请求的 sk1 kid。
    const expectedKid = `e${Math.floor(Number(sign['X-Timestamp']) / EPOCH_MS)}`
    expect(header!.split('.')[1]).toBe(expectedKid)
    expect(header).not.toContain('sk1-')

    expect(
      verifyResponseSignV3({
        header,
        rawBody: res.text,
        nonce: sign['X-Nonce']!,
        status: res.status,
        method: 'GET',
        path: '/auth/sessions',
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }),
    ).toEqual({ ok: true })
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('GET /auth/keys（字段 RSA 信封加密）→ 签名覆盖加密后的最终 wire 文本', async () => {
    const res = await api.root('GET', api.apiPath('/auth/keys'))
    expectOk(res, 'get vendor keys')

    const data = bodyOf<{ B?: unknown }>(res).data
    // B 是 RSA 信封加密后的密文串（字段加密发生在响应拦截器里，签名必须覆盖加密后的最终 body）
    expect(typeof data.B).toBe('string')
    expect((data.B as string).length).toBeGreaterThan(0)

    const sign = api.lastSignHeaders
    const auth = api.getAuth()
    const header = res.headers[RESPONSE_SIGN_HEADER]
    expect(header).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)
    expect(
      verifyResponseSignV3({
        header,
        rawBody: res.text,
        nonce: sign['X-Nonce']!,
        status: res.status,
        method: 'GET',
        path: '/auth/keys',
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }),
    ).toEqual({ ok: true })

    // 篡改 body（哪怕只加一个空格）/ 换 nonce / 换 status / 换 method / 换 path → 验签失败
    for (const tampered of [
      { rawBody: `${res.text} ` },
      { nonce: 'ffffffffffffffffffffffffffffffff' },
      { status: 201 },
      { method: 'POST' },
      { path: '/auth/sessions' },
    ]) {
      expect(
        verifyResponseSignV3({
          header,
          rawBody: res.text,
          nonce: sign['X-Nonce']!,
          status: res.status,
          method: 'GET',
          path: '/auth/keys',
          sessionKey: auth!.sessionKey,
          aesKey: api.handshakeAesKey,
          ...tampered,
        }).ok,
      ).toBe(false)
    }
  })

  it('跨请求重放：把上一次响应头配到新请求 nonce → 验签失败（nonce 绑定本次请求）', async () => {
    const first = await api.root('GET', api.apiPath('/auth/sessions'))
    expectOk(first, 'first sessions call')
    const firstHeader = first.headers[RESPONSE_SIGN_HEADER]
    const firstNonce = api.lastSignHeaders['X-Nonce']!

    const second = await api.root('GET', api.apiPath('/auth/sessions'))
    expectOk(second, 'second sessions call')
    const secondNonce = api.lastSignHeaders['X-Nonce']!
    expect(secondNonce).not.toBe(firstNonce)

    const auth = api.getAuth()
    expect(
      verifyResponseSignV3({
        header: firstHeader,
        rawBody: first.text,
        nonce: secondNonce,
        status: first.status,
        method: 'GET',
        path: '/auth/sessions',
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }).ok,
    ).toBe(false)
  })

  it('任意成功路径（GET /auth/permissions）→ 已验签会话恒签 v3 且可验，无 no-store 不再成立', async () => {
    const res = await api.root('GET', api.apiPath('/auth/permissions'))
    expectOk(res, 'permissions')
    const sign = api.lastSignHeaders
    const auth = api.getAuth()
    const header = res.headers[RESPONSE_SIGN_HEADER]
    expect(header).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)
    expect(
      verifyResponseSignV3({
        header,
        rawBody: res.text,
        nonce: sign['X-Nonce']!,
        status: res.status,
        method: 'GET',
        path: '/auth/permissions',
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }),
    ).toEqual({ ok: true })
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('开发态错误壳带 _devMsg → 安全闸不签；body/status 原样', async () => {
    // 集成测试 NODE_ENV=development：统一异常壳恒带 `_devMsg`（内部诊断）。R2 的安全闸必须跳过它；
    // 安全的 4xxxx 壳（无 `_devMsg`）默认签 v3 由下一条 fixture 用例覆盖。
    const roleId = randomUUID()
    const res = await api.root('PATCH', api.apiPath(`/system/user/me/role/switch/${roleId}`))
    const body = bodyOf<{ code?: number; data?: unknown }>(res)
    expect(body.code).not.toBe(20000)
    expect(
      typeof body.code === 'number' &&
        Number.isInteger(body.code) &&
        body.code >= 40000 &&
        body.code < 50000,
    ).toBe(true)
    expect(body.data).toBeNull()
    expect(typeof (body as { _devMsg?: unknown })._devMsg).toBe('string')
    const header = res.headers[RESPONSE_SIGN_HEADER]
    expect(header).toBeUndefined()
    expect(res.headers['cache-control']).not.toBe('no-store')
  })

  it('安全错误壳（4xxxx + data=null + msg，无 _devMsg）→ 已验签会话默认签 v3 且可验', async () => {
    const res = await api.root('GET', api.apiPath(FIXTURE_SAFE_ERROR_PATH))
    const body = bodyOf<{ code?: number; data?: unknown; msg?: unknown }>(res)
    expect(body.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
    expect(body.data).toBeNull()
    expect(typeof body.msg).toBe('string')

    const sign = api.lastSignHeaders
    const auth = api.getAuth()
    const header = res.headers[RESPONSE_SIGN_HEADER]
    expect(header).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(
      verifyResponseSignV3({
        header,
        rawBody: res.text,
        nonce: sign['X-Nonce']!,
        status: res.status,
        method: 'GET',
        path: FIXTURE_SAFE_ERROR_PATH,
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }),
    ).toEqual({ ok: true })
  })

  it('@FreeResponse 最先短路 → 即使带完整会话上下文也不签、不包成功壳、无 no-store', async () => {
    const res = await api.root('GET', api.apiPath(FIXTURE_FREE_PATH))
    expect(res.body).toEqual({ ok: true })
    expect(res.headers[RESPONSE_SIGN_HEADER]).toBeUndefined()
    expect(res.headers['cache-control']).not.toBe('no-store')
  })

  it('sign-free POST /auth/refresh → kRespDevice v3 签（anon:resp 域）且可验', async () => {
    // 放最后：refresh 会轮换 RT（旧 AT 不再复用）。
    const res = await api.root('POST', api.apiPath('/auth/refresh'))
    expectOk(res, 'v3 sign-free refresh')
    const sign = api.lastSignHeaders
    const header = res.headers[RESPONSE_SIGN_HEADER]
    expect(header).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(
      verifyResponseSignV3({
        header,
        rawBody: res.text,
        nonce: sign['X-Nonce']!,
        status: res.status,
        method: 'POST',
        path: '/auth/refresh',
        aesKey: api.handshakeAesKey,
        keyKind: 'device',
      }),
    ).toEqual({ ok: true })
    // kResp（sessionKey 域）验不过 → 域分离。
    expect(
      verifyResponseSignV3({
        header,
        rawBody: res.text,
        nonce: sign['X-Nonce']!,
        status: res.status,
        method: 'POST',
        path: '/auth/refresh',
        sessionKey: api.getAuth()?.sessionKey ?? '',
        aesKey: api.handshakeAesKey,
      }).ok,
    ).toBe(false)
  })
})
