/**
 * 协议客户端：**在 Node 里以真实协议访问后端**（设备登记 → CAP → 签名握手 → OPAQUE 登录 →
 * 双因子签名请求）。移植自 `apps/server/apps/api/test/api/helpers/{api-client,auth-login}.ts`，
 * 区别只有传输层：那边是 supertest 直打 Nest 实例，这里是 fetch 打**真实进程**（dist-stage）。
 *
 * 用途（本批）：
 * - stack.setup：把 admin 的 TOTP **真实绑定**（generate → bind → verify(trusted=true)）；
 * - 设备用例：root 经 **admin API** 封禁 / 锁定设备（PATCH /system/device/:id/ban|lock）；
 * - user-crud 冒烟：root 造/改/查/删用户（断言业务码与列表）。
 */
import type { DynamicEndpointData, HttpMethod } from './api-types.ts'
import type { ProtocolP256Key } from './sign-v3.ts'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import * as opaque from '@serenity-kit/opaque'
import { BACKEND_API_BASE, BACKEND_ORIGIN, readServerStageEnv } from '../../scripts/env.ts'
import { E2ePreconditionError } from '../../scripts/failure.ts'
import { uniqueLocalIp } from '../device-fixtures.ts'
import { freshTotpCode } from '../totp-step.ts'
import {
  AuthRoutes,
  RequestHeaders,
  SecurityRoutes,
  SystemEndpointRoutes,
  WalnutAdminConstAppResponseCode,
} from './contract.ts'
import {
  buildPreAuthRegisterPop,
  buildProtocolSignV3PreRequestHeaders,
  buildProtocolSignV3RequestHeaders,
  buildSessionRegisterPop,
  createProtocolP256Key,
  signProtocolP256,
} from './sign-v3.ts'
import {
  decryptSignInitialChallenge,
  encryptRequestEnvelope,
  generateClientRsaKeyPair,
  generateNonce,
  SIGN_USER_AGENT,
  solveCapChallenge,
} from './sign.ts'

export interface WalnutEnvelope<T = Record<string, unknown>> {
  code: number
  data: T
  msg?: string
  requestId?: string
  meta?: Record<string, unknown>
}

export interface WalnutAuthTokens {
  accessToken: string
  sessionKey: string
}

/**
 * 40119 `meta` 里与 step-up 相关的挑战描述符（server `assertSensitiveTicket` 下发）。
 * `availableMethods` / `challengeId` 都是服务端事实，客户端只读不改。
 */
export interface SensitiveChallengeDescriptor {
  challengeId: string
  level: string
  operationType: string
  availableMethods: string[]
}

/**
 * `rootWithStepUp` 的凭据选择。缺省：mfa + 本客户端已登记的 TOTP secret（经共享账本
 * `freshTotpCode` 取新时间步的码）。备用码 / email / sms 等显式凭据由调用方传入。
 */
export interface SensitiveStepUpOptions {
  /** 指定验证方式（必须在该 40119 的 availableMethods 里） */
  method?: string
  /** 显式凭据（TOTP 六位码 / 备用码 / email 或 sms 验证码）；缺省按 method=mfa 用 totpSecret 现算 */
  credential?: string
}

/** 从 40119 的 meta 解析挑战描述符；缺关键键返回 null（不猜、不补默认值） */
function parseSensitiveChallenge(
  meta: Record<string, unknown> | undefined,
): SensitiveChallengeDescriptor | null {
  if (meta === undefined) return null
  const { challengeId, level, operationType, availableMethods } = meta
  if (
    typeof challengeId !== 'string' ||
    challengeId === '' ||
    typeof level !== 'string' ||
    level === '' ||
    typeof operationType !== 'string' ||
    operationType === '' ||
    !Array.isArray(availableMethods)
  ) {
    return null
  }
  return {
    challengeId,
    level,
    operationType,
    availableMethods: availableMethods.filter(
      (method): method is string => typeof method === 'string' && method !== '',
    ),
  }
}

interface RequestOptions {
  body?: unknown
  /** false = 不发签名头（sign-free 引导端点） */
  sign?: boolean
  headers?: Record<string, string>
}

/**
 * OPAQUE server identifier：**必须**与服务端 `app.name` 一致（`libs/config` 读
 * `APP_NAME`），否则 `startLogin` 40103 / `finishLogin` 直接失败。与
 * `lib/account-fixtures.ts` 同一读法（`.env.stage` 的 `APP_NAME`）—— 部署改名时
 * 这里跟着 env 走，不再有第二份硬编码。
 */
function opaqueServerIdentifier(): string {
  const appName = readServerStageEnv().APP_NAME

  if (appName === undefined || appName === '') {
    throw new E2ePreconditionError(
      '[e2e/protocol] .env.stage 缺 APP_NAME —— OPAQUE identifiers 依赖与服务端同源的 app.name' +
        '（先跑 `pnpm setup-env`）',
    )
  }

  return appName
}

/** device/initial 撞 42900 时最多换几个地址重放（见 bootstrap 注释；每个地址一个 /60s 桶） */
const BOOTSTRAP_REAL_IP_RETRY_LIMIT = 8

