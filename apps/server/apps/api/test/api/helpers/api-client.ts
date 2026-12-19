import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Response as SuperTestResponse, Test } from 'supertest'
import type { DataSource } from 'typeorm'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import * as process from 'node:process'
import { ConfigService } from '@nestjs/config'
import { getDataSourceToken } from '@nestjs/typeorm'
import { AppTechCacheMfaService, AppTechRedisService } from '@walnut-server/cache'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import supertest from 'supertest'

import { getWalnutPgAdminDataSource } from '../../integration/helpers/create-integration-app'
import { challengeIdOf, issueSensitiveTicketFromChallenge } from './sensitive-ticket'
import {
  buildSignRaw,
  buildSignV2TestHeaders,
  computeDualFactorSign,
  computeSingleFactorSign,
  decryptAesKeyEnvelope,
  decryptSignInitialChallenge,
  deriveApiSignKey,
  generateClientRsaKeyPair,
  generateNonce,
  solveCapChallenge,
  WALNUT_TEST_USER_AGENT,
} from './sign-handshake'

/**
 * API 级测试的 supertest 客户端封装：`create()` 自动完成「设备登记 → CAP → 签名握手」真实三步引导，此后每个请求按 sign.guard 规则现算 HMAC（未登录单因子 / 已登录双因子），并用手工 cookie jar 在请求间回传服务端签发的签名 cookie（DEVICE_ID / SIGN_TICKET / CAPJS_TOKEN / RT_JTI —— 服务端 cookie 全部 signed，值里已带签名，原样回传即可）。
 * 双形态：
 * `anon(...)`：无 Authorization，单因子签名（opaque 登录、公开冒烟）；
 * `root(...)`：带 `setAuth()` 注入的 AT（Authorization: Bearer）+ 双因子签名。
 * `unsigned(...)` 保留一条不发签名头的通路（sign-free 引导端点与缺头负路径）。
 */
export interface WalnutAuthTokens {
  userId: string
  userName: string
  accessToken: string
  sessionKey: string
}

type WalnutHttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'

/**
 * 当前进程的缓存键前缀：生产默认 `WALNUT_CACHE`，集成测试由 globalSetup 设为
 * `WALNUT_CACHE_IT_<runId>`。helper 里的键匹配/断言都必须走这里，不能写死前缀。
 */
export function walnutCachePrefix(): string {
  const prefix = process.env.APP_CACHE_PREFIX?.trim()
  return prefix === undefined || prefix === '' ? 'WALNUT_CACHE' : prefix
}

/** 逻辑缓存键 → Redis 全量键（与 AppTechCacheService 的拼法一致） */
export function walnutCacheKey(key: string): string {
  const prefix = walnutCachePrefix()
  return key.startsWith(prefix) ? key : `${prefix}_${key}`
}

interface ExecuteOptions {
  method: WalnutHttpMethod
  /** 完整路径（含 `/{prefix}/v{version}` 前缀与 query 串） */
  url: string
  body?: unknown
  headers?: Record<string, string>
  /** false = 不发签名头；true = 按 auth 状态现算 HMAC */
  sign?: boolean
  /** 签名协议版本：默认 `v2`（新端全部 v2）；`v1` 仅用于双读 / 旧端兼容用例。 */
  signVersion?: 'v1' | 'v2'
}

export class WalnutApiClient {
  private readonly cookies = new Map<string, string>()
  private readonly rsaPrivateKey: string
  private auth: WalnutAuthTokens | null = null

  private aesKey = ''
  private hkdfInfo = ''
  private _deviceId = ''
  private _capToken = ''
  private _lastSignHeaders: Record<string, string> = {}
  /**
   * 测试夹具开关（默认关）：开启后，`execute` 收到 40119（带 meta.challengeId）时，
   * 自动为本次请求签发一张测试 ticket 并带 `X-Sign-Ticket` 重放**一次**。
   * 只用于不测试 step-up 流程的既有 spec；断言 40119 的用例不要开启（或临时关掉）。
   */
  private sensitiveAutoStepUp = false

  private constructor(
    private readonly app: NestExpressApplication,
    private readonly configService: ConfigService,
    readonly fingerprint: string,
    rsaPrivateKey: string,
  ) {
    this.rsaPrivateKey = rsaPrivateKey
  }

