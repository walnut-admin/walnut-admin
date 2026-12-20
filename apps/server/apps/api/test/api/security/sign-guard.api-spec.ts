import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Response as SuperTestResponse } from 'supertest'
import { createHash, randomBytes } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { SIGN_V2_EPOCH_MS } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { createApiApp } from '../helpers/create-api-app'
import {
  buildSignRaw,
  buildSignV2TestHeaders,
  computeSingleFactorSign,
  generateNonce,
  WALNUT_TEST_USER_AGENT,
} from '../helpers/sign-handshake'
import { signCookieValue, unsignCookieValue } from '../helpers/signed-cookie'

/**
 * A 路 · Sign 家族（G3）拒绝面 —— 真实 HTTP 全链，每条断言 `body.code` 精确值 + 真实副作用（Redis 键 / Set-Cookie / PG 行）。
 * 与既有覆盖分工：`platform/guard-matrix.api-spec.ts` 的 Sign 段（Round8 已迁 v2：签名篡改 / 时间戳越窗 40113 / nonce 重放 / ticket）与 `sign.guard.spec.ts`（40113 仅 mock 缓存）。
 * 本文件补真 cookie / 真 Redis 的六条：① 删 aesKey 但 ticket 合法 ⇒ 40113（区分 40012）；② SIGN_TICKET cookie ≠ 缓存 ⇒ 40112（含无 `s:` 前缀被丢弃 ⇒ 续签的对照）；③ ticket 过期 ⇒ 重签并与 cookie 同步；④ 时间窗两侧 `+4m59s` 过 / `-5m01s` 拒；⑤ B5 旧形态 64hex DEVICE_ID：合法签名 ⇒ DeviceGuard 40605、在 DeviceFree 的 `/` 上 ⇒ 40012、无签名 ⇒ 40112；⑥ 全部匿名单因子，破坏性动作自建自还原。
 * Round8：生产默认 `required`（v1 sunset）。本文件的 v1 双读 / 时间窗 / B5 / ticket 历史语义通过 beforeEach 只读 spy 覆写本 app `app.signV2 = dual` 运行（不改默认）；默认 required 真 HTTP 断言见 `sign-v2-required.api-spec.ts`。
 */

/** B5 之前的设备 id 形态：64 位小写 hex（旧客户端 cookie 里的值）。现在是「签名合法、内容非法」样本 */
const B5_LEGACY_DEVICE_ID = 'b5'.repeat(32)

/** 时间容差（sign.guard.ts 的 TIMESTAMP_TOLERANCE_MS = 5min）两侧各留 1s 余量 */
const TIMESTAMP_INSIDE_MS = 4 * 60 * 1000 + 59 * 1000
const TIMESTAMP_OUTSIDE_MS = 5 * 60 * 1000 + 1000