/**
 * 协议请求的业务错误（带 code，供重试 / 分支断言；`request()` 只对非 20000 抛它）。
 *
 * `meta` 一并保留：锁屏退避的 40000 用 `meta.retryAfterSec` 表达「退避期内一律拒绝」，
 * 没有它就只能看到业务码、无法断言拒绝语义（J1 的负向判据需要）。
 */
export class WalnutProtocolRequestError extends Error {
  readonly code: number
  readonly status: number
  readonly meta?: Record<string, unknown>

  constructor(
    method: string,
    path: string,
    status: number,
    code: number,
    msg?: string,
    meta?: Record<string, unknown>,
  ) {
    super(`[e2e/protocol] ${method} ${path} 失败：HTTP ${status} code=${code} msg=${msg ?? ''}`)
    this.name = 'WalnutProtocolRequestError'
    this.code = code
    this.status = status
    this.meta = meta
  }
}

/** 等 OPAQUE 的 wasm 模块就绪（Node 侧第一次调用前必须 await；否则 server.getPublicKey 之类会炸） */
async function ensureOpaqueReady(): Promise<void> {
  await opaque.ready
}

/** 大小写不敏感读调用方传入的请求头（v2 canonical 的 `ticketId` 取 `X-Sign-Ticket` 原值）。 */
function readHeader(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (headers === undefined) return undefined
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

/** 读 AT payload 的 `sid`（32 hex，v3 会话标识）/ `userId`；解不开 / 缺失返回 null（→ 退回 pk1）。 */
function readAccessTokenClaims(
  token: string,
): { sid: string | null; userId: string | null } | null {
  const part = token.split('.')[1]
  if (part === undefined) return null
  try {
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as {
      sid?: unknown
      userId?: unknown
    }
    return {
      sid:
        typeof payload.sid === 'string' && /^[0-9a-f]{32}$/.test(payload.sid) ? payload.sid : null,
      userId: typeof payload.userId === 'string' ? payload.userId : null,
    }
  } catch {
    return null
  }
}

export class WalnutProtocolClient {
  private readonly cookies = new Map<string, string>()
  private readonly rsa = generateClientRsaKeyPair()
  private readonly fingerprint = randomUUID()

  private auth: WalnutAuthTokens | null = null
  private _deviceId = ''
  /** 设备级 pre-auth key（pk1）：bootstrap 的 challenge/initial 登记；未登录 / MFA-pending 签 v3-pre。 */
  private preAuthKey: ProtocolP256Key | null = null
  /** 当前会话级 key（sk1）：登录后首次业务请求前登记；已认证请求签 v3。 */
  private sessionKeyRecord: { sid: string; key: ProtocolP256Key } | null = null
  /** R4 严格请求信封：服务端 RSA 公钥（`/security/rsa/public-key`）懒取缓存 */
  private serverRsaPubKeyPem: string | null = null
  /** 登录口令：MFA 首绑等敏感操作需要再用旧口令换一次性再认证 ticket */
  private credential: { userName: string; password: string } | null = null
  /** 已绑定 TOTP 的 secret（sensitive step-up 现算码用；bindTotp / verifyTotpForDevice 登记） */
  private totpSecret: string | null = null

  private readonly apiBase: string
  /**
   * 本客户端所有请求携带的 `X-Forwarded-For`（= 后端的 req.realIp）。
   *
   * 为什么每个客户端一个：`device/initial` 的 throttle 是 **4 次/60s per realIp**
   * （SysDeviceSettingService），而协议客户端每次 bootstrap 都要登记一台设备；
   * 全套用例共用 127.0.0.1 会在第 5 台设备登记时 42900。给每个客户端一个 127/8 的
   * local IP，既保持「本地定位、零外网」，又各自独立计数。
   *
   * 可变：`bootstrap()` 命中 42900 时会换下一个地址重试（见该方法注释）—— R4 实测
   */
  private realIp: string | null

  constructor(options: { apiBase?: string; realIp?: string } = {}) {
    this.apiBase = options.apiBase ?? BACKEND_API_BASE
    this.realIp = options.realIp ?? null
  }

  get deviceId(): string {
    return this._deviceId
  }

  get tokens(): WalnutAuthTokens | null {
    return this.auth
  }

  /** 读 cookie（调试 / 断言用；值里带签名前缀，原样返回） */
  getCookie(name: string): string | undefined {
    return this.cookies.get(name)
  }

  /**
   * 种/覆盖一枚 cookie（值用 Set-Cookie 里的原样形态，含 `s%3A` 编码）。
   * 续期用例用它把浏览器已持有的 DEVICE_ID 搬进协议客户端的 jar，再以真实协议触发 DeviceGuard。
   */
  setCookie(name: string, value: string): void {
    this.cookies.set(name, value)
  }

  /** 当前 Cookie 头（供 `page.context().addCookies` 之外的场景复用） */
  cookieHeader(): string {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ')
  }

  /**
   * 清掉客户端侧的登录态（模拟「服务端已登出 / RT 已删」后的第一次请求）。
   *
   * 为什么需要：签名模式由 `this.auth` 决定 —— 有 auth 时发**双因子**签名；而 `login/start`
   * 是 JWT-free 端点，服务端按**单因子**校验。旧 AT 留着再登录会 40112（Invalid Signature）。
   */
  clearAuth(): void {
    this.auth = null
    this.sessionKeyRecord = null
  }

  /**
   * 立即登记当前会话的 sk1（幂等）：对齐真实客户端登录 / MFA 后 `prepareAdminSessionKeyAfterAuth` 的时机。
   * 协议客户端是懒登记；若首个请求在「已锁屏」后才发，`GET /auth/session-key/status` 会被 LockGuard
   * 40118 拒 → ensure 失败回退 v3-pre → 已认证非 pending 请求 40126（J1 otherDevice 退避期 unlock）。
   */
  async ensureSessionKeyRegistered(): Promise<boolean> {
    const token = this.auth?.accessToken
    if (token === undefined || token === '') return false
    const claims = readAccessTokenClaims(token)
    if (claims === null || claims.sid === null || claims.userId === null) return false
    return (await this.ensureSessionKey(claims.sid, claims.userId)) !== null
  }

  /** 设备级 pre-auth key（pk1）：bootstrap 时懒生成；v3-pre 请求用。 */
  private getPreAuthKey(): ProtocolP256Key {
    this.preAuthKey ??= createProtocolP256Key('preauth')
    return this.preAuthKey
  }

  /**
   * v3-only 请求签名：已登录且可登记 / 已登记会话 key → v3（sk1）；未登录 / MFA-pending / 尚不可
   * 登记（如首绑 MFA 前 `mfa_setup=false`，相关 MFA 端点已 SignFree）→ 设备 pk1 的 v3-pre。
   * 会话 key 在登录后首个已签名请求前懒登记（status → challenge → register；三者 SignFree）。
   */
  private async signRequestHeaders(
    method: HttpMethod,
    path: string,
    wireBody: string | null,
    timestamp: number,
    nonce: string,
    ticketId: string | undefined,
  ): Promise<Record<string, string>> {
    const common = {
      method,
      routePath: path,
      wireBody,
      timestamp,
      nonce,
      ua: SIGN_USER_AGENT,
      ...(ticketId === undefined || ticketId === '' ? {} : { ticketId }),
    }
    const claims = this.auth === null ? null : readAccessTokenClaims(this.auth.accessToken)
    if (claims !== null && claims.sid !== null && claims.userId !== null) {
      const key = await this.ensureSessionKey(claims.sid, claims.userId)
      if (key !== null) {
        return buildProtocolSignV3RequestHeaders({ ...common, key, sid: claims.sid })
      }
    }
    return buildProtocolSignV3PreRequestHeaders({
      ...common,
      key: this.getPreAuthKey(),
      deviceId: this._deviceId,
    })
  }

  /**
   * 懒登记会话 P-256 key（sk1）；返回 null = 当前不可登记或预检失败（MFA-pending / 已有 active /
   * 40101/40111 等）。预检失败不就地抛错：回退 v3-pre 让目标端点给出权威错误码（被踢的 40101、
   * 伪造 CAP 的 40111 等），否则会被 lazy 登记的 status 调用抢走错误。
   */
  private async ensureSessionKey(sid: string, userId: string): Promise<ProtocolP256Key | null> {
    if (this.sessionKeyRecord?.sid === sid) return this.sessionKeyRecord.key
    if (this.auth === null) return null
    try {
      const authHeaders = { [RequestHeaders.AUTHORIZATION]: `Bearer ${this.auth.accessToken}` }
      const status = await this.request<{
        key: { state: string }
        registration: { allowed: boolean; reason: string }
      }>('GET', AuthRoutes.SESSION_KEY_STATUS, { sign: false, headers: authHeaders })
      if (status.data.registration.allowed !== true) return null

      const key = createProtocolP256Key('session')
      const challenge = await this.request<{
        challengeId: string
        challenge: string
        issuedAt: number
        expiresAt: number
      }>('POST', AuthRoutes.SESSION_KEY_CHALLENGE, {
        sign: false,
        headers: authHeaders,
        body: { purpose: 'register' },
      })
      const raw = buildSessionRegisterPop({
        sid,
        userId,
        deviceId: this._deviceId,
        key,
        challengeId: challenge.data.challengeId,
        challenge: challenge.data.challenge,
        issuedAt: challenge.data.issuedAt ?? challenge.data.expiresAt - 120_000,
        expiresAt: challenge.data.expiresAt,
      })
      await this.request('POST', AuthRoutes.SESSION_KEY_REGISTER, {
        sign: false,
        headers: authHeaders,
        body: {
          challengeId: challenge.data.challengeId,
          kid: key.kid,
          alg: 'ES256',
          publicKey: key.spki,
          signature: signProtocolP256(key, raw),
        },
      })
      this.sessionKeyRecord = { sid, key }
      return key
    } catch {
      // 预检 / 登记被拒（业务码或网络异常）→ 交给真正目标请求决定错误语义。
      return null
    }
  }

  /** 裸 fetch（不带签名头）。XFF / UA 等完全由调用方决定 */
  async rawFetch(
    method: HttpMethod,
    path: string,
    options: { body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const response = await fetch(`${this.apiBase}${path}`, {
      method,
      headers: {
        'user-agent': SIGN_USER_AGENT,
        ...(this.realIp === null ? {} : { 'x-forwarded-for': this.realIp }),
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.cookies.size > 0 ? { cookie: this.cookieHeader() } : {}),
        ...options.headers,
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    this.captureCookies(response)
    return response
  }

  /**
   * 统一请求：签名头按登录状态现算；Set-Cookie 回写 jar；返回业务壳。
   *
   * 泛型默认值来自 `@walnut/api-types` 的生成物（`paths[路径][方法]` 的 200 响应 `data`）：
   * 路径是契约里的字面量常量时，响应字段改名 / 改嵌套会让 `types:check` 直接指出调用点。
   */
  request<P extends string, M extends HttpMethod>(
    method: M,
    path: P,
    options?: RequestOptions,
  ): Promise<WalnutEnvelope<DynamicEndpointData<P, M>>>
  request<T>(method: HttpMethod, path: string, options?: RequestOptions): Promise<WalnutEnvelope<T>>
  async request<T = Record<string, unknown>>(
    method: HttpMethod,
    path: string,
    options: RequestOptions = {},
  ): Promise<WalnutEnvelope<T>> {
    const response = await this.signedFetch(method, path, options)
    const text = await response.text()
    let body: WalnutEnvelope<T>
    try {
      body = JSON.parse(text) as WalnutEnvelope<T>
    } catch {
      throw new Error(
        `[e2e/protocol] ${method} ${path} 返回非 JSON（HTTP ${response.status}）：${text.slice(0, 300)}`,
      )
    }

    if (body.code !== WalnutAdminConstAppResponseCode.SUCCESS) {
      throw new WalnutProtocolRequestError(
        method,
        path,
        response.status,
        body.code,
        body.msg,
        body.meta,
      )
    }

    return body
  }

  /**
   * FreeResponse 端点的裸请求（CAP challenge / redeem 不套统一响应壳，见
   * `@WalnutAdminDecoratorFreeResponse`）—— 仍走签名规则与 cookie jar。
   */
  async requestFree<T>(method: HttpMethod, path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.signedFetch(method, path, options)
    const text = await response.text()
    try {
      return JSON.parse(text) as T
    } catch {
      throw new Error(
        `[e2e/protocol] ${method} ${path} 返回非 JSON（HTTP ${response.status}）：${text.slice(0, 300)}`,
      )
    }
  }

  /**
   * 真正发请求：签名头 / cookie / UA 都在这里装配（Round8：Sign v2 required，v1 被拒）。
   * `wireBody` 只序列化一次（既进 v2 body hash 也作为 fetch body）→ 签的字节 = 发出的字节。
   */
  private async signedFetch(
    method: HttpMethod,
    path: string,
    options: RequestOptions,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      [RequestHeaders.USER_AGENT]: SIGN_USER_AGENT,
      [RequestHeaders.FINGERPRINT]: this.fingerprint,
      ...(this.realIp === null ? {} : { 'x-forwarded-for': this.realIp }),
      ...options.headers,
    }

    const wireBody = options.body === undefined ? null : JSON.stringify(options.body)

    // 有 body 就必须带 content-type（express.json 只认这个头）：sign-free 的引导端点
    // （device/initial、sign/initial、cap/*）同样需要，否则 express 解析出空对象 → 40099。
    if (wireBody !== null) {
      headers['content-type'] = 'application/json'
    }

    if (options.sign !== false) {
      const timestamp = Date.now()
      const nonce = generateNonce()
      const ticketId = readHeader(options.headers, RequestHeaders.SIGN_TICKET)
      const signed = await this.signRequestHeaders(
        method,
        path,
        wireBody,
        timestamp,
        nonce,
        ticketId,
      )
      headers[RequestHeaders.SIGN_VERSION] = signed['X-Sign-Version']!
      headers[RequestHeaders.SIGN] = signed['X-Sign']!
      headers[RequestHeaders.TIMESTAMP] = signed['X-Timestamp']!
      headers[RequestHeaders.NONCE] = signed['X-Nonce']!
    }

    if (this.cookies.size > 0) {
      headers.cookie = this.cookieHeader()
    }

    const response = await fetch(`${this.apiBase}${path}`, {
      method,
      headers,
      body: wireBody ?? undefined,
    })

    this.captureCookies(response)
    return response
  }

  /**
   * 构造请求字段信封（R4 严格模式）：锁屏口令三端点（`lock/preference`、`lock/unlock`、
   * `device/unlock/:deviceId`）只收 `base64(JSON{enc,key,iv,ct,tag})`；协议侧调用方
   * （lock-support）用本方法把手上的明文口令换成信封再发（与 admin 同一 wire 形状）。
   * 服务端公钥经 `/security/rsa/public-key` 懒取（sign-free / cap-free / jwt-free）。
   */
  async encryptRequestField(plaintext: string): Promise<string> {
    if (this.serverRsaPubKeyPem === null) {
      const res = await this.request<string>('GET', SecurityRoutes.RSA_PUBLIC_KEY, { sign: false })
      this.serverRsaPubKeyPem = res.data
    }
    return encryptRequestEnvelope(this.serverRsaPubKeyPem, plaintext)
  }

  /** 回写 cookie jar（服务端 cookie 全部 signed：值里带 `s%3A` 前缀，原样回传即可） */
  private captureCookies(response: Response): void {
    for (const raw of response.headers.getSetCookie()) {
      const pair = raw.split(';')[0] ?? ''
      const eq = pair.indexOf('=')
      if (eq > 0) {
        this.cookies.set(pair.slice(0, eq), pair.slice(eq + 1))
      }
    }
  }

  /**
   * 便捷：已登录请求（Authorization + 双因子签名）。
   *
   * 与 {@link request} 同一套泛型规则：默认返回 200 响应壳里的 `data`（生成物推导），
   * 调用点可用显式泛型覆盖（手写形状或 `@walnut/api-types` 的别名）。
   */
  root<P extends string, M extends HttpMethod>(
    method: M,
    path: P,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<DynamicEndpointData<P, M>>
  root<T>(
    method: HttpMethod,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<T>
  async root<T = Record<string, unknown>>(
    method: HttpMethod,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    if (this.auth === null) {
      throw new Error('[e2e/protocol] root() 需要先 login()')
    }
    const envelope = await this.request<T>(method, path, {
      body,
      headers: { [RequestHeaders.AUTHORIZATION]: `Bearer ${this.auth.accessToken}`, ...headers },
    })
    return envelope.data
  }

  /**
   * 显式登记本客户端的 TOTP secret（sensitive step-up 用）。
   * `verifyTotpForDevice` / `bindTotpWithBackupCodes` 会自动登记；本方法给其它已拿到 secret 的场景。
   */
  setTotpSecret(secret: string): void {
    this.totpSecret = secret === '' ? null : secret
  }

  /**
   * 已登录 + 真实 sensitive step-up 的 root 请求（一次性 X-Sign-Ticket）：
   * 40119 → `POST /security/sensitive/verify`（TOTP 新时间步码换票）→ 同一请求带票重放一次。
   * 首次无票被拒的 challenge 绑定 user/device/sid/realm/action/resourceHash/bodyHash；
   * 本方法不写 Redis、不绕过校验，重放失败按真实业务错误抛出；首次即成功则直接返回。
   */
  async rootWithStepUp<T = Record<string, unknown>>(
    method: HttpMethod,
    path: string,
    body?: unknown,
    options: {
      headers?: Record<string, string>
      stepUp?: SensitiveStepUpOptions
      /**
       * 仅当端点**确实不需要** sensitive step-up 时显式传 true 才接受首腿 20000。
       * 默认 false：首腿直接成功说明敏感守卫可能回归，必须失败（E2E 要守住「必须有 40119」）。
       */
      allowDirect?: boolean
    } = {},
  ): Promise<T> {
    const headers = options.headers ?? {}

    try {
      const first = await this.root<T>(method, path, body, headers)
      if (options.allowDirect !== true) {
        throw new Error(
          `[e2e/protocol] ${method} ${path} 首次即成功、没有 40119 —— 敏感守卫可能回归；` +
            '如该端点本来就不需要 step-up，请显式传 allowDirect:true',
        )
      }
      return first
    } catch (error) {
      if (
        !(error instanceof WalnutProtocolRequestError) ||
        error.code !== WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED
      ) {
        throw error
      }

      const challenge = parseSensitiveChallenge(error.meta)
      if (challenge === null) {
        throw new Error(
          `[e2e/protocol] ${method} ${path} 40119 的 meta 缺 challengeId/level/operationType/availableMethods：` +
            `${JSON.stringify(error.meta)}`,
          { cause: error },
        )
      }

      const issued = await this.issueSensitiveTicket(challenge, options.stepUp)
      return await this.root<T>(method, path, body, {
        ...headers,
        [RequestHeaders.SIGN_TICKET]: issued.ticket,
      })
    }
  }

  /** 为刚拿到的 40119 challenge 走真实 verify 换一次性 ticket（失败按真实业务错误抛出） */
  private async issueSensitiveTicket(
    challenge: SensitiveChallengeDescriptor,
    options: SensitiveStepUpOptions = {},
  ): Promise<{ ticket: string; expiresAt: number }> {
    const method = this.resolveStepUpMethod(challenge, options)

    let credential: string
    if (options.credential !== undefined && options.credential !== '') {
      credential = options.credential
    } else if (method === 'mfa' && this.totpSecret !== null) {
      // 与登录链 / verifyTotpForDevice 共用时间步账本：服务端 TOTP 时间步只能成功一次
      credential = await freshTotpCode(this.totpSecret)
    } else {
      throw new Error(
        `[e2e/protocol] 无法为 40119 提供凭据（availableMethods=${challenge.availableMethods.join(',') || '<空>'}，` +
          `method=${method}）：未登记 TOTP secret（先 bindTotp / verifyTotpForDevice）且未显式传 stepUp.credential`,
      )
    }

    const issued = await this.root<{ ticket?: unknown; expiresAt?: unknown }>(
      'POST',
      SecurityRoutes.SENSITIVE_VERIFY,
      {
        level: challenge.level,
        operationType: challenge.operationType,
        method,
        credential,
        challengeId: challenge.challengeId,
      },
    )

    if (typeof issued.ticket !== 'string' || issued.ticket === '') {
      throw new Error(
        `[e2e/protocol] /security/sensitive/verify 响应缺 ticket：${JSON.stringify(issued)}`,
      )
    }

    return {
      ticket: issued.ticket,
      expiresAt: typeof issued.expiresAt === 'number' ? issued.expiresAt : 0,
    }
  }

  /**
   * 从 40119 的 availableMethods 选一个本客户端能满足的验证方式：
   * 显式 method 优先（必须可用）；否则有 TOTP 凭据时选 mfa；仅一种可用方式时交给凭据解析报错。
   */
  private resolveStepUpMethod(
    challenge: SensitiveChallengeDescriptor,
    options: SensitiveStepUpOptions,
  ): string {
    const { availableMethods } = challenge

    if (options.method !== undefined) {
      if (!availableMethods.includes(options.method)) {
        throw new Error(
          `[e2e/protocol] stepUp.method=${options.method} 不在该 40119 的 availableMethods ` +
            `[${availableMethods.join(', ')}] 里`,
        )
      }
      return options.method
    }

    if (
      availableMethods.includes('mfa') &&
      (options.credential !== undefined || this.totpSecret !== null)
    ) {
      return 'mfa'
    }

    if (availableMethods.length === 1) {
      return availableMethods[0]!
    }

    throw new Error(
      `[e2e/protocol] 40119 可用方式 [${availableMethods.join(', ')}] 中没有本客户端可自动完成的 mfa；` +
        '请显式传 stepUp.method + stepUp.credential',
    )
  }

  /**
   * 真实三步引导：设备登记 → CAP → 签名握手（顺序与 browser bootstrap 一致）。
   *
   * `headers` 只作用于**设备登记**那一次请求（IP 矩阵用例用它指定 XFF；CAP 与握手请求
   * 不需要重放同一个 IP，但同源的 IP 会让风控读数更干净 —— 调用方自己决定传不传）。
   */
  async bootstrap(options: { headers?: Record<string, string> } = {}): Promise<void> {
    // 1. 设备登记（sign-free / cap-free / device-free）：服务端签发 DEVICE_ID cookie
    //
    // 42900 = device/initial 的 4 次 / 60 秒 per realIp 桶命中。正常路径每个客户端一个
    for (let attempt = 0; ; attempt++) {
      try {
        const device = await this.request('POST', SystemEndpointRoutes.DEVICE_INITIAL, {
          sign: false,
          headers: options.headers,
          body: {
            deviceInfo: {},
            hardwareInfo: {},
            sr: { height: 1080, width: 1920 },
            vp: { height: 900, width: 1600 },
            private: false,
          },
        })
        // 字段级判据：生成类型已把这里的 `deviceId` 钉成 string；运行时再确认一次，
        // 缺字段 / 改名时错误消息直接说明是响应形态漂移，而不是后面某个用例拿到 undefined 才炸。
        if (typeof device.data.deviceId !== 'string' || device.data.deviceId === '') {
          throw new Error(
            `[e2e/protocol] device/initial 响应缺 deviceId（生成类型与运行时不一致？）：${JSON.stringify(device.data)}`,
          )
        }
        this._deviceId = device.data.deviceId
        break
      } catch (error) {
        if (
          attempt < BOOTSTRAP_REAL_IP_RETRY_LIMIT &&
          error instanceof WalnutProtocolRequestError &&
          error.code === WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS
        ) {
          this.realIp = uniqueLocalIp()
          continue
        }
        throw error
      }
    }

    // 2. CAP：challenge → 本地 PoW 求解 → redeem（服务端种 CAPJS_TOKEN cookie）
    await this.refreshCapToken()

    // 3. 签名握手（R2 PoP）+ 设备级 P-256 pre-auth key（pk1）登记（Sign v3-pre 的 key）。
    //    challenge 绑定 preAuthKey；initial 带 preAuthKey 的 P-256 PoP（canonical 用 sign-sdk 同源实现）。
    const preAuthKey = this.getPreAuthKey()
    const signChallenge = await this.request<{
      challengeId: string
      challenge: string
      issuedAt: number
      expiresAt: number
    }>('POST', SecurityRoutes.SIGN_CHALLENGE, {
      sign: false,
      body: {
        rsaPubKey: this.rsa.publicKeyPem,
        force: false,
        preAuthKey: { kid: preAuthKey.kid, alg: 'ES256', publicKey: preAuthKey.spki },
      },
    })
    const signNonce = decryptSignInitialChallenge(
      this.rsa.privateKeyPem,
      signChallenge.data.challenge,
    )
    await this.request('POST', SecurityRoutes.SIGN_INITIAL, {
      sign: false,
      body: {
        rsaPubKey: this.rsa.publicKeyPem,
        force: false,
        challengeId: signChallenge.data.challengeId,
        nonce: signNonce,
        preAuthKey: {
          kid: preAuthKey.kid,
          alg: 'ES256',
          publicKey: preAuthKey.spki,
          signature: signProtocolP256(
            preAuthKey,
            buildPreAuthRegisterPop({
              deviceId: this._deviceId,
              key: preAuthKey,
              challengeId: signChallenge.data.challengeId,
              nonce: signNonce,
              issuedAt: signChallenge.data.issuedAt ?? signChallenge.data.expiresAt - 120_000,
              expiresAt: signChallenge.data.expiresAt,
            }),
          ),
        },
      },
    })
  }

  /**
   * 重新领一枚 CAP token：challenge → 本地 PoW 求解 → redeem。
   *
   * 从 {@link bootstrap} 拆出来的原因：U13 的 40111 分支要证明「伪造凭据被拒之后，
   * 换一枚真凭据重放同一请求能成功」—— 那一步需要单独刷新 CAP 而不重走设备登记 / 握手。
   */
  async refreshCapToken(): Promise<void> {
    const challenge = await this.requestFree<{
      challenge: { c: number; s: number; d: number }
      token: string
    }>('POST', SecurityRoutes.CAP_CHALLENGE, { sign: false })
    const solutions = solveCapChallenge(challenge.challenge, challenge.token)
    const redeem = await this.requestFree<{ success?: boolean; message?: string }>(
      'POST',
      SecurityRoutes.CAP_REDEEM,
      {
        sign: false,
        body: { token: challenge.token, solutions },
      },
    )
    if (redeem.success !== true) {
      throw new Error(`[e2e/protocol] CAP redeem 失败：${JSON.stringify(redeem)}`)
    }
  }

  /**
   * 真实 OPAQUE 登录（与 admin 的 user-auth.ts 同一套客户端协议）：
   * login/start（单因子签名）→ 客户端 finishLogin → login/finish（仍单因子：sign guard 在
   * jwt guard 之后、passport 之前，此时 req.user 还未挂）。
   */
  async login(
    userName: string,
    password: string,
    options: { clientType?: string } = {},
  ): Promise<WalnutAuthTokens> {
    await ensureOpaqueReady()

    // 端声明只在登录入口生效（服务端据此签发对应 client_type 的 RT/AT）；
    // 登录后的请求以 AT 里的 `ct` 为权威，不再需要这个头。
    const headers =
      options.clientType === undefined ? undefined : { 'x-client-type': options.clientType }

    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password })
    const start = await this.request<string>('POST', AuthRoutes.OPAQUE_USER_LOGIN_START, {
      body: { userName, start: startLoginRequest },
      ...(headers === undefined ? {} : { headers }),
    })

    const loginResult = opaque.client.finishLogin({
      clientLoginState,
      loginResponse: start.data,
      password,
      identifiers: { client: userName, server: opaqueServerIdentifier() },
    })

    if (!loginResult) {
      throw new Error(
        '[e2e/protocol] opaque client finishLogin 返回 undefined（口令错 / identifiers 不一致）',
      )
    }

    const finish = await this.request<{ accessToken: string; sessionKey: string }>(
      'POST',
      AuthRoutes.OPAQUE_USER_LOGIN_FINISH,
      {
        body: { userName, finish: loginResult.finishLoginRequest },
        ...(headers === undefined ? {} : { headers }),
      },
    )

    this.auth = { accessToken: finish.data.accessToken, sessionKey: finish.data.sessionKey }
    this.sessionKeyRecord = null
    this.credential = { userName, password }
    return this.auth
  }

  /**
   * 走真实 HTTP 取一枚一次性再认证 ticket（OPAQUE 旧口令，scope=reauth）。
   * MFA 首绑/换绑要求 `MFA_ENROLL` 票；start 只验、finish 原子消费，票据绑定
   * 当前 AT 的 userId + deviceId + sid。
   */
  private async obtainReauthTicket(): Promise<string> {
    if (this.credential === null) {
      throw new Error('[e2e/protocol] obtainReauthTicket 需要先 login()')
    }

    await ensureOpaqueReady()

    const { userName, password } = this.credential
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password })
    // reauth 是已登录端点的自助动作：必须带 Authorization + 双因子签名（`request` 不带 AT）
    const start = await this.root<string>('POST', AuthRoutes.OPAQUE_USER_REAUTH_START, {
      start: startLoginRequest,
    })

    const loginResult = opaque.client.finishLogin({
      clientLoginState,
      loginResponse: start,
      password,
      identifiers: { client: userName, server: opaqueServerIdentifier() },
    })

    if (!loginResult) {
      throw new Error('[e2e/protocol] reauth client finishLogin 返回 undefined')
    }

    const finish = await this.root<{ reauthToken: string; expiresIn: number }>(
      'POST',
      AuthRoutes.OPAQUE_USER_REAUTH_FINISH,
      { finish: loginResult.finishLoginRequest },
    )

    return finish.reauthToken
  }

  /**
   * 用 RT cookie 换新 AT（角色/状态变更后旧 AT 会 40120，必须先 refresh 再继续）。
   * `AuthRoutes.REFRESH` 是 JwtFree + SignFree；Set-Cookie 回写由统一请求层负责。
   */
  async refresh(): Promise<WalnutAuthTokens> {
    if (this.auth === null) {
      throw new Error('[e2e/protocol] refresh() 需要先 login()')
    }

    const refreshed = await this.request<{ accessToken: string }>('POST', AuthRoutes.REFRESH)
    this.auth = { ...this.auth, accessToken: refreshed.data.accessToken }
    return this.auth
  }

  /**
   * 绑定 TOTP 并完成一次设备级 MFA 验证（trusted=true ⇒ 服务端写设备级 verified 缓存）。
   *
   * 端点特性：`/system/user/mfa/totp/*` 与 `/auth/mfa/verify` 都是 MFA-free（否则未验证的
   * 用户永远绑不上）；但都需要已登录 + 双因子签名。
   */
  async bindTotp(): Promise<string> {
    const { secret } = await this.bindTotpWithBackupCodes()
    return secret
  }

  /**
   * 同 {@link bindTotp}，但把 bind 响应里的**备用码**一并返回（恢复码矩阵用例需要）。
   *
   * 备用码只在 bind 响应里出现一次（服务端只存哈希后的密文，没有回读通道）——
   * 需要一次性验证的用例必须在这里接住，不能事后再取。
   */
  async bindTotpWithBackupCodes(): Promise<{ secret: string; backupCodes: string[] }> {
    // 首绑要求 MFA_ENROLL 再认证 ticket；generate 只验、bind 写因子前才消费同一枚票
    const reauthToken = await this.obtainReauthTicket()

    const generated = await this.root<{ totpId: string; secret: string }>(
      'POST',
      SystemEndpointRoutes.USER_MFA_TOTP_GENERATE,
      { reauthToken },
    )
    // 用新 secret 现算当前码（新 secret 没有历史 step ⇒ 立即返回）；同时把该步记进共享账本：
    // bind 认领的是新 factor 的当前时间步，同一窗口内紧接着的新设备 TOTP 验证必须等下一窗口，
    // 否则会被服务端 claimTotpTimeStep 当重放拒掉（bind 后马上 verify 的 risk / journey 用例会踩）。
    const code = await freshTotpCode(generated.secret)

    const bound = await this.root<{ backupCodes: string[] }>(
      'POST',
      SystemEndpointRoutes.USER_MFA_TOTP_BIND,
      {
        name: 'e2e-totp',
        code,
        tempTotpId: generated.totpId,
        reauthToken,
      },
    )

    if (!Array.isArray(bound.backupCodes) || bound.backupCodes.length === 0) {
      throw new Error(
        `[e2e/protocol] totp/bind 响应缺 backupCodes（生成类型与运行时不一致？）：${JSON.stringify(bound)}`,
      )
    }

    const verified = await this.root<{ accessToken: string }>('POST', AuthRoutes.MFA_VERIFY, {
      trusted: true,
    })
    if (this.auth !== null && verified.accessToken !== undefined) {
      // verify 轮换 AT（revoke-and-insert 的 RT 轮换由 Set-Cookie 回写 jar 负责）
      this.auth = { ...this.auth, accessToken: verified.accessToken }
    }

    // 后续敏感端点 step-up（例如 M4 的 TOTP 解绑）用这枚刚绑定的 secret 出码
    this.totpSecret = generated.secret

    return { secret: generated.secret, backupCodes: bound.backupCodes }
  }

  /**
   * 已绑定 MFA 的**新设备**登录后的第二步：用 TOTP 完成设备级验证（trusted=true ⇒ 写
   * 设备级 verified 缓存，后续请求不再被 mfa.guard 拦）。
   *
   * `options.trusted` 默认 true（既有调用方口径不变）；U14 的「未 trusted 设备」对照
   */
  async verifyTotpForDevice(
    totpSecret: string,
    options: { trusted?: boolean } = {},
  ): Promise<void> {
    // 新设备登录验证用的是**已绑定**的 secret：必须经共享账本拿新时间步的码，
    // 不能直接 generateSync（同一 30s 窗口内上一条用例 / UI 登录的码已被服务端认领）。
    await this.verifyMfaCode(await freshTotpCode(totpSecret), options)
    // 之后对敏感端点的 step-up 复用同一 secret（freshTotpCode 会继续避让已用时间步）
    this.totpSecret = totpSecret
  }

  /**
   * 用**任意** MFA 码完成设备级验证：TOTP 六位码或备用码（恢复码）都走同一端点
   * （服务端先 TOTP、失败回落备用码，见）。
   *
   * 与 {@link verifyTotpForDevice} 分开的原因：备用码不是由 secret 现算的，只能从 bind
   */
  async verifyMfaCode(code: string, options: { trusted?: boolean } = {}): Promise<void> {
    const verified = await this.root<{ accessToken: string }>(
      'POST',
      SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
      {
        code,
        trusted: options.trusted ?? true,
      },
    )
    if (this.auth !== null && verified.accessToken !== undefined) {
      this.auth = { ...this.auth, accessToken: verified.accessToken }
    }
  }

  /** 后端 readiness（/health/ready 是裸 Express 探针，不在 /w/v1 前缀下） */
  static async waitForHealth(timeoutMs = 60_000): Promise<void> {
    const started = Date.now()
    for (;;) {
      try {
        const response = await fetch(`${BACKEND_ORIGIN}/health/ready`)
        if (response.ok) {
          return
        }
      } catch {
        // 后端还没监听
      }
      if (Date.now() - started > timeoutMs) {
        throw new Error(
          `[e2e/protocol] 后端 ${BACKEND_ORIGIN}/health/ready 在 ${timeoutMs}ms 内没有就绪`,
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}