  get deviceId(): string {
    return this._deviceId
  }

  /** 握手期 redeem 得到的原始 CAP token（无 cookie jar 的原生客户端走 X-Cap-Token header 用） */
  get capToken(): string {
    return this._capToken
  }

  /**
   * 握手期提交给服务端的客户端 RSA 私钥（PEM）—— `EncryptResponse` 端点（如
   * `GET /auth/keys`、`GET /shared/ali/sts`）的响应加密字段用它走
   * `decryptAesKeyEnvelope` 还原明文（与 aes-key 握手第二步同一信封格式）。
   */
  get clientRsaPrivateKeyPem(): string {
    return this.rsaPrivateKey
  }

  private get apiPrefix(): string {
    return this.configService.get<string>('app.api.prefix')!
  }

  private get apiVersion(): string {
    return this.configService.get<string>('app.api.version')!
  }

  /** `/{prefix}/v{version}` 前缀拼接（与 create-api-app 的 apiPath 同口径） */
  apiPath(url: string): string {
    return `/${this.apiPrefix}/v${this.apiVersion}${url}`
  }

  /** 对照 sign.guard buildSignRaw 的路径规范化：去掉 API 前缀与版本 */
  private stripApiPrefix(url: string): string {
    return url.replace(new RegExp(`^/${this.apiPrefix}/v${this.apiVersion}`), '') || '/'
  }

  /**
   * 创建客户端并完成真实三步引导：
   * 1. `POST /system/device/initial`（sign-free）→ DEVICE_ID cookie + 设备缓存；
   * 2. CAP challenge → 本地 PoW 求解 → redeem → CAPJS_TOKEN cookie（后续非 free 端点的 CAP guard 硬校验依赖它 —— risk 有评估结果时缺 token 一律 40116/40117）；
   * 3. `POST /security/sign/initial` 提交客户端 RSA 公钥 → `POST /security/sign/aes-key` 拿被该公钥加密的 aesKey → 客户端私钥解密。此后签名可用。
   */
  static async create(app: NestExpressApplication): Promise<WalnutApiClient> {
    const configService = app.get(ConfigService)
    const fingerprint = randomUUID()
    const { publicKeyPem, privateKeyPem } = generateClientRsaKeyPair()

    const client = new WalnutApiClient(app, configService, fingerprint, privateKeyPem)

    // 1. 设备登记（deviceId 从响应体取 —— cookie 值带签名前缀不宜反解）
    const deviceRes = await client.execute({
      method: 'POST',
      url: client.apiPath('/system/device/initial'),
      body: {
        // `deviceName` 已从 wire 契约摘除（服务端生成），再发会被
        // whitelist + forbidNonWhitelisted 判成 40099。
        deviceInfo: {},
        hardwareInfo: {},
        sr: { height: 1080, width: 1920 },
        vp: { height: 900, width: 1600 },
        private: false,
      },
    })
    expectOk(deviceRes, 'device initial')
    client._deviceId = bodyOf<{ deviceId: string }>(deviceRes).data.deviceId

    // 2. CAP：challenge → 本地求解 → redeem（服务端种 CAPJS_TOKEN cookie）
    const challengeRes = await client.execute({
      method: 'POST',
      url: client.apiPath('/security/cap/challenge'),
    })
    // challenge 也是 FreeResponse（无统一响应壳），body 即 cap.js 的 { challenge, token, expires }
    const challengeBody = challengeRes.body as {
      challenge: { c: number; s: number; d: number }
      token: string
      expires: number
    }
    const solutions = solveCapChallenge(challengeBody.challenge, challengeBody.token)

    const redeemRes = await client.execute({
      method: 'POST',
      url: client.apiPath('/security/cap/redeem'),
      body: { token: challengeBody.token, solutions },
    })
    // redeem 是 FreeResponse（无统一响应壳），body 即 cap.js 的 { success, token?, expires? }
    const redeemBody = redeemRes.body as { success?: boolean; message?: string; token?: string }
    if (redeemBody.success !== true) {
      throw new Error(`[api-client] cap redeem failed: ${JSON.stringify(redeemBody)}`)
    }
    client._capToken = typeof redeemBody.token === 'string' ? redeemBody.token : ''

    // 3. 签名握手（R2 PoP）：challenge → 私钥解出 nonce → initial 带证明
    const signChallengeRes = await client.execute({
      method: 'POST',
      url: client.apiPath('/security/sign/challenge'),
      body: { rsaPubKey: publicKeyPem, force: false },
    })
    expectOk(signChallengeRes, 'sign challenge')
    const challengeData = bodyOf<{ challengeId: string; challenge: string }>(signChallengeRes).data

    const initialRes = await client.execute({
      method: 'POST',
      url: client.apiPath('/security/sign/initial'),
      body: {
        rsaPubKey: publicKeyPem,
        force: false,
        challengeId: challengeData.challengeId,
        nonce: decryptSignInitialChallenge(privateKeyPem, challengeData.challenge),
      },
    })
    expectOk(initialRes, 'sign initial')

    const aesKeyRes = await client.execute({
      method: 'POST',
      url: client.apiPath('/security/sign/aes-key'),
    })
    expectOk(aesKeyRes, 'sign aes-key')

    const aesKeyData = bodyOf<{ aesKey: string; hkdfInfo: string }>(aesKeyRes).data
    client.aesKey = decryptAesKeyEnvelope(privateKeyPem, aesKeyData.aesKey)
    client.hkdfInfo = aesKeyData.hkdfInfo

    // 测试夹具默认开启：既有 spec（不专门测试 40119）遇到 40119 时自动从 challenge 发一张
    // 测试 ticket 并带 `X-Sign-Ticket` 重放一次，避免每个碰高敏端点的 spec 都手工验证。
    // 专门测试 40119 / verify 的 spec 在创建 client 后显式 `enableSensitiveAutoStepUp(false)`。
    client.enableSensitiveAutoStepUp()

    return client
  }

