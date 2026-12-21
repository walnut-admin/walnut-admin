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
import {
  buildPreAuthKeyPopRaw,
  buildSessionKeyPopRaw,
  buildSignV3PreRequestHeaders,
  buildSignV3RequestHeaders,
  generateNonce,
  prepareSignV3PreRequest,
  prepareSignV3Request,
} from '@walnut/sign-sdk/protocol'
import { MINIAPP_SIGN_UA, stripApiPrefix } from '@walnut/utils/sign-raw'
import supertest from 'supertest'

import type { TestSessionKeyRegistration, WalnutTestP256Key } from './sign-handshake'
import { getWalnutPgAdminDataSource } from '../../integration/helpers/create-integration-app'
import { challengeIdOf, issueSensitiveTicketFromChallenge } from './sensitive-ticket'
import {
  decryptAesKeyEnvelope,
  decryptSignInitialChallenge,
  generateClientRsaKeyPair,
  generateTestP256Key,
  signTestP256,
  solveCapChallenge,
  WALNUT_TEST_USER_AGENT,
} from './sign-handshake'

/**
 * API 级测试的 supertest 客户端封装：`create()` 自动完成「设备登记 → CAP → 签名握手（RSA + pre-auth pk1）」引导，
 * 此后每个请求按**请求签 v3-only**规则现签：未登录 / MFA-pending → `v3-pre`（设备级 `pk1-`）；
 * 已登录 → `v3`（`sk1-`，首次懒登记 `/auth/session-key/{challenge,register}`；`seedMfaVerifiedCache` 后会重置登记）。
 * 手工 cookie jar 在请求间回传服务端签发的签名 cookie（DEVICE_ID / CAPJS_TOKEN / RT_JTI）。
 * 双形态：
 * `anon(...)`：无 Authorization，v3-pre 签名（opaque 登录、公开冒烟）；
 * `root(...)`：带 `setAuth()` 注入的 AT（Authorization: Bearer）+ v3 签名（MFA-pending 时回退 v3-pre）。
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
  /**
   * 本请求签名用的 AT 快照（root() 传入）。省略 = 用当前 this.auth（anon() 等沿用旧口径）。
   * 快照避免 `await ensureSessionKey()` 期间并发 `setAuth()` 把签名因子与 Authorization 撕开。
   */
  authToken?: string
}

export class WalnutApiClient {
  private readonly cookies = new Map<string, string>()
  private readonly rsaPrivateKey: string
  private auth: WalnutAuthTokens | null = null

