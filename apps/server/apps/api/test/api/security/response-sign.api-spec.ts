import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutApiClient } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync, randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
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
 * 高价值响应签名（X-Response-Sign）真实 HTTP 全链（隔离 PG + Redis，Round7 task-54）：
 * 已登录 root 走 sign-v2 dual-factor 请求 → 白名单端点（/auth/sessions、/auth/keys 字段加密响应）
 * 响应带 `X-Response-Sign: v2.<kid>.<hmac>` 且 HMAC 覆盖「请求 nonce + status + 实际响应文本」；
 * 客户端侧 helper 用同一公式验签通过；篡改 body / 换 nonce / 换 status → 验签失败；
 * 非白名单端点 / 错误壳不签；带签响应 `Cache-Control: no-store`。
 *
 * 测试侧用 Node crypto 独立实现校验（不 import 客户端 helper），与 `@walnut/request` 的
 * response-sign 单测共享同一协议与固定向量 —— 证明真实服务端 wire 与客户端约定逐字节一致。
 */

const RESPONSE_SIGN_HEADER = 'x-response-sign'
const EPOCH_MS = 12 * 60 * 60 * 1000
const ENVELOPE_PATTERN = /^v2\.(e\d+)\.([0-9a-f]{64})$/
const V3_ENVELOPE_PATTERN = /^v3\.(e\d+)\.([0-9a-f]{64})$/
const RESPONSE_SIGN_POLICY_KEY = 'auth.response-sign.runtime'

function verifyResponseSign(input: {
  header: string | undefined
  rawBody: string
  nonce: string
  status: number
  sessionKey: string
  aesKey: string
  now?: number
}): { ok: boolean; reason?: string } {
  const matched = ENVELOPE_PATTERN.exec(input.header ?? '')
  if (matched === null) return { ok: false, reason: 'malformed' }
  const kid = matched[1]!
  const hmac = matched[2]!
  const epoch = Number(kid.slice(1))
  const nowEpoch = Math.floor((input.now ?? Date.now()) / EPOCH_MS)
  if (Math.abs(nowEpoch - epoch) > 1) return { ok: false, reason: 'epoch-out-of-window' }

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
  const expected = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
  return expected === hmac ? { ok: true } : { ok: false, reason: 'bad-signature' }
}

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

