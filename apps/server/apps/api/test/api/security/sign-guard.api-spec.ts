import type { NestExpressApplication } from '@nestjs/platform-express'
import { createHash } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { SIGN_V2_EPOCH_MS } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { createApiApp } from '../helpers/create-api-app'
import {
  buildSignV2TestHeaders,
  generateNonce,
  WALNUT_TEST_USER_AGENT,
} from '../helpers/sign-handshake'
import { signCookieValue, unsignCookieValue } from '../helpers/signed-cookie'

/**
 * A 路 · Sign 家族（v2 唯一回退版）真实 HTTP 全链：每条断言 `body.code` 精确值 + 真实副作用
 * （Redis 键 / Set-Cookie / PG 行）。
 * 覆盖：v2 匿名单因子 / 时间窗 40113 / kid epoch 白名单 / rawBody hash / query 原文 /
 * X-Sign-Ticket canonical / nonce 命名空间与并发 SET NX / 缺 aesKey 40113（SEC-5 不烧 nonce）/
 * B5 旧形态 64hex DEVICE_ID 的 DeviceGuard 40605 vs 40112 区分。
 * v1 验签、`SIGN_V2_MODE` dual/observe/off 双读、旧 `SIGN_TICKET` cookie 已删除：
 * 缺版本 / 未知版本拒与 v2 默认验收见 `sign-v2-required.api-spec.ts`。
 */

/** B5 之前的设备 id 形态：64 位小写 hex（旧客户端 cookie 里的值）。现在是「签名合法、内容非法」样本 */
const B5_LEGACY_DEVICE_ID = 'b5'.repeat(32)