  /** 设备级 pre-auth P-256（v3-pre，未登录 / MFA-pending）。create() 时登记进 preAuthKey 记录。 */
  private preAuthKey: WalnutTestP256Key = generateTestP256Key('preauth')
  /** sid → 已登记会话 P-256 key（v3）；每个客户端一份。 */
  private readonly sessionKeys = new Map<string, WalnutTestP256Key>()
  /**
   * sid → 在途 lazy 登记（challenge → register）Promise。**并发 root() 必须单飞**：
   * v3 登记是「一次性」的（第二个不同 kid 的 register 会被判 already_registered），
   * 并发各自登记时失败方回退 v3-pre → 40126 preauth_envelope_invalid。
   * 失败后从表里移除（MFA 完成后可重新登记）；成功由 `sessionKeys` 长期缓存。
   */
  private readonly sessionKeyInflight = new Map<string, Promise<WalnutTestP256Key | null>>()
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
      body: {
        rsaPubKey: publicKeyPem,
        force: false,
        preAuthKey: {
          kid: client.preAuthKey.kid,
          alg: 'ES256',
          publicKey: client.preAuthKey.spki,
        },
      },
    })
    expectOk(signChallengeRes, 'sign challenge')
    const challengeData = bodyOf<{
      challengeId: string
      challenge: string
      issuedAt?: number
      expiresAt: number
    }>(signChallengeRes).data
    const initialNonce = decryptSignInitialChallenge(privateKeyPem, challengeData.challenge)
    const preAuthPopRaw = buildPreAuthKeyPopRaw({
      purpose: 'register',
      deviceId: client._deviceId,
      kid: client.preAuthKey.kid,
      alg: 'ES256',
      spkiSha256Hex: client.preAuthKey.fp,
      challengeId: challengeData.challengeId,
      nonce: initialNonce,
      issuedAt: challengeData.issuedAt ?? challengeData.expiresAt - 120_000,
      expiresAt: challengeData.expiresAt,
    })

    const initialRes = await client.execute({
      method: 'POST',
      url: client.apiPath('/security/sign/initial'),
      body: {
        rsaPubKey: publicKeyPem,
        force: false,
        challengeId: challengeData.challengeId,
        nonce: initialNonce,
        preAuthKey: {
          kid: client.preAuthKey.kid,
          alg: 'ES256',
          publicKey: client.preAuthKey.spki,
          signature: signTestP256(client.preAuthKey, preAuthPopRaw),
        },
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
   * 测试钩子：手工登记 / 替换设备级 pk1 后，让客户端用同一把 key 签 v3-pre（preauth API spec 用）。
   * 生产客户端不存在此路径（pk1 由 preAuthKey store 统一管理）。
   */
  setTestPreAuthKey(key: WalnutTestP256Key): void {
    this.preAuthKey = key
  }

  /** 测试用：当前客户端登记 / 使用的设备级 pk1（手工构造 v3-pre 正反向请求头）。 */
  getTestPreAuthKey(): WalnutTestP256Key {
    return this.preAuthKey
  }

  /**
   * 测试用：为任意一个已登录 AT 走真实 `challenge → PoP → register` 登记 sk1，
   * 返回 `{ key, sid, userId }` 供 `buildSignV3TestHeaders` 手工组 v3 头（原生 raw 通道的
   * spec 用；平时 `root()/anon()` 内的懒登记不暴露）。登记被拒（如 MFA-pending）→ null。
   */
  async ensureTestSessionKey(accessToken: string): Promise<TestSessionKeyRegistration | null> {
    const key = await this.ensureSessionKey(accessToken)
    if (key === null) return null
    const decoded = this.decodeAuth(accessToken)
    if (decoded === null) return null
    return { key, sid: decoded.sid, userId: decoded.userId }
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
    const auth = this.auth
    if (auth === null) {
      throw new Error('[api-client] root() requires setAuth() first')
    }
    return this.execute({
      method,
      url,
      body,
      sign: true,
      authToken: auth.accessToken,
      headers: { Authorization: `Bearer ${auth.accessToken}`, ...extraHeaders },
    })
  }

  /** 匿名请求（单因子签名，无 Authorization） */
  async anon(method: WalnutHttpMethod, url: string, body?: unknown): Promise<SuperTestResponse> {
    return this.execute({ method, url, body, sign: true })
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

  private headerValue(headers: Record<string, string>, name: string): string | undefined {
    const lower = name.toLowerCase()
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === lower) return value
    }
    return undefined
  }

  private decodeAuth(token: string): { sid: string; userId: string } | null {
    try {
      const payload = JSON.parse(
        Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
      ) as { sid?: unknown; userId?: unknown }
      const sid = typeof payload.sid === 'string' ? payload.sid.toLowerCase() : ''
      if (!/^[0-9a-f]{32}$/.test(sid)) return null
      return { sid, userId: typeof payload.userId === 'string' ? payload.userId : '' }
    } catch {
      return null
    }
  }

  /**
   * 懒登记当前会话的 `sk1`（真实调用 challenge → PoP → register；两者 SignFree）。
   * 返回 null：无会话 sid / MFA-pending（40114/40115）/ 其它登记失败 → 调用方按 v3-pre 尝试。
   * 同 sid 的并发调用单飞（共用同一在途 Promise）；失败不缓存，下一次可重试。
   */
  private async ensureSessionKey(token: string): Promise<WalnutTestP256Key | null> {
    const decoded = this.decodeAuth(token)
    if (decoded === null) return null
    const cached = this.sessionKeys.get(decoded.sid)
    if (cached !== undefined) return cached
    const inflight = this.sessionKeyInflight.get(decoded.sid)
    if (inflight !== undefined) return inflight

    const registration = this.registerSessionKey(token, decoded)
      .catch(() => null)
      .finally(() => {
        if (this.sessionKeyInflight.get(decoded.sid) === registration) {
          this.sessionKeyInflight.delete(decoded.sid)
        }
      })
    this.sessionKeyInflight.set(decoded.sid, registration)
    return registration
  }

  /** `ensureSessionKey` 的真实登记腿（每个 sid 同时只跑一份，见 `sessionKeyInflight`）。 */
  private async registerSessionKey(
    token: string,
    decoded: { sid: string; userId: string },
  ): Promise<WalnutTestP256Key | null> {
    const key = generateTestP256Key('session')
    // native AT（ct=miniapp/mobile-app）的设备身份只认 x-device-id header（且须与 AT 绑定设备
    // 一致）；浏览器 AT 只认 DEVICE_ID cookie（多余 header 被忽略）。两条通道都带上。
    const authHeaders = { Authorization: `Bearer ${token}`, 'x-device-id': this.deviceId }
    let challengeData: {
      challengeId: string
      challenge: string
      issuedAt: number
      expiresAt: number
    }
    try {
      const challengeRes = await this.execute({
        method: 'POST',
        url: this.apiPath('/auth/session-key/challenge'),
        body: { purpose: 'register' },
        sign: false,
        headers: authHeaders,
      })
      const body = challengeRes.body as {
        code?: number
        data?: { challengeId: string; challenge: string; issuedAt: number; expiresAt: number }
      }
      if (body.code !== 20000 || body.data === undefined) return null
      challengeData = body.data
    } catch {
      return null
    }

    const popRaw = buildSessionKeyPopRaw({
      purpose: 'register',
      sid: decoded.sid,
      userId: decoded.userId,
      deviceId: this.deviceId,
      kid: key.kid,
      alg: 'ES256',
      spkiSha256Hex: key.fp,
      previousKid: '',
      challengeId: challengeData.challengeId,
      challenge: challengeData.challenge,
      issuedAt: challengeData.issuedAt,
      expiresAt: challengeData.expiresAt,
    })
    try {
      const registerRes = await this.execute({
        method: 'POST',
        url: this.apiPath('/auth/session-key/register'),
        body: {
          challengeId: challengeData.challengeId,
          kid: key.kid,
          alg: 'ES256',
          publicKey: key.spki,
          signature: signTestP256(key, popRaw),
        },
        sign: false,
        headers: authHeaders,
      })
      const body = registerRes.body as { code?: number }
      if (body.code !== 20000) return null
      this.sessionKeys.set(decoded.sid, key)
      return key
    } catch {
      return null
    }
  }

  /**
   * 请求签（v3-only）：
   * - 已登录且能拿到 sk1 → v3（`X-Sign-Version: 3` + `v3.<sk1-kid>.<sig>`，canonical 含 sid）；
   * - 未登录 / MFA-pending / 尚无 sk1 → v3-pre（`pk1-`）；
   * - 无 v2 路径。ticket 由调用方 headers 带入并进 canonical。
   */
  private async buildSignedHeaders(input: {
    method: string
    url: string
    body?: unknown
    headers: Record<string, string>
    ua: string
    /** 本请求的 AT 快照（root() 传入）；null = 匿名 v3-pre。 */
    authToken: string | null
  }): Promise<Record<string, string>> {
    const path = stripApiPrefix(input.url, this.apiPrefix, this.apiVersion) || '/'
    const ticketId = this.headerValue(input.headers, 'x-sign-ticket')
    const wireBody =
      input.body === undefined || input.body === null || input.body === ''
        ? undefined
        : typeof input.body === 'string'
          ? input.body
          : JSON.stringify(input.body)
    const requestBase = {
      method: input.method,
      path,
      ...(wireBody === undefined ? {} : { wireBody }),
      ...(ticketId === undefined ? {} : { headers: { 'X-Sign-Ticket': ticketId } }),
    }
    const timestamp = Date.now()
    const nonce = generateNonce()

    // SignFree 的会话 key 端点：不签（服务端 Sign 守卫跳过），也不在这里懒登记 sk1 ——
    // /auth/session-key/* 生命周期 spec 会自己管理 challenge/register/rotate/revoke。
    if (
      path === '/auth/session-key/challenge' ||
      path === '/auth/session-key/register' ||
      path === '/auth/session-key/status'
    ) {
      return {}
    }

    const authToken = input.authToken
    if (authToken !== null) {
      const decoded = this.decodeAuth(authToken)
      const key = await this.ensureSessionKey(authToken)
      if (decoded !== null && key !== null) {
        const prepared = prepareSignV3Request(
          requestBase,
          { timestamp, nonce, kid: key.kid, sid: decoded.sid },
          input.ua,
        )
        return {
          ...buildSignV3RequestHeaders(prepared, signTestP256(key, prepared.raw)),
          ...(ticketId === undefined ? {} : { 'X-Sign-Ticket': ticketId }),
        }
      }
    }

    const prepared = prepareSignV3PreRequest(
      requestBase,
      { timestamp, nonce, kid: this.preAuthKey.kid, deviceId: this.deviceId },
      input.ua,
    )
    return {
      ...buildSignV3PreRequestHeaders(prepared, signTestP256(this.preAuthKey, prepared.raw)),
      ...(ticketId === undefined ? {} : { 'X-Sign-Ticket': ticketId }),
    }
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
      const authToken =
        opts.authToken !== undefined ? opts.authToken : (this.auth?.accessToken ?? null)
      // 已认证 native 载体：v3 的 deviceId 来自 AT 绑定的 x-device-id header（不参与 canonical）。
      const declaredNative = signingUa === MINIAPP_SIGN_UA
      if (
        declaredNative &&
        authToken !== null &&
        this.headerValue(headers, 'x-device-id') === undefined
      ) {
        headers['x-device-id'] = this.deviceId
      }
      const signed = await this.buildSignedHeaders({
        method: opts.method,
        url: opts.url,
        ...(opts.body === undefined ? {} : { body: opts.body }),
        headers,
        ua: signingUa,
        authToken,
      })
      Object.assign(headers, signed)
      this._lastSignHeaders = { ...signed }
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