  /** 注入/清除登录态（auth-login 助手在 HTTP 登录成功后调用） */
  setAuth(auth: WalnutAuthTokens | null): void {
    this.auth = auth
  }

  /**
   * 【F 段 guard 矩阵】直接操纵 cookie jar：种篡改值 / 删指定 cookie（负路径用）。
   * jar 里存的是服务端签发的 signed cookie 原值；种入篡改值后 cookie-parser 验签失败，
   * 服务端 `req.signedCookies[key]` 为 false —— 与「cookie 缺失」同形的检出通路。
   */
  setCookie(key: string, value: string): void {
    this.cookies.set(key, value)
  }

  /** 【F 段 guard 矩阵】从 jar 删除指定 cookie（负路径：缺 DEVICE_ID / CAPJS_TOKEN 等） */
  dropCookie(key: string): void {
    this.cookies.delete(key)
  }

  /** 【F 段 guard 矩阵】读 jar 当前值（删除/篡改前快照，用后还原） */
  getCookie(key: string): string | undefined {
    return this.cookies.get(key)
  }

  /** 【F 段 guard 矩阵】握手期协商的 aesKey（手工构造「故意错误/重放」签名时复用同一设备密钥） */
  get handshakeAesKey(): string {
    return this.aesKey
  }

  /** 握手响应返回的 HKDF info（`walnut-admin-api-sign-v1`；手工构造双因子签名时复用） */
  get handshakeHkdfInfo(): string {
    return this.hkdfInfo
  }

  getAuth(): WalnutAuthTokens | null {
    return this.auth
  }

  /**
   * 最近一次已签名请求实际发出的签名相关头（`X-Sign` / `X-Sign-Version` / `X-Timestamp` /
   * `X-Nonce` / `X-Sign-Ticket`）——只读快照（副本）。供响应签名 / ticket E2E 用例在
   * `root()` / `anon()` 之后用本次请求的 nonce 验 `X-Response-Sign`（不暴露密钥 / raw）。
   */
  get lastSignHeaders(): Readonly<Record<string, string>> {
    return { ...this._lastSignHeaders }
  }

  /** 测试夹具：自动完成 40119 → 测试 ticket → 重放（默认关；见字段注释）。 */
  enableSensitiveAutoStepUp(enabled = true): void {
    this.sensitiveAutoStepUp = enabled
  }