describe('高价值响应签名 X-Response-Sign（真实 HTTP / 隔离 PG+Redis）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture
  const seed8 = randomUUID().slice(0, 8)

  beforeAll(async () => {
    app = await createApiApp()
    // 本 spec 含 v1 历史用例，显式以 dual 运行（不依赖 Round8 默认 required）；dual = v1/v2 双读 +
    // 高敏清单 required v2，前面的 v2 用例同样成立。只改本 app 内存配置对象（不用 beforeAll 的
    // vi.spyOn：共享 vitest 预设 restoreMocks=true 会在每个 test 前还原 spy）；不改 env / 源码。
    const signV2Config = app.get(ConfigService).get<{ mode?: string }>('app.signV2')
    if (signV2Config === undefined) throw new Error('app.signV2 config missing')
    signV2Config.mode = 'dual'
    api = await WalnutApiClientClass.create(app)
    fixture = await registerRootUserFixture(app, api.pgDataSource, `resp-sign-${seed8}`)
    api.setAuth(await performHttpOpaqueLogin(api, app, fixture))
    await api.seedMfaVerifiedCache(fixture.userId)
    // Round12 响应签 v3 策略：v3=prefer + errorShell + signFree（匿名在单测覆盖）。
    // 直接写 Policy Center 权威表（与其它 API spec 同款 fixture 手法）；拦截器快照 15s TTL 首次读取即命中。
    await api.pgDataSource.query(
      `INSERT INTO sys_policy_value (policy_key, value, version) VALUES ($1, $2::jsonb, 1)
       ON CONFLICT (policy_key) DO UPDATE SET value = EXCLUDED.value, version = sys_policy_value.version + 1`,
      [
        RESPONSE_SIGN_POLICY_KEY,
        JSON.stringify({
          v3: 'prefer',
          errorShell: true,
          anonymous: true,
          signFree: true,
          extraPaths: [],
        }),
      ],
    )
  })

  afterAll(async () => {
    if (api !== undefined) {
      const pg = api.pgDataSource
      await pg.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [
        RESPONSE_SIGN_POLICY_KEY,
      ])
      await pg.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await pg.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await cleanupRootUserFixture(pg, fixture)
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, fixture.userId)
    }
    await app?.close()
  })

  it('GET /auth/sessions（白名单）→ X-Response-Sign 验签通过 + Cache-Control: no-store', async () => {
    const res = await api.root('GET', api.apiPath('/auth/sessions'))
    expectOk(res, 'list sessions')

    const sign = api.lastSignHeaders
    const auth = api.getAuth()
    expect(auth?.sessionKey).toBeTruthy()
    expect(sign['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(sign['X-Sign-Version']).toBe('2')
    expect(sign['X-Sign']).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)

    const header = res.headers[RESPONSE_SIGN_HEADER]
    expect(header).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
    // 响应 kid 与请求信封 kid 一致
    const requestKid = /^v2\.(e\d+)\./.exec(sign['X-Sign']!)?.[1]
    const responseKid = /^v2\.(e\d+)\./.exec(header!)?.[1]
    expect(responseKid).toBe(requestKid)

    expect(
      verifyResponseSign({
        header,
        rawBody: res.text,
        nonce: sign['X-Nonce']!,
        status: res.status,
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }),
    ).toEqual({ ok: true })
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('GET /auth/keys（白名单 + 字段 RSA 信封加密）→ 签名覆盖加密后的最终 wire 文本', async () => {
    const res = await api.root('GET', api.apiPath('/auth/keys'))
    expectOk(res, 'get vendor keys')

    const data = bodyOf<{ B?: unknown }>(res).data
    // B 是 RSA 信封加密后的密文串（字段加密发生在响应拦截器里，签名必须覆盖加密后的最终 body）
    expect(typeof data.B).toBe('string')
    expect((data.B as string).length).toBeGreaterThan(0)

    const sign = api.lastSignHeaders
    const auth = api.getAuth()
    const header = res.headers[RESPONSE_SIGN_HEADER]
    expect(header).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
    expect(
      verifyResponseSign({
        header,
        rawBody: res.text,
        nonce: sign['X-Nonce']!,
        status: res.status,
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }),
    ).toEqual({ ok: true })

    // 篡改 body（哪怕只加一个空格）/ 换 nonce / 换 status → 验签失败
    expect(
      verifyResponseSign({
        header,
        rawBody: `${res.text} `,
        nonce: sign['X-Nonce']!,
        status: res.status,
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }).ok,
    ).toBe(false)
    expect(
      verifyResponseSign({
        header,
        rawBody: res.text,
        nonce: 'ffffffffffffffffffffffffffffffff',
        status: res.status,
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }).ok,
    ).toBe(false)
    expect(
      verifyResponseSign({
        header,
        rawBody: res.text,
        nonce: sign['X-Nonce']!,
        status: 201,
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }).ok,
    ).toBe(false)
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
      verifyResponseSign({
        header: firstHeader,
        rawBody: first.text,
        nonce: secondNonce,
        status: first.status,
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }).ok,
    ).toBe(false)
  })

  it('非白名单端点（GET /auth/permissions）→ 无 X-Response-Sign，无 no-store', async () => {
    const res = await api.root('GET', api.apiPath('/auth/permissions'))
    expectOk(res, 'permissions')
    expect(res.headers[RESPONSE_SIGN_HEADER]).toBeUndefined()
    expect(res.headers['cache-control']).not.toBe('no-store')
  })

  it('旧端 v1 请求打白名单端点（GET /auth/sessions）→ 20000 但不签发（响应签名只跟 v2 dual-factor 上下文）', async () => {
    // 本 spec 显式 dual 模式（见 beforeAll）：混合版本灰度 / 回滚期 v1 请求仍是合法请求
    // （/auth/sessions 不在 required-v2 清单），但没有 `req.walnutSignV2` → 不得签、不得 no-store；
    // Round8 默认 required 下 v1 一律 40112（见下一条与 sign-guard spec）。
    const res = await api.rootV1('GET', api.apiPath('/auth/sessions'))
    expectOk(res, 'v1 sessions request remains accepted')
    expect(res.headers[RESPONSE_SIGN_HEADER]).toBeUndefined()
    expect(res.headers['cache-control']).not.toBe('no-store')
  })

  it('高敏端点 required-v2：root + v1 签名打 GET /auth/keys → 40112（不降级，也不签响应）', async () => {
    // 显式 dual 模式下 `/auth/keys` 在高敏清单里：旧端 v1 必须被拒（不能靠 v1 绕过 v2 保护）。
    const res = await api.rootV1('GET', api.apiPath('/auth/keys'))
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
    expect(res.headers[RESPONSE_SIGN_HEADER]).toBeUndefined()
    expect(res.headers['cache-control']).not.toBe('no-store')
  })

  it('白名单路径的错误壳（HTTP 200 + code != 20000）→ 不签（错误响应不签）', async () => {
    const res = await api.root('PATCH', api.apiPath(`/system/user/me/role/switch/${randomUUID()}`))
    const body = bodyOf<{ code?: number }>(res)
    expect(body.code).not.toBe(20000)
    expect(res.headers[RESPONSE_SIGN_HEADER]).toBeUndefined()
    expect(res.headers['cache-control']).not.toBe('no-store')
  })

  it('accept-v3 + policy v3=prefer → GET /auth/sessions 响应 v3.<e-epoch>.<hmac>（method+path 绑定）+ no-store', async () => {
    const res = await api.root('GET', api.apiPath('/auth/sessions'), undefined, {
      'X-Response-Sign-Version': '3',
    })
    expectOk(res, 'v3 list sessions')
    const sign = api.lastSignHeaders
    const auth = api.getAuth()
    expect(sign['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(sign['X-Sign-Version']).toBe('2')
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
        path: '/auth/sessions',
        sessionKey: auth!.sessionKey,
        aesKey: api.handshakeAesKey,
      }),
    ).toEqual({ ok: true })
    // 改 method / 改 path / 改 nonce / 改 body 任一 → 验签失败（v3 新增绑定）。
    for (const tampered of [
      { method: 'POST' },
      { path: '/auth/keys' },
      { nonce: 'ffffffffffffffffffffffffffffffff' },
      { rawBody: `${res.text} ` },
    ]) {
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
          ...tampered,
        }).ok,
      ).toBe(false)
    }
    // 同路径不带 accept → 仍是 v2（旧端零变化）。
    const legacy = await api.root('GET', api.apiPath('/auth/sessions'))
    expectOk(legacy, 'legacy list sessions')
    expect(legacy.headers[RESPONSE_SIGN_HEADER]).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
  })

  it('accept-v3 + policy.errorShell：开发态错误壳带 _devMsg → 安全闸不签；body/status 原样', async () => {
    // 集成测试 NODE_ENV=development：统一异常壳恒带 `_devMsg`（内部诊断）。R2 的安全闸必须跳过它；
    // 生产态（无 `_devMsg`）的 4xxxx 安全壳签 v3 由 server interceptor 单测 + request transport 测试覆盖。
    const roleId = randomUUID()
    const res = await api.root(
      'PATCH',
      api.apiPath(`/system/user/me/role/switch/${roleId}`),
      undefined,
      { 'X-Response-Sign-Version': '3' },
    )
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

  it('accept-v3 sign-free POST /auth/refresh → kRespDevice v3 签（anon:resp 域）且可验', async () => {
    // 放最后：refresh 会轮换 RT（旧 AT 不再复用）。
    const res = await api.root('POST', api.apiPath('/auth/refresh'), undefined, {
      'X-Response-Sign-Version': '3',
    })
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
  })
})