describe('A 路 · Sign 家族：v2 真实 HTTP（时间窗 / kid / raw body / nonce / 40113 / B5 旧形态设备 id）', () => {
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
  let apiPrefix = ''
  let apiVersion: string | number = ''

  /** guard 侧的两个缓存键（与 AppTechCacheSignService / AppTechCacheRsaService 同口径） */
  const aesKeyKey = (deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${deviceId}`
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

  beforeAll(async () => {
    app = await createApiApp()

    api = await WalnutApiClient.create(app)
    apiB = await WalnutApiClient.create(app)
    cache = app.get(AppTechCacheService)

    configService = app.get(ConfigService)
    cookieSecret = configService.get<string>('app.cookie.secret')!
    apiPrefix = configService.get<string>('app.api.prefix')!
    apiVersion = configService.get<string>('app.api.version')!

    // 首个成功请求把本设备的 CAP 验证缓存（键 = deviceId + token 指纹）落到真 Redis ——
    // 之后走完整 guard 链的请求都靠它，不必每轮重解 PoW
    expectOk(await api.anon('GET', api.apiPath('/')), 'warm-up: CAP 验证缓存落位')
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

      // 两个客户端设备 + B5 假设备的全部 WALNUT_CACHE_* 键（aesKey / rsa / cap / device）
      await api.cleanupWalnutCacheKeys(...deviceIds)
    }

    await app?.close()
  })

  // ============================================================
  // 0. helper 自检：真 app 的 cookie 校验中间件必须收下 helper 签的值
  // ============================================================
  describe('signed-cookie helper 自检（真 cookie-parser 中间件）', () => {
    it('helper 签出的 DEVICE_ID 被服务端接受（解签名后与设备 id 逐字节相同）⇒ 20000', async () => {
      const rawDevice = api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)!
      expect(unsignCookieValue(rawDevice)).toBe(api.deviceId)

      const signed = signCookieValue(cookieSecret, api.deviceId)
      expect(unsignCookieValue(signed)).toBe(api.deviceId)

      api.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, signed)
      try {
        expectOk(await api.anon('GET', api.apiPath('/')), 'helper-signed device cookie accepted')
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, rawDevice)
      }
    })
  })

  // ============================================================
  // 1. v2 真实 HTTP：版本 / 时间窗 / kid / rawBody / nonce / ticket
  // ============================================================
  describe('Sign v2 真实 HTTP：版本 / 时间窗 / kid / raw body / nonce 命名空间', () => {
    it('v2 匿名单因子通过；旧 v1 裸 64hex（无版本头）→ 40112', async () => {
      expectOk(await api.anon('GET', api.apiPath('/')), 'v2 anon default helper')
      const legacy = await api.unsigned('GET', api.apiPath('/'), undefined, {
        'X-Sign': 'a'.repeat(64),
        'X-Timestamp': String(Date.now()),
        'X-Nonce': generateNonce(),
      })
      expect(bodyOf(legacy).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
      )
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

    it('v2 版本 / 形态不一致、未知版本（4+）、错 kid → 40112（无 v1 回退）；v3 在 off 下 → 40129', async () => {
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

      // 已退役的 v1 版本头：带 v2 信封也 40112（不再有 v1 解析器 / 回退）。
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
      expect(codes.filter((code) => code === WalnutAdminConstAppResponseCode.SUCCESS)).toHaveLength(
        1,
      )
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

    it('v2 nonce 命名空间：同 kid+nonce 重放 → 40112；Redis 键 / TTL 240s', async () => {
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

  // ============================================================
  // 2. 40113：握手态 aesKey 被删（既有只有 mock 单测）
  // ============================================================
  describe('Sign guard：aesKey 握手态缺失（40113）', () => {
    it('删掉 aesKey 缓存 ⇒ 40113 ExpiredSignature（不是 40112，也不是 40012）；SEC-5 nonce 不被烧掉', async () => {
      // 正对照：同一请求在握手态完整时是 20000（也顺手把 apiB 的 CAP 缓存落位）
      expectOk(await apiB.anon('GET', apiB.apiPath('/')), 'apiB handshake intact')

      // 只删 aesKey，RSA 公钥留在缓存里 —— 「签名过期」与「握手根本没做过」（40012）是两种语义
      await cache.del(aesKeyKey(apiB.deviceId))
      expect(await cache.get<string>(aesKeyKey(apiB.deviceId))).toBeNull()
      expect(await cache.get<string>(rsaKeyKey(apiB.deviceId))).toBeTruthy()

      const res = await apiB.anon('GET', apiB.apiPath('/'))
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE)

      // 副作用 ①：缺失的 aesKey 不会被这次请求补回来（只有 POST /security/sign/aes-key 能写）
      expect(await cache.get<string>(aesKeyKey(apiB.deviceId))).toBeNull()
      // 副作用 ②（SEC-5）：40113 出在验签之前 → 本次请求的 v2 nonce 未被写入（旧实现先记后验会烧掉）。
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
  // 2b. SEC-5：无效签名不写 nonce（真实 Redis）
  // ============================================================
  describe('SEC-5：无效签名不写 nonce（真实 Redis）', () => {
    it('v2 签名错误 → 40112，且 nonce 键不存在（未被烧掉）', async () => {
      const url = api.apiPath('/')
      const nonce = generateNonce()
      const headers = v2Headers({ nonce })
      const kid = headers['X-Sign']!.split('.')[1]!
      const tampered = `${'v2'}.${kid}.${'a'.repeat(64)}`

      const res = await api.unsigned('GET', url, undefined, {
        ...headers,
        'X-Sign': tampered,
      })
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
      expect(
        await api.hasWalnutCacheKey(
          `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V2:${kid}:${nonce}`,
        ),
      ).toBe(false)
    })
  })

  // ============================================================
  // 3. B5 旧形态 64hex DEVICE_ID：两种拒绝原因可分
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

    it('同一枚 64hex + 合法 v2 签名，在 DeviceFree 的 / 上 ⇒ 40012（值被当成设备 id 用 ⇒ 查握手缓存），证明它没被 cookie 层丢弃', async () => {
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
        const res = await api.unsigned('GET', api.apiPath('/'), undefined, v2Headers())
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
        const res = await api.unsigned('GET', api.apiPath('/'), undefined, v2Headers())
        // 没有 s: 前缀的值 cookie-parser 不收录进 signedCookies ⇒ 设备来源解析判「缺 deviceId」
        // ⇒ 40112。与上一条的 40012 一起，「签名合法但内容非法」与「签名坏→缺失」两条路径可分。
        expect(bodyOf(res).code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
        )
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, saved)
      }
    })
  })
})