  /** 已登录请求（双因子签名 + Authorization）；extraHeaders 供 guard 矩阵定制请求头（如 XFF） */
  async root(
    method: WalnutHttpMethod,
    url: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<SuperTestResponse> {
    if (this.auth === null) {
      throw new Error('[api-client] root() requires setAuth() first')
    }
    return this.execute({
      method,
      url,
      body,
      sign: true,
      headers: { Authorization: `Bearer ${this.auth.accessToken}`, ...extraHeaders },
    })
  }

  /** 已登录 + **v1** 签名（仅双读 / 旧端兼容用例；新用例一律 `root()` = v2）。 */
  async rootV1(
    method: WalnutHttpMethod,
    url: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<SuperTestResponse> {
    if (this.auth === null) {
      throw new Error('[api-client] rootV1() requires setAuth() first')
    }
    return this.execute({
      method,
      url,
      body,
      sign: true,
      signVersion: 'v1',
      headers: { Authorization: `Bearer ${this.auth.accessToken}`, ...extraHeaders },
    })
  }

  /** 匿名请求（单因子签名，无 Authorization） */
  async anon(method: WalnutHttpMethod, url: string, body?: unknown): Promise<SuperTestResponse> {
    return this.execute({ method, url, body, sign: true })
  }

  /** 匿名 + **v1** 单因子签名（仅双读 / 回滚兼容用例；`anon()` 默认走 v2）。 */
  async anonV1(method: WalnutHttpMethod, url: string, body?: unknown): Promise<SuperTestResponse> {
    return this.execute({ method, url, body, sign: true, signVersion: 'v1' })
  }

  /**
   * 匿名请求 + 自定义头（单因子签名）。
   * 多端用例需要给登录链带 `x-client-type` / `x-refresh-token` 等声明头，而 `anon()` 不接受额外头（`root()` 又要求先有登录态）。签名原文只覆盖 method/path/body，额外头不参与 HMAC，因此与 `anon()` 的签名结果同源。
   */
  async anonWithHeaders(
    method: WalnutHttpMethod,
    url: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<SuperTestResponse> {
    return this.execute({ method, url, body, sign: true, headers: extraHeaders })
  }

  /** 原始请求：不签名（sign-free 引导端点与缺头负路径） */
  async unsigned(
    method: WalnutHttpMethod,
    url: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<SuperTestResponse> {
    return this.execute({ method, url, body, sign: false, headers })
  }

  /**
   * 给 MFA guard 种 **本会话** verified 缓存（服务真实缓存通道，fixture 手法同 B7c）。
   * 键按 `(userId, deviceId, sid)` 分键 —— sid 必须来自当前已注入的 AT（或显式传入的
   * accessToken）。没有 AT 时**直接抛错**：旧实现静默写空 sid 的键，guard 永远查不到，
   * 表现为难定位的 40115（跨 spec 回归的根因）。
   */
  async seedMfaVerifiedCache(userId: string, accessToken?: string): Promise<void> {
    const token = accessToken ?? this.auth?.accessToken

    if (token === undefined || token === '') {
      throw new Error(
        'seedMfaVerifiedCache requires a logged-in AT: call setAuth(tokens) before seeding ' +
          '(verified cache is keyed by userId + deviceId + sid)',
      )
    }

    const sid = String(
      (
        JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
          sid?: string
        }
      ).sid ?? '',
    )

    if (sid === '') {
      throw new Error(
        'seedMfaVerifiedCache requires an AT with sid (legacy sid-less AT cannot address the guard cache)',
      )
    }

    await this.app.get(AppTechCacheMfaService).setVerifiedCache(userId, this.deviceId, sid)
  }

  /** SCAN 清理本轮落到真实 Redis 的缓存键（按 seed 片段匹配，B7c 同款手法） */
  async cleanupWalnutCacheKeys(...fragments: string[]): Promise<void> {
    const redis = this.app.get(AppTechRedisService).getClient()
    for (const fragment of fragments) {
      const keys: string[] = []
      for await (const key of redis.scanIterator({
        MATCH: `${walnutCachePrefix()}_*${fragment}*`,
        COUNT: 200,
      })) {
        keys.push(...key)
      }
      if (keys.length > 0) {
        await redis.del(keys)
      }
    }
  }

  /**
   * 清掉无 seed 片段的固定缓存键（响应缓存装饰器跨轮共享，lang/locale/area spec 用）。
   * 入参是逻辑键（与 hasWalnutCacheKey 同口径）；AppTechCacheService 落 Redis 时统一加当前前缀（生产 `WALNUT_CACHE_`，测试 `WALNUT_CACHE_IT_<runId>_`），这里按同一前缀补，否则 DEL 是静默 no-op（B 段 area spec 抓出：层级缓存跨轮残留会让相邻 suite 的 feedback 拿到串台数据）。
   */
  async cleanupFixedCacheKeys(...keys: string[]): Promise<void> {
    if (keys.length === 0) {
      return
    }
    const redis = this.app.get(AppTechRedisService).getClient()
    await redis.del(keys.map((key) => walnutCacheKey(key)))
  }

  /** 断言用：当前前缀下的缓存键是否存在（响应缓存路径验证） */
  async hasWalnutCacheKey(key: string): Promise<boolean> {
    const redis = this.app.get(AppTechRedisService).getClient()
    const value = await redis.get(walnutCacheKey(key))
    return value !== null
  }

  /** 断言用：当前前缀下的缓存键剩余 TTL（秒；-1 永不过期 / -2 键不存在） */
  async getWalnutCacheTtl(key: string): Promise<number> {
    const redis = this.app.get(AppTechRedisService).getClient()
    return redis.ttl(walnutCacheKey(key))
  }

  /**
   * 测试 fixture / 清理用的 **管理通道** DataSource（DATABASE_PG_USER，天然绕 RLS）。
   * 运行时应用仍以 walnut_app 连接，RLS 在 HTTP 路径上正常生效；需要验证 RLS 的
   * 专项用例请直接用 `getWalnutPgDataSource(app)`。
   */
  get pgDataSource(): DataSource {
    return getWalnutPgAdminDataSource(this.app)
  }

  /**
   * 应用连接（walnut_app）—— 只给**豁免表** fixture 用（如 app_key 并发轮换的种子行，
   * 需要与应用事务走同一角色/可见性）；注册表 fixture 一律用 `pgDataSource`（管理通道）。
   */
  get appDataSource(): DataSource {
    return this.app.get<DataSource>(getDataSourceToken(WalnutPGConnectionName))
  }

  /**
   * 签名原文里的 UA：声明为 native 载体（miniapp / mobile-app）时按 sign.guard 固定用
   * `MINIAPP_SIGN_UA`（请求头里的真实 UA 不参与）；浏览器载体用请求实际 UA。
   * 旧实现一律用浏览器 UA 签 —— helper 只要发 `x-client-type: mobile-app` 且端点非 sign-free
   * 就必然 40112（cap-guard-header 两条用例因此腐化）。
   */
  private signingUaFor(headers: Record<string, string>): string {
    let declared: string | undefined
    let requestUa: string | undefined
    for (const [name, value] of Object.entries(headers)) {
      const lower = name.toLowerCase()
      if (lower === 'x-client-type') declared = value
      if (lower === 'user-agent') requestUa = value
    }
    if (declared === 'miniapp' || declared === 'mobile-app') return MINIAPP_SIGN_UA
    return requestUa === undefined || requestUa === '' ? WALNUT_TEST_USER_AGENT : requestUa
  }

  /** 核心执行器：签名头 + cookie jar + UA/fingerprint */
  private async execute(opts: ExecuteOptions): Promise<SuperTestResponse> {
    const headers: Record<string, string> = {
      'user-agent': WALNUT_TEST_USER_AGENT,
      'X-Fingerprint': this.fingerprint,
      ...opts.headers,
    }

    if (opts.sign) {
      if (this.aesKey === '') {
        throw new Error('[api-client] handshake incomplete: aesKey missing')
      }
      const signingUa = this.signingUaFor(headers)
      if ((opts.signVersion ?? 'v2') === 'v2') {
        const ticketEntry = Object.entries(headers).find(
          ([name]) => name.toLowerCase() === 'x-sign-ticket',
        )
        const signed = buildSignV2TestHeaders({
          method: opts.method,
          url: opts.url,
          body: opts.body,
          sessionKey: this.auth?.sessionKey ?? null,
          aesKey: this.aesKey,
          ...(ticketEntry === undefined ? {} : { ticketId: ticketEntry[1] }),
          ua: signingUa,
          apiPrefix: this.apiPrefix,
          apiVersion: this.apiVersion,
        })
        Object.assign(headers, signed.headers)
        this._lastSignHeaders = { ...signed.headers }
      } else {
        const timestamp = Date.now()
        const nonce = generateNonce()
        const raw = buildSignRaw({
          method: opts.method,
          routePath: this.stripApiPrefix(opts.url),
          body: opts.body,
          timestamp,
          nonce,
          ua: signingUa,
        })

        const sign =
          this.auth !== null
            ? computeDualFactorSign(
                raw,
                deriveApiSignKey(this.auth.sessionKey, this.aesKey, this.hkdfInfo),
              )
            : computeSingleFactorSign(raw, this.aesKey)

        headers['X-Sign'] = sign
        headers['X-Timestamp'] = String(timestamp)
        headers['X-Nonce'] = nonce
        this._lastSignHeaders = {
          'X-Sign': sign,
          'X-Timestamp': String(timestamp),
          'X-Nonce': nonce,
        }
      }
    }

    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
    }

    const base = supertest(this.app.getHttpServer())
    let test: Test
    switch (opts.method) {
      case 'GET':
        test = base.get(opts.url)
        break
      case 'POST':
        test = base.post(opts.url)
        break
      case 'PUT':
        test = base.put(opts.url)
        break
      case 'DELETE':
        test = base.delete(opts.url)
        break
      case 'PATCH':
        test = base.patch(opts.url)
        break
    }

    if (opts.body !== undefined) {
      test = test.send(opts.body as object)
    }
    for (const [key, value] of Object.entries(headers)) {
      test = test.set(key, value)
    }

    const res = await test
    this.captureCookies(res)

    // 测试夹具：仅当调用方未显式带 X-Sign-Ticket 时，自动完成「40119 → ticket → 重放一次」。
    // 生产客户端走 `@walnut/request` 的 StepUpPort（真实 verify 返回 ticket）。
    if (
      this.sensitiveAutoStepUp &&
      // 只有签名请求才能自动重放：raw/unsigned 的签名头是调用方预先算好的，原样重放会撞
      // nonce 重放（40112）且签名绑定旧 body；这类负路径由用例自己走 verify→ticket。
      opts.sign === true &&
      opts.headers?.['X-Sign-Ticket'] === undefined &&
      res.body !== null &&
      typeof res.body === 'object' &&
      (res.body as { code?: unknown }).code === 40119
    ) {
      const challengeId = challengeIdOf(res.body)
      if (challengeId !== null) {
        const ticket = await issueSensitiveTicketFromChallenge(this.app, challengeId)
        if (ticket !== null) {
          return this.execute({
            ...opts,
            headers: { ...(opts.headers ?? {}), 'X-Sign-Ticket': ticket },
          })
        }
      }
    }

    return res
  }

  /** 回写 cookie jar（signed cookie 值原样回传，cookie-parser 会在服务端验签） */
  private captureCookies(res: SuperTestResponse): void {
    const setCookies = res.headers['set-cookie'] as unknown as string[] | undefined
    if (!setCookies) {
      return
    }
    for (const raw of setCookies) {
      const [pair = ''] = raw.split(';')
      const eq = pair.indexOf('=')
      if (eq > 0) {
        this.cookies.set(pair.slice(0, eq), pair.slice(eq + 1))
      }
    }
  }
}

/** 统一响应壳 `{ code, data, msg?, requestId?, meta? }` 的类型化取值（supertest 的 body 是 any） */
export interface WalnutAdminResponseBody<T = Record<string, unknown>> {
  code: number
  data: T
  msg?: string
  requestId?: string
  /**
   * 成功响应也开始可能带 `meta`（`{ riskDegraded }` —— 风控不可用但端点不敏感时
   * 的降级留痕）。字段来自 `libs/utils/src/response.ts` 的响应壳，缺省不出现。
   */
  meta?: Record<string, unknown>
}

export function bodyOf<T = Record<string, unknown>>(
  res: SuperTestResponse,
): WalnutAdminResponseBody<T> {
  return res.body as WalnutAdminResponseBody<T>
}

/** 成功断言的小工具：body.code 必须是 20000（响应形态统一 HTTP 200 + 业务码） */
export function expectOk(res: SuperTestResponse, what: string): void {
  const body = bodyOf(res)
  if (body.code !== 20000) {
    throw new Error(`[api-client] ${what} failed: HTTP ${res.status} body=${JSON.stringify(body)}`)
  }
}