describe('A 路 · Sign 家族：40113 握手态 / ticket 校验 / 时间窗边界 / B5 旧形态设备 id（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  /**
   * 第二设备客户端：40113 用例必须把某台设备的 aesKey 缓存删掉，而 `api-client` 不暴露
   * 「重握手 + 换本机 aesKey」的口子（aesKey 是私有字段）⇒ 删了就复原不了。
   * 用独立设备跑这条，主客户端的握手态全程完好。
   */
  let apiB: WalnutApiClient

  let cache: AppTechCacheService
  let configService: ConfigService
  let cookieSecret: string
  let stripPrefixRegex: RegExp

  /** guard 侧的三个缓存键（与 AppTechCacheSignService / AppTechCacheRsaService 同口径） */
  const aesKeyKey = (deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${deviceId}`
  const ticketKey = (deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_TICKET}:${deviceId}`
  const rsaKeyKey = (deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.SECURITY_RSA_PUB_KEY}:${deviceId}`

  /**
   * CAP 验证缓存键（对照 `libs/cache/src/service/cap.cache.ts` 的 getCapTokenCacheKey：
   * `deviceId + token 指纹`）。换设备 id 就会 miss ⇒ CAP 抢在 Sign 前面 40117，测不到 Sign。
   */
  const capKey = (deviceId: string, capToken: string) => {
    const fingerprint = createHash('sha256').update(capToken, 'utf8').digest('hex').slice(0, 16)
    return `${WalnutAdminConstAppCacheKeys.SECURITY_CAP_TOKEN}:${deviceId}:${fingerprint}`
  }

  beforeAll(async () => {
    app = await createApiApp()

    api = await WalnutApiClient.create(app)
    apiB = await WalnutApiClient.create(app)
    cache = app.get(AppTechCacheService)

    configService = app.get(ConfigService)
    cookieSecret = configService.get<string>('app.cookie.secret')!
    stripPrefixRegex = new RegExp(
      `^/${configService.get<string>('app.api.prefix')}/v${configService.get<string>('app.api.version')}`,
    )

    // 首个成功请求把本设备的 CAP 验证缓存（键 = deviceId + token 指纹）落到真 Redis ——
    // 之后走完整 guard 链的请求都靠它，不必每轮重解 PoW
    expectOk(await api.anon('GET', api.apiPath('/')), 'warm-up: CAP 验证缓存落位')
  })

  // Round8：本 spec 显式 dual（v1 历史语义）—— 共享预设 restoreMocks 会在每个 test 前还原 beforeAll 的
  // spy，故必须 beforeEach 重装只读 spy（只覆写 app.signV2 → {mode:'dual'}，其余委托原 get）；
  // 默认 required 不在此改，由 sign-v2-required.api-spec.ts 真 HTTP 证明。
  beforeEach(() => {
    const originalGet = ConfigService.prototype.get.bind(configService)
    vi.spyOn(configService, 'get').mockImplementation(((key: string) =>
      key === 'app.signV2'
        ? { mode: 'dual' }
        : originalGet<unknown>(key)) as typeof configService.get)
  })

  afterAll(async () => {
    if (api !== undefined) {
      const pg = api.pgDataSource
      const deviceIds = [api.deviceId, apiB?.deviceId, B5_LEGACY_DEVICE_ID].filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      )

      for (const deviceId of deviceIds) {
        await pg.query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
      }

      // 两个客户端设备 + B5 假设备的全部 WALNUT_CACHE_* 键（aesKey / ticket / rsa / cap / device）
      await api.cleanupWalnutCacheKeys(...deviceIds)
    }

    try {
      await app?.close()
    } finally {
      vi.restoreAllMocks()
    }
  })

  /** 手工单因子签名头（匿名态）：时间戳 / nonce 可注入，其余按 sign.guard 的原文规则现算 */
  function signHeaders(opts: {
    url: string
    timestamp?: number
    nonce?: string
  }): Record<string, string> {
    const timestamp = opts.timestamp ?? Date.now()
    const nonce = opts.nonce ?? generateNonce()
    const raw = buildSignRaw({
      method: 'GET',
      routePath: opts.url.replace(stripPrefixRegex, '') || '/',
      body: undefined,
      timestamp,
      nonce,
      ua: WALNUT_TEST_USER_AGENT,
    })

    return {
      'X-Sign': computeSingleFactorSign(raw, api.handshakeAesKey),
      'X-Timestamp': String(timestamp),
      'X-Nonce': nonce,
    }
  }

  /** 从响应的 Set-Cookie 里挑出某键的**裸值**（去掉属性段），用于与缓存值比对 */
  function cookieValueFromResponse(res: SuperTestResponse, key: string): string | undefined {
    const setCookies = (res.headers['set-cookie'] ?? []) as unknown as string[]
    const raw = setCookies.find((item) => item.startsWith(`${key}=`))
    return raw?.split(';')[0]?.slice(key.length + 1)
  }

  // ============================================================
  // 0. helper 自检：真 app 的 cookie 校验中间件必须收下 helper 签的值
  // ============================================================
  describe('signed-cookie helper 自检（真 cookie-parser 中间件）', () => {
    it('helper 签出的 SIGN_TICKET 被服务端接受（解签名后与缓存逐字节相同）⇒ 20000', async () => {
      const cachedTicket = await cache.get<string>(ticketKey(api.deviceId))
      expect(typeof cachedTicket).toBe('string')
      expect(cachedTicket).toBeTruthy()

      const signed = signCookieValue(cookieSecret, cachedTicket!)
      // 往返自洽：'s:' 前缀 + '.' 分隔 + 去尾 '=' 的 base64 三段都得对得上
      expect(unsignCookieValue(signed)).toBe(cachedTicket)

      const saved = api.getCookie(WalnutAdminConstCookieKeys.SIGN_TICKET)!
      api.setCookie(WalnutAdminConstCookieKeys.SIGN_TICKET, signed)
      try {
        // 服务端比对的是「cookie 解签名后的字符串 vs 缓存值」⇒ 只有逐字节一致才可能 20000。
        // 算法差一处（少 s: / 分隔符不对 / base64 尾部 '=' 没去）都会被 cookie-parser 判成
        // false，于是走「ticket 失配」40112 —— 这条用例就是 helper 的验收判据。
        expectOk(await api.anon('GET', api.apiPath('/')), 'helper-signed ticket accepted')
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.SIGN_TICKET, saved)
      }
    })

    /**
     * Round7 · Sign v2 真实 HTTP（隔离 PG / Redis）：
     * 版本分派 / 时间窗 40113 / kid / rawBody hash / v2 nonce 命名空间 / ticketId canonical /
     * 短双读（v1 仍在普通端点被接受）。
     */
    describe('Sign v2 真实 HTTP：版本 / 时间窗 / kid / raw body / nonce 命名空间', () => {
      let apiPrefix = ''
      let apiVersion: string | number = ''

      beforeAll(() => {
        const configService = app.get(ConfigService)
        apiPrefix = configService.get<string>('app.api.prefix')!
        apiVersion = configService.get<string>('app.api.version')!
      })

      function v2Headers(
        options: {
          method?: 'GET' | 'POST'
          url?: string
          body?: unknown
          timestamp?: number
          nonce?: string
          epochOverride?: number
          ticketId?: string
        } = {},
      ): Record<string, string> {
        return buildSignV2TestHeaders({
          method: options.method ?? 'GET',
          url: options.url ?? api.apiPath('/'),
          ...(options.body === undefined ? {} : { body: options.body }),
          aesKey: api.handshakeAesKey,
          ...(options.timestamp === undefined ? {} : { timestamp: options.timestamp }),
          ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
          ...(options.epochOverride === undefined ? {} : { epochOverride: options.epochOverride }),
          ...(options.ticketId === undefined ? {} : { ticketId: options.ticketId }),
          ua: WALNUT_TEST_USER_AGENT,
          apiPrefix,
          apiVersion,
        }).headers
      }

      it('v2 匿名单因子通过；v1 在普通端点仍被接受（本 spec 显式 dual 的短双读）', async () => {
        expectOk(await api.anon('GET', api.apiPath('/')), 'v2 anon default helper')
        expectOk(await api.anonV1('GET', api.apiPath('/')), 'v1 dual-read on non-required endpoint')
      })

      it('v2 时间窗 past 120s / future 60s：内通过；外 → 40113（不是 40112）', async () => {
        const now = Date.now()
        const inPast = await api.unsigned(
          'GET',
          api.apiPath('/'),
          undefined,
          v2Headers({ timestamp: now - 119_000 }),
        )
        expectOk(inPast, 'v2 past 119s inside window')

        const inFuture = await api.unsigned(
          'GET',
          api.apiPath('/'),
          undefined,
          v2Headers({ timestamp: now + 59_000 }),
        )
        expectOk(inFuture, 'v2 future 59s inside window')

        const tooOld = await api.unsigned(
          'GET',
          api.apiPath('/'),
          undefined,
          v2Headers({ timestamp: now - 121_000 }),
        )
        expect(bodyOf(tooOld).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
        )

        const tooFuture = await api.unsigned(
          'GET',
          api.apiPath('/'),
          undefined,
          v2Headers({ timestamp: now + 61_000 }),
        )
        expect(bodyOf(tooFuture).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
        )
      })

      it('v2 版本 / 形态不一致、未知版本（4+）、错 kid → 40112（不降级 v1）；v3 在 off 下 → 40129', async () => {
        const url = api.apiPath('/')
        const valid = v2Headers()

        const unknownVersion = await api.unsigned('GET', url, undefined, {
          ...valid,
          'X-Sign-Version': '4',
        })
        expect(bodyOf(unknownVersion).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )

        // Round12：`3` 已是已知版本；默认 SIGN_V3_MODE=off（本 spec 未配置 app.signV3）→ 40129
        // v3_disabled（不是 40112；服务端明确告诉客户端「v3 不可用」）。
        const v3Disabled = await api.unsigned('GET', url, undefined, {
          ...valid,
          'X-Sign-Version': '3',
          'X-Sign': `v3.sk1-AAAAAAAAAAAAAAAA.${'A'.repeat(86)}`,
        })
        expect(bodyOf(v3Disabled).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED,
        )
        expect(bodyOf(v3Disabled).meta?.reason).toBe('v3_disabled')

        const leadingZeroVersion = await api.unsigned('GET', url, undefined, {
          ...valid,
          'X-Sign-Version': '02',
        })
        expect(bodyOf(leadingZeroVersion).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )

        // v2 信封 + 明确标 v1：不静默降级走 v1（v1 解析器会因信封形态再拒）。
        const v1FlaggedV2Envelope = await api.unsigned('GET', url, undefined, {
          ...valid,
          'X-Sign-Version': '1',
        })
        expect(bodyOf(v1FlaggedV2Envelope).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )

        const bareHexWithV2 = await api.unsigned('GET', url, undefined, {
          ...valid,
          'X-Sign': 'a'.repeat(64),
        })
        expect(bodyOf(bareHexWithV2).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )

        const v2EnvelopeWithoutVersion = { ...valid }
        delete v2EnvelopeWithoutVersion['X-Sign-Version']
        const noVersion = await api.unsigned('GET', url, undefined, v2EnvelopeWithoutVersion)
        expect(bodyOf(noVersion).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )

        // 错 kid（旧 epoch）但**签名对该 kid 本身合法**（key 与 canonical kid 都按该 epoch 派生）
        // → 40112 只能是因为 kid 不在服务端白名单（纯换 hmac 的写法会被验签同样拒，证明不了白名单）。
        const epoch = Math.floor(Date.now() / SIGN_V2_EPOCH_MS)
        const wrongKid = await api.unsigned(
          'GET',
          url,
          undefined,
          v2Headers({ epochOverride: epoch - 3 }),
        )
        expect(bodyOf(wrongKid).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )
      })

      it('v2 kid epoch 白名单边界：上一 epoch kid 仍可（滚动窗口）；current-2 / current+1 拒；同 nonce 跨 kid 隔离', async () => {
        const current = Math.floor(Date.now() / SIGN_V2_EPOCH_MS)
        const nonce = generateNonce()

        // 当前 epoch kid + 该 nonce 先消耗掉命名空间 `V2:e<current>:<nonce>`。
        expectOk(
          await api.unsigned('GET', api.apiPath('/'), undefined, v2Headers({ nonce })),
          'current kid nonce',
        )

        // 同一 nonce、上一 epoch kid（签名 key 与 canonical kid 都按 previous epoch）仍应通过：
        // nonce 命名空间带 kid，两代 key 互不冲突；current-1 在服务端可接受集合里。
        expectOk(
          await api.unsigned(
            'GET',
            api.apiPath('/'),
            undefined,
            v2Headers({ nonce, epochOverride: current - 1 }),
          ),
          'previous epoch kid accepted with its own epoch key',
        )

        // current-2 / current+1 不在集合里（各自用其 epoch key 合法签名也拒，且不消费 nonce）。
        for (const epochOverride of [current - 2, current + 1]) {
          const strayNonce = generateNonce()
          const res = await api.unsigned(
            'GET',
            api.apiPath('/'),
            undefined,
            v2Headers({ nonce: strayNonce, epochOverride }),
          )
          expect(bodyOf(res).code, `epoch-${epochOverride} kid`).toBe(
            WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
          )
          const key = `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V2:e${epochOverride}:${strayNonce}`
          expect(
            await api.hasWalnutCacheKey(key),
            `nonce must not be consumed for rejected kid`,
          ).toBe(false)
        }
      })

      it('v2 并发同 nonce：真实 Redis SET NX 只放行一路，其余 40112（原子判重，不是先读后写）', async () => {
        const url = api.apiPath('/')
        const nonce = generateNonce()
        const headers = v2Headers({ nonce })
        const kid = headers['X-Sign']!.split('.')[1]!

        const results = await Promise.all(
          Array.from({ length: 6 }, async () => api.unsigned('GET', url, undefined, headers)),
        )
        const codes = results.map((res) => bodyOf(res).code)
        expect(
          codes.filter((code) => code === WalnutAdminConstAppResponseCode.SUCCESS),
        ).toHaveLength(1)
        expect(
          codes.filter(
            (code) => code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
          ),
        ).toHaveLength(5)

        // 只落一个 nonce 键（TTL 240s），不是 6 个请求各自写过又覆盖。
        expect(
          await api.hasWalnutCacheKey(
            `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V2:${kid}:${nonce}`,
          ),
        ).toBe(true)
      })

      it('v2 raw body hash 绑定实际 wire 字节：同一 JSON 逻辑对象、不同空白 → 40112；原字节 → 20000', async () => {
        // 既有用例只换「逻辑 body 对象」；这里证明签的是实际发出的文本字节，而不是重新 JSON.stringify。
        const url = api.apiPath('/')
        const wireText = '{"probe":"wire"}'
        const spacedText = '{ "probe": "wire" }'
        const jsonHeader = { 'Content-Type': 'application/json' }

        const exact = await api.unsigned('GET', url, wireText, {
          ...v2Headers({ url, body: wireText }),
          ...jsonHeader,
        })
        expectOk(exact, 'v2 raw wire bytes signed exactly')

        // 同一语义对象、仅空白不同：签名（按原文本算）不覆盖实际 wire → 40112。
        const spaced = await api.unsigned('GET', url, spacedText, {
          ...v2Headers({ url, body: wireText }),
          ...jsonHeader,
        })
        expect(bodyOf(spaced).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )
      })

      it('v2 query 原文进入 canonical：同签名换 query / 去掉 query → 40112；原 query 20000', async () => {
        const signedUrl = `${api.apiPath('/')}?probe=1&note=a%20b`
        expectOk(
          await api.unsigned('GET', signedUrl, undefined, v2Headers({ url: signedUrl })),
          'v2 signed with query',
        )

        const swapped = await api.unsigned(
          'GET',
          `${api.apiPath('/')}?probe=2&note=a%20b`,
          undefined,
          v2Headers({ url: signedUrl }),
        )
        expect(bodyOf(swapped).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )

        const stripped = await api.unsigned(
          'GET',
          api.apiPath('/'),
          undefined,
          v2Headers({ url: signedUrl }),
        )
        expect(bodyOf(stripped).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )
      })

      it('v2 raw body hash：body 与签名不一致 → 40112（签的是实际 wire 字节）', async () => {
        const url = api.apiPath('/')
        const signedBody = { probe: 'signed' }
        const headers = v2Headers({ method: 'GET', url, body: signedBody })

        // 同一 headers、换 body → rawBody hash 不符 → 40112。
        const tampered = await api.unsigned('GET', url, { probe: 'tampered' }, headers)
        expect(bodyOf(tampered).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )

        // 原封不动（含 body）→ 通过。
        const ok = await api.unsigned(
          'GET',
          url,
          signedBody,
          v2Headers({ method: 'GET', url, body: signedBody }),
        )
        expectOk(ok, 'v2 GET with body hash')
      })

      it('v2 nonce 命名空间：同 kid+nonce 重放 → 40112；Redis 键 / TTL 240s；v1 同 nonce 独立', async () => {
        const url = api.apiPath('/')
        const nonce = 'ab'.repeat(16)
        const headers = v2Headers({ nonce })
        const kid = headers['X-Sign']!.split('.')[1]!

        expectOk(await api.unsigned('GET', url, undefined, headers), 'first v2 nonce use')
        const nonceKey = `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V2:${kid}:${nonce}`
        expect(await api.hasWalnutCacheKey(nonceKey)).toBe(true)
        const ttl = await api.getWalnutCacheTtl(nonceKey)
        expect(ttl).toBeGreaterThan(0)
        expect(ttl).toBeLessThanOrEqual(240)

        const replay = await api.unsigned('GET', url, undefined, v2Headers({ nonce }))
        expect(bodyOf(replay).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )

        // 同 nonce 的 v1 请求：独立命名空间 `SECURITY:SIGN:NONCE:<nonce>`，仍可通过。
        const timestamp = Date.now()
        const raw = buildSignRaw({
          method: 'GET',
          routePath: '/',
          body: undefined,
          timestamp,
          nonce,
          ua: WALNUT_TEST_USER_AGENT,
        })
        const v1 = await api.unsigned('GET', url, undefined, {
          'X-Sign': computeSingleFactorSign(raw, api.handshakeAesKey),
          'X-Timestamp': String(timestamp),
          'X-Nonce': nonce,
        })
        expectOk(v1, 'v1 same nonce isolated from v2 namespace')
      })

      it('v2 X-Sign-Ticket 原值进入 canonical：带票签名后改票 → 40112', async () => {
        const url = api.apiPath('/')
        const ticketId = 'st_unit_v2_ticket_1'
        expectOk(
          await api.unsigned('GET', url, undefined, v2Headers({ ticketId })),
          'v2 request with ticketId bound in canonical',
        )
        const tampered = await api.unsigned('GET', url, undefined, {
          ...v2Headers({ ticketId }),
          'X-Sign-Ticket': 'st_other_ticket',
        })
        expect(bodyOf(tampered).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )
      })
    })
  })

  // ============================================================
  // 1. ticket cookie ≠ 缓存（40112）与「缺 s: 前缀被丢弃」的机制对照
  // ============================================================
  describe('Sign guard：SIGN_TICKET cookie 与缓存失配', () => {
    it('签名合法但内容不同 ⇒ 40112，且不触发续签 Set-Cookie（失配在快速路径直接抛）', async () => {
      const cachedTicket = await cache.get<string>(ticketKey(api.deviceId))
      expect(cachedTicket).toBeTruthy()

      // 合法签名 + 服务端从未见过的 ticket —— 只有 helper 能造出这种 cookie。
      // 不带 s: 前缀的版本会被 cookie-parser 整条丢弃，走的是下一条的续签路径。
      const foreign = signCookieValue(cookieSecret, randomBytes(16).toString('base64url'))
      expect(unsignCookieValue(foreign)).not.toBe(cachedTicket)

      const saved = api.getCookie(WalnutAdminConstCookieKeys.SIGN_TICKET)!
      api.setCookie(WalnutAdminConstCookieKeys.SIGN_TICKET, foreign)
      try {
        const res = await api.anon('GET', api.apiPath('/'))
        expect(bodyOf(res).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )
        // 副作用：失配在「缓存存在」的快速路径里直接抛出，续签那两行一行都没跑 ⇒ 没有 ticket 的 Set-Cookie
        expect(cookieValueFromResponse(res, WalnutAdminConstCookieKeys.SIGN_TICKET)).toBeUndefined()
        // 缓存没被写坏
        expect(await cache.get<string>(ticketKey(api.deviceId))).toBe(cachedTicket)
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.SIGN_TICKET, saved)
      }
    })

    it('对照：同值但**不带 s: 前缀** ⇒ 被 signedCookies 整条丢弃 ⇒ 走「缺失」续签（20000 + Set-Cookie）', async () => {
      const cachedTicket = await cache.get<string>(ticketKey(api.deviceId))
      expect(cachedTicket).toBeTruthy()

      const saved = api.getCookie(WalnutAdminConstCookieKeys.SIGN_TICKET)!
      api.setCookie(WalnutAdminConstCookieKeys.SIGN_TICKET, cachedTicket!)
      try {
        const res = await api.anon('GET', api.apiPath('/'))
        // 值本身是对的，但形态不是 s:<value>.<hmac> ⇒ cookie-parser 的 signedCookies 里根本没有这个键
        // ⇒ guard 视同「缺失」⇒ 续签（与上一条的 40112 形成机制对照：缺 ≠ 错）
        expectOk(res, 'unsigned ticket treated as missing')

        const renewed = cookieValueFromResponse(res, WalnutAdminConstCookieKeys.SIGN_TICKET)
        expect(renewed).toBeTruthy()
        expect(unsignCookieValue(renewed!)).toBe(cachedTicket)
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.SIGN_TICKET, saved)
      }
    })
  })

  // ============================================================
  // 2. 40113：握手态 aesKey 被删（既有只有 mock 单测）
  // ============================================================
  describe('Sign guard：aesKey 握手态缺失（40113）', () => {
    it('删掉 aesKey 缓存、ticket 仍合法 ⇒ 40113 ExpiredSignature（不是 40112，也不是 40012）', async () => {
      // 正对照：同一请求在握手态完整时是 20000（也顺手把 apiB 的 CAP 缓存落位）
      expectOk(await apiB.anon('GET', apiB.apiPath('/')), 'apiB handshake intact')

      // 只删 aesKey，RSA 公钥留在缓存里 —— 「签名过期」与「握手根本没做过」（40012）是两种语义
      await cache.del(aesKeyKey(apiB.deviceId))
      expect(await cache.get<string>(aesKeyKey(apiB.deviceId))).toBeNull()
      expect(await cache.get<string>(rsaKeyKey(apiB.deviceId))).toBeTruthy()

      const res = await apiB.anon('GET', apiB.apiPath('/'))
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE)

      // 副作用 ①：guard 在 ticket 校验/续签之后、取 aesKey 这一步才抛 40113
      // —— 证明 40113 出在 aesKey 这一步，不是更靠前的 ticket/时间戳/nonce
      expect(cookieValueFromResponse(res, WalnutAdminConstCookieKeys.SIGN_TICKET)).toBeTruthy()
      // 副作用 ②：缺失的 aesKey 不会被这次请求补回来（只有 POST /security/sign/aes-key 能写）
      expect(await cache.get<string>(aesKeyKey(apiB.deviceId))).toBeNull()
      // 副作用 ③（SEC-5）：40113 出在验签之前 → 本次请求的 v2 nonce 未被写入（旧实现先记后验会烧掉）。
      const failedSign = apiB.lastSignHeaders
      const failedKid = failedSign['X-Sign']!.split('.')[1]!
      expect(
        await api.hasWalnutCacheKey(
          `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V2:${failedKid}:${failedSign['X-Nonce']!}`,
        ),
        'SEC-5: aesKey-missing 40113 must not consume the v2 nonce',
      ).toBe(false)
    })
  })

  // ============================================================
  // 2b. SEC-5：无效签名不写 nonce（真实 Redis；v1 双读语义）
  // ============================================================
  describe('SEC-5：无效签名不写 nonce（真实 Redis）', () => {
    it('v1 签名错误 → 40112，且 nonce 键不存在（未被烧掉）', async () => {
      const nonce = generateNonce()
      const timestamp = Date.now()
      const raw = buildSignRaw({
        method: 'GET',
        routePath: '/',
        body: undefined,
        timestamp,
        nonce,
        ua: WALNUT_TEST_USER_AGENT,
      })
      const res = await api.unsigned('GET', api.apiPath('/'), undefined, {
        'X-Sign': computeSingleFactorSign(raw, 'not-the-handshake-aes-key'),
        'X-Timestamp': String(timestamp),
        'X-Nonce': nonce,
      })
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
      expect(
        await cache.get<string>(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:${nonce}`),
      ).toBeNull()
    })
  })

  // ============================================================
  // 3. ticket 过期 ⇒ 重签（既有只覆盖「缺 cookie + 清缓存」）
  // ============================================================
  describe('Sign guard：SIGN_TICKET 过期后的重签', () => {
    it('ticket 缓存消失（模拟 TTL 到期）⇒ 重签新 ticket（缓存与 cookie 同步），第二次请求 20000', async () => {
      const oldCookie = api.getCookie(WalnutAdminConstCookieKeys.SIGN_TICKET)!
      const oldTicket = await cache.get<string>(ticketKey(api.deviceId))
      expect(oldTicket).toBeTruthy()

      await cache.del(ticketKey(api.deviceId))
      expect(await cache.get<string>(ticketKey(api.deviceId))).toBeNull()

      const first = await api.anon('GET', api.apiPath('/'))
      expectOk(first, 'request after ticket expiry')

      const renewedRaw = cookieValueFromResponse(first, WalnutAdminConstCookieKeys.SIGN_TICKET)
      expect(renewedRaw).toBeTruthy()
      const renewed = unsignCookieValue(renewedRaw!)!
      expect(renewed).not.toBe(oldTicket)
      // 副作用：缓存里落的就是新签发的值（cookie 与缓存同源，不是各写各的）
      expect(await cache.get<string>(ticketKey(api.deviceId))).toBe(renewed)
      // 旧 cookie 确实换掉了（jar 已捕获 Set-Cookie 的新值）
      expect(unsignCookieValue(oldCookie)).not.toBe(renewed)
      expect(unsignCookieValue(api.getCookie(WalnutAdminConstCookieKeys.SIGN_TICKET)!)).toBe(
        renewed,
      )

      // 续签后可继续用：第二次请求（jar 里的新 ticket）20000
      expectOk(await api.anon('GET', api.apiPath('/')), 'second request with renewed ticket')
    })
  })

  // ============================================================
  // 4. 时间窗两侧边界（既有只有 -6min 单侧）
  // ============================================================
  describe('Sign guard：X-Timestamp 5min 容差两侧边界', () => {
    it('+4m59s（窗口内）⇒ 20000', async () => {
      const future = Date.now() + TIMESTAMP_INSIDE_MS
      const res = await api.unsigned(
        'GET',
        api.apiPath('/'),
        undefined,
        signHeaders({ url: api.apiPath('/'), timestamp: future }),
      )
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    })

    it('-5m01s（窗口外）⇒ 40112，且时间戳校验先于 nonce 记录（该 nonce 未被消费）', async () => {
      const past = Date.now() - TIMESTAMP_OUTSIDE_MS
      const nonce = generateNonce()
      const res = await api.unsigned(
        'GET',
        api.apiPath('/'),
        undefined,
        signHeaders({ url: api.apiPath('/'), timestamp: past, nonce }),
      )
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
      // 副作用：nonce 未被落库（validateTimestamp 在验签/nonce 记录之前）
      expect(
        await cache.get<string>(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:${nonce}`),
      ).toBeNull()
    })
  })

  // ============================================================
  // 5. B5 旧形态 64hex DEVICE_ID：两种拒绝原因可分
  // ============================================================
  describe('B5：旧形态 64hex DEVICE_ID（Device guard 40605 vs 签名缺失 40112）', () => {
    it('helper 签的合法签名 + 64hex ⇒ Device guard 40605，且该 id 不落任何设备行', async () => {
      const saved = api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)!
      api.setCookie(
        WalnutAdminConstCookieKeys.DEVICE_ID,
        signCookieValue(cookieSecret, B5_LEGACY_DEVICE_ID),
      )
      try {
        // Device guard 是第 3 位（IP → Security → Device），先于 Risk/CAP/JWT ⇒ 直接 40605
        const res = await api.anon('GET', api.apiPath('/system/user/lock/read'))
        expect(bodyOf(res).code).toBe(
          WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
        )
        // 副作用：形态判据在**进任何身份逻辑之前**就拒掉，库里不会多出一行「旧形态设备」
        const rows: Array<{ id: string }> = await api.pgDataSource.query(
          'SELECT id FROM sys_device WHERE device_id = $1',
          [B5_LEGACY_DEVICE_ID],
        )
        expect(rows).toHaveLength(0)
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, saved)
      }
    })

    it('同一枚 64hex + 合法签名，在 DeviceFree 的 / 上 ⇒ 40012（值被当成设备 id 用 ⇒ 查握手缓存），证明它没被 cookie 层丢弃', async () => {
      // CAP 的验证缓存键掺 deviceId，换 id 必 miss ⇒ CAP 会抢在 Sign 前面 40117，测不到 Sign。
      // 这里按 AppTechCacheCapService 的真实键格式给这台「假设备」预写一条已验收态
      // （与 guard-matrix 预写 risk location 缓存同一手法：走生产同一缓存通道，不 mock guard）。
      const capToken = unsignCookieValue(api.getCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)!)!
      // 旧形态 64hex 不是合法设备 id ⇒ guard 解析为 undefined，CAP 缓存落在显式
      // `no-device` 分区（见 AppTechCacheCapService.resolveDevicePartition）。
      await cache.set(capKey('no-device', capToken), true, {
        t: WalnutAdminConstAppCacheType.AUTH,
        ttl: 60,
      })

      const saved = api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)!
      api.setCookie(
        WalnutAdminConstCookieKeys.DEVICE_ID,
        signCookieValue(cookieSecret, B5_LEGACY_DEVICE_ID),
      )
      try {
        // / 是 DeviceFree（不进 Device guard）但**不** SignFree ⇒ 请求会走到 Sign guard：
        // 签名合法 ⇒ signedCookies 里拿到的是那串 64hex 字符串 ⇒ 取 RSA 公钥缓存 miss ⇒ 40012。
        // 若签名不合法（或没带 s: 前缀），sign guard 拿到的是 false/undefined，第 3 步就 40112。
        const res = await api.unsigned(
          'GET',
          api.apiPath('/'),
          undefined,
          signHeaders({ url: api.apiPath('/') }),
        )
        expect(bodyOf(res).code).toBe(
          WalnutAdminConstAppResponseCode.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND,
        )
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, saved)
      }
    })

    it('对照：同一枚 64hex 但**不带签名** ⇒ 从 signedCookies 整条消失 ⇒ Sign guard 视同缺 DEVICE_ID ⇒ 40112', async () => {
      const saved = api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)!
      api.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, B5_LEGACY_DEVICE_ID)
      try {
        const res = await api.unsigned(
          'GET',
          api.apiPath('/'),
          undefined,
          signHeaders({ url: api.apiPath('/') }),
        )
        // 没有 s: 前缀的值 cookie-parser 不收录进 signedCookies ⇒ extractRequestMetadata 判「缺 deviceId」
        // ⇒ 40112。与上一条的 40012 一起，「签名合法但内容非法」与「签名坏→缺失」两条路径可分。
        expect(bodyOf(res).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, saved)
      }
    })
  })

  // ============================================================
  // 6. APP_COOKIE_SECRET 轮换后的自愈：坏签名 = 缺失（不是失配）
  // ============================================================
  describe('Sign guard：SIGN_TICKET 坏签名（APP_COOKIE_SECRET 轮换）⇒ 重签自愈', () => {
    it('s: 前缀 + 坏 HMAC（模拟轮换后的旧 cookie）⇒ 20000 + Set-Cookie 重签，不是 40112', async () => {
      const cachedTicket = await cache.get<string>(ticketKey(api.deviceId))
      expect(typeof cachedTicket).toBe('string')
      expect(cachedTicket).toBeTruthy()

      // 值就是缓存里那枚合法 ticket，只是用**换过的 secret** 签的 —— APP_COOKIE_SECRET 轮换后旧客户端手里的 cookie 正是这个形态。cookie-parser 验签失败 ⇒ signedCookies 里是 false
      // （不是 undefined）。裸 getWalnutAdminCookie 取到 false ⇒ isNil(false) === false ⇒ 进
      // 「与缓存不符」分支（本意 40112，实际先在该分支的 secretDigest(false) 炸成 50000），而缓存里 ticket 还在 ⇒ 重签腿永远走不到 ⇒ 只能人工清 cookie。这条断言的就是「现在能自愈」。
      const rotated = signCookieValue(`${cookieSecret}-rotated`, cachedTicket!)
      expect(unsignCookieValue(rotated)).toBe(cachedTicket)

      const saved = api.getCookie(WalnutAdminConstCookieKeys.SIGN_TICKET)!
      api.setCookie(WalnutAdminConstCookieKeys.SIGN_TICKET, rotated)
      try {
        const res = await api.anon('GET', api.apiPath('/'))
        expectOk(res, 'bad-signature ticket treated as missing ⇒ re-sign')

        // 自愈的判据不是「这次没报错」，而是服务端真发了一枚**能验签**的 cookie（值 = 缓存里那枚）
        const renewed = cookieValueFromResponse(res, WalnutAdminConstCookieKeys.SIGN_TICKET)
        expect(renewed).toBeTruthy()
        expect(unsignCookieValue(renewed!)).toBe(cachedTicket)
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.SIGN_TICKET, saved)
      }
    })

    it('正对照：签名合法但值与缓存不符 ⇒ 仍 40112 且无 Set-Cookie（失配语义不被自愈削弱）', async () => {
      const cachedTicket = await cache.get<string>(ticketKey(api.deviceId))
      expect(cachedTicket).toBeTruthy()

      // 与上一条的差别只有一处：HMAC 是**真 secret** 签的 ⇒ cookie-parser 解得出字符串 ⇒
      // guard 拿到的不是「缺失」而是「另一个值」，必须按失配拒绝（否则坏签名自愈会顺手放行伪造值）。
      const foreign = signCookieValue(cookieSecret, randomBytes(16).toString('base64url'))
      expect(unsignCookieValue(foreign)).not.toBe(cachedTicket)

      const saved = api.getCookie(WalnutAdminConstCookieKeys.SIGN_TICKET)!
      api.setCookie(WalnutAdminConstCookieKeys.SIGN_TICKET, foreign)
      try {
        const res = await api.anon('GET', api.apiPath('/'))
        expect(bodyOf(res).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )
        // 失配在「缓存存在」的快速路径里直接抛 ⇒ 没有重签的 Set-Cookie
        expect(cookieValueFromResponse(res, WalnutAdminConstCookieKeys.SIGN_TICKET)).toBeUndefined()
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.SIGN_TICKET, saved)
      }
    })
  })
})
