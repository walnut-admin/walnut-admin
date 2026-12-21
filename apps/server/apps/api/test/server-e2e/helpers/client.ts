import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'

import type {
  TestSessionKeyRegistration,
  WalnutTestP256Key,
} from '../../api/helpers/sign-handshake'
import {
  buildSignV3TestHeaders,
  buildTestPreAuthKeyRegistration,
  decodeTestAccessToken,
  decryptAesKeyEnvelope,
  decryptSignInitialChallenge,
  generateClientRsaKeyPair,
  generateTestP256Key,
  registerTestSessionKey,
  solveCapChallenge,
  WALNUT_TEST_USER_AGENT,
} from '../../api/helpers/sign-handshake'
import {
  challengeIdOfServerE2eResponse,
  issueSensitiveTicketFromChallengeForServerE2E,
} from './sensitive-ticket'

/**
 * 真实 server e2e 的 HTTP 客户端：Node 原生 `fetch` + 手工 cookie jar。
 *
 * 与 `test/api/helpers/api-client.ts` 的区别（刻意不共用）：
 * - 那个客户端持有 Nest 应用实例（supertest + `app.get(...)`），只能进程内用；
 * - 本客户端只认 `baseUrl`，所有请求走真实 TCP —— 它验证的是「外部进程 + 真实 HTTP」，
 *   不能 import AppModule，也不能依赖服务端容器。
 *
 * 握手 / 签名算法复用 `sign-handshake.ts` 的纯函数（双端逐字对齐），不复制第二套密码学。
 */

export interface ServerE2eHttpResponse {
  status: number
  body: unknown
  headers: Headers
}

export interface ServerE2eApiClientOptions {
  apiPrefix: string
  apiVersion: string
  /** OPAQUE 的 server identifier —— 与服务端 `app.name` 同源 */
  opaqueServerIdentifier: string
  userAgent?: string
  /**
   * 本客户端专属的 `x-forwarded-for`（`IpMiddleware` 用 @supercharge/request-ip，
   * header 优先）。一轮里每个客户端一个独立 IP：device/initial 的 4/60s 限流与
   * 登录限流都按 `req.realIp` 分桶，多用户矩阵不会互相挤占桶。
   */
  forwardedFor?: string
  /**
   * 测试夹具（默认开）：`root()` 收到带 challengeId 的 40119 时，自动经 Redis 夹具签发一次性
   * ticket 并带 `X-Sign-Ticket` 重放一次。既有 server-e2e 用例不测验证因子；测试验证因子的 spec
   * 应显式关闭或直接用真实 verify（server-e2e 当前没有 40119 断言用例）。
   */
  sensitiveAutoStepUp?: boolean
}

export interface ServerE2eAuthTokens {
  accessToken: string
  sessionKey: string
  /** 非浏览器端的 body RT（miniapp / mobile-app）；浏览器端为 undefined */
  refreshToken?: string
}

interface RequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'
  /** API 前缀内的路径，如 `/auth/opaque/user/login/start` */
  path: string
  body?: unknown
  headers?: Record<string, string>
  sign?: boolean
  /** 默认 true；负路径用例可以关掉，避免覆盖已握手设备的 cookie */
  captureCookies?: boolean
  /** 默认 true；无设备上下文的负路径（如 invalid header 的 device initial）可关掉 */
  sendCookies?: boolean
}

interface ServerE2eEnvelope<T = unknown> {
  code: number
  data: T
  msg?: string
  requestId?: string
}

let opaqueModulePromise: Promise<typeof import('@serenity-kit/opaque')> | undefined

/** 导出给 native 客户端复用（同一进程只加载一次 wasm 模块） */
export async function loadOpaqueClient(): Promise<typeof import('@serenity-kit/opaque')> {
  opaqueModulePromise ??= import('@serenity-kit/opaque')
  const opaque = await opaqueModulePromise
  await opaque.ready
  return opaque
}

function envelopeOf<T>(body: unknown): ServerE2eEnvelope<T> {
  return body as ServerE2eEnvelope<T>
}

export class ServerE2eApiClient {
  private readonly cookies = new Map<string, string>()
  private readonly rsa = generateClientRsaKeyPair()
  private readonly fingerprint = randomUUID()
  private readonly userAgent: string
  /** 设备级 pre-auth P-256（v3-pre `pk1-`）；handshake 时随 RSA PoP 一起登记。 */
  private readonly preAuthKey: WalnutTestP256Key = generateTestP256Key('preauth')
  /** 已登记 sk1（按 sid 复用：刷新 AT 同 sid 不重登记） / 登记失败缓存（按 AT，防 pending 重复打）。 */
  private readonly sessionKeysBySid = new Map<string, TestSessionKeyRegistration>()
  private readonly sessionKeysByToken = new Map<string, TestSessionKeyRegistration | null>()
  private auth: ServerE2eAuthTokens | null = null
  private aesKey = ''
  /** 服务端在 device/initial 响应里下发的 `d1_...` 设备 id（与签名 cookie 同源） */
  private serverDeviceIdValue = ''

  private constructor(
    private readonly baseUrl: string,
    private readonly options: ServerE2eApiClientOptions,
  ) {
    this.userAgent = options.userAgent ?? WALNUT_TEST_USER_AGENT
  }

  get deviceId(): string {
    // DEVICE_ID 是 signed cookie（`s:...`）；这里只用于日志/断言是否存在，不反解
    return this.cookies.has('DEVICE_ID') || this.cookies.has('__Host-DEVICE_ID') ? 'present' : ''
  }

  /**
   * 服务端签发的设备 id（`device/initial` 响应体里的权威值，不是 signed cookie 原文）。
   * fixture 用它定位 `sys_user_device` 行（信任设备 / 会话管理断言）。
   */
  get serverDeviceId(): string {
    return this.serverDeviceIdValue
  }

  get authTokens(): ServerE2eAuthTokens | null {
    return this.auth
  }

  setAuth(tokens: ServerE2eAuthTokens | null): void {
    this.auth = tokens
  }

  hasCookie(name: string): boolean {
    return this.cookies.has(name) || this.cookies.has(`__Host-${name}`)
  }

  /** 原始 cookie 值（只用于「轮换前后是否变化」的比较，断言失败信息不得打印它） */
  cookieValue(name: string): string | undefined {
    return this.cookies.get(name) ?? this.cookies.get(`__Host-${name}`)
  }

  /** `/{prefix}/v{version}` + 路径（与生产 URI 版本化同形） */
  apiPath(path: string): string {
    return `/${this.options.apiPrefix}/v${this.options.apiVersion}${path}`
  }

  /**
   * 懒登记当前会话 sk1（真实 `/auth/session-key/challenge` → PoP → `register`，两者 SignFree）。
   * 返回 null：无有效 sid / MFA-pending / 其它登记失败 → 调用方按 v3-pre 签。
   */
  private async ensureSessionKey(accessToken: string): Promise<TestSessionKeyRegistration | null> {
    const claims = decodeTestAccessToken(accessToken)
    if (claims === null) return null
    const bySid = this.sessionKeysBySid.get(claims.sid)
    if (bySid !== undefined) return bySid
    if (this.sessionKeysByToken.has(accessToken)) {
      return this.sessionKeysByToken.get(accessToken) ?? null
    }

    const registration = await registerTestSessionKey({
      accessToken,
      deviceId: this.serverDeviceIdValue,
      call: async (method, path, body) => {
        const res = await this.request({
          method,
          path,
          body,
          headers: { authorization: `Bearer ${accessToken}` },
          sign: false,
        })
        return { status: res.status, body: res.body }
      },
    })
    this.sessionKeysByToken.set(accessToken, registration)
    if (registration !== null) this.sessionKeysBySid.set(claims.sid, registration)
    return registration
  }

  /** 低层请求：供负路径 / 握手使用；默认按当前登录态决定签名因子 */
  async request(options: RequestOptions): Promise<ServerE2eHttpResponse> {
    const url = new URL(this.apiPath(options.path), this.baseUrl)
    const headers: Record<string, string> = {
      'user-agent': this.userAgent,
      'x-fingerprint': this.fingerprint,
      ...(this.options.forwardedFor === undefined
        ? {}
        : { 'x-forwarded-for': this.options.forwardedFor }),
      ...options.headers,
    }

    if (options.body !== undefined) {
      headers['content-type'] = 'application/json'
    }

    if (options.sign === true) {
      if (this.aesKey === '') {
        throw new Error('[server-e2e-client] 签名握手未完成：aesKey 缺失')
      }

      // v3-only：已登录且有 sk1 → v3（canonical 含 sid）；否则（匿名 / MFA-pending / 无 sk1）→
      // 设备 pk1 的 v3-pre（canonical 含 deviceId）。无 v2 回退。
      const ticketId =
        options.headers?.['X-Sign-Ticket'] ?? options.headers?.['x-sign-ticket'] ?? undefined
      const accessToken = this.auth?.accessToken
      const session = accessToken === undefined ? null : await this.ensureSessionKey(accessToken)
      const signed = buildSignV3TestHeaders({
        method: options.method,
        url: `${url.pathname}${url.search}`,
        body: options.body,
        key: session?.key ?? this.preAuthKey,
        ...(session === null ? { deviceId: this.serverDeviceIdValue } : { sid: session.sid }),
        ...(ticketId === undefined || ticketId === '' ? {} : { ticketId }),
        ua: this.userAgent,
        apiPrefix: this.options.apiPrefix,
        apiVersion: this.options.apiVersion,
      })
      for (const [name, value] of Object.entries(signed.headers)) headers[name] = value
    }

    if (options.sendCookies !== false && this.cookies.size > 0) {
      headers.cookie = [...this.cookies.entries()]
        .map(([key, value]) => `${key}=${value}`)
        .join('; ')
    }

    if (this.auth !== null) {
      headers.authorization = `Bearer ${this.auth.accessToken}`
    }

    const response = await fetch(url, {
      method: options.method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: 'manual',
    })

    if (options.captureCookies !== false) {
      this.captureCookies(response)
    }

    const text = await response.text()
    let body: unknown = null
    if (text !== '') {
      try {
        body = JSON.parse(text)
      } catch {
        body = text
      }
    }

    return { status: response.status, body, headers: response.headers }
  }

  /** 匿名（单因子签名） */
  async anon(
    method: RequestOptions['method'],
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ServerE2eHttpResponse> {
    return this.request({ method, path, body, headers, sign: true })
  }

  /** 已登录（Sign v3 会话签名 + Authorization） */
  async root(
    method: RequestOptions['method'],
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ServerE2eHttpResponse> {
    if (this.auth === null) {
      throw new Error('[server-e2e-client] root() 需要先 setAuth()')
    }
    const response = await this.request({ method, path, body, headers, sign: true })
    // 一次性 ticket（替代旧 15 分钟授权）：既有 server-e2e 用例不测 step-up 因子，
    // 用与 api-spec 同构的测试夹具补票并重放一次；不改变 guard 的绑定/原子消费校验。
    if (
      this.options.sensitiveAutoStepUp !== false &&
      headers?.['X-Sign-Ticket'] === undefined &&
      response.status === 200
    ) {
      const responseBody = response.body as { code?: unknown } | null
      if (
        responseBody !== null &&
        typeof responseBody === 'object' &&
        responseBody.code === 40119
      ) {
        const challengeId = challengeIdOfServerE2eResponse(response.body)
        if (challengeId !== null) {
          const ticket = await issueSensitiveTicketFromChallengeForServerE2E(challengeId)
          if (ticket !== null) {
            return this.request({
              method,
              path,
              body,
              headers: { ...(headers ?? {}), 'X-Sign-Ticket': ticket },
              sign: true,
            })
          }
        }
      }
    }
    return response
  }

  /**
   * 创建客户端并完成真实三步引导：设备登记 → CAP PoW 求解 → RSA/aesKey 签名握手。
   * 端点与顺序见 `test/api/helpers/api-client.ts`（本客户端只换成真实 fetch）。
   */
  static async create(
    baseUrl: string,
    options: ServerE2eApiClientOptions,
  ): Promise<ServerE2eApiClient> {
    const client = new ServerE2eApiClient(baseUrl, options)

    const deviceResponse = await client.request({
      method: 'POST',
      path: '/system/device/initial',
      body: {
        deviceInfo: {},
        hardwareInfo: {},
        sr: { height: 1080, width: 1920 },
        vp: { height: 900, width: 1600 },
        private: false,
      },
      sign: false,
    })
    const deviceBody = envelopeOf<{ deviceId: string }>(deviceResponse.body)
    if (deviceResponse.status !== 200 || deviceBody.code !== 20000) {
      throw new Error(
        `[server-e2e-client] device initial 失败：HTTP ${deviceResponse.status} ` +
          `code=${String(deviceBody.code)} msg=${String(deviceBody.msg ?? '')}`,
      )
    }

    const deviceId = deviceBody.data?.deviceId
    if (typeof deviceId !== 'string' || deviceId === '') {
      throw new Error('[server-e2e-client] device initial 响应缺少 deviceId')
    }
    client.serverDeviceIdValue = deviceId

    const challengeResponse = await client.request({
      method: 'POST',
      path: '/security/cap/challenge',
      sign: false,
    })
    const challenge = challengeResponse.body as {
      challenge: { c: number; s: number; d: number }
      token: string
      expires: number
    }
    if (challenge?.challenge === undefined || challenge.token === undefined) {
      throw new Error(
        `[server-e2e-client] cap challenge 响应异常：HTTP ${challengeResponse.status} ` +
          `body=${JSON.stringify(challengeResponse.body)}`,
      )
    }
    const solutions = solveCapChallenge(challenge.challenge, challenge.token)

    const redeemResponse = await client.request({
      method: 'POST',
      path: '/security/cap/redeem',
      body: { token: challenge.token, solutions },
      sign: false,
    })
    const redeem = redeemResponse.body as { success?: boolean; message?: string }
    if (redeem?.success !== true) {
      throw new Error(
        `[server-e2e-client] cap redeem 失败：HTTP ${redeemResponse.status} ` +
          `body=${JSON.stringify(redeemResponse.body)}`,
      )
    }

    // R2 PoP：challenge → 私钥解出 nonce → initial 带证明；同时把设备级 pre-auth P-256
    // （v3-pre `pk1-`）的登记 PoP 绑定进同一次握手（匿名 v3-pre 请求依赖它）。
    const signChallengeResponse = await client.request({
      method: 'POST',
      path: '/security/sign/challenge',
      body: {
        rsaPubKey: client.rsa.publicKeyPem,
        force: false,
        preAuthKey: {
          kid: client.preAuthKey.kid,
          alg: 'ES256',
          publicKey: client.preAuthKey.spki,
        },
      },
      sign: false,
    })
    const signChallengeBody = envelopeOf<{
      challengeId: string
      challenge: string
      issuedAt?: number
      expiresAt?: number
    }>(signChallengeResponse.body)
    if (signChallengeBody.code !== 20000 || signChallengeBody.data === undefined) {
      throw new Error(
        `[server-e2e-client] sign challenge 失败：HTTP ${signChallengeResponse.status} ` +
          `code=${String(signChallengeBody.code)}`,
      )
    }

    const initialNonce = decryptSignInitialChallenge(
      client.rsa.privateKeyPem,
      signChallengeBody.data.challenge,
    )
    const expiresAt = signChallengeBody.data.expiresAt ?? Date.now() + 120_000
    const preAuthRegistration = buildTestPreAuthKeyRegistration({
      key: client.preAuthKey,
      deviceId: client.serverDeviceIdValue,
      challengeId: signChallengeBody.data.challengeId,
      nonce: initialNonce,
      issuedAt: signChallengeBody.data.issuedAt ?? expiresAt - 120_000,
      expiresAt,
    })
    const signInitialResponse = await client.request({
      method: 'POST',
      path: '/security/sign/initial',
      body: {
        rsaPubKey: client.rsa.publicKeyPem,
        force: false,
        challengeId: signChallengeBody.data.challengeId,
        nonce: initialNonce,
        preAuthKey: preAuthRegistration,
      },
      sign: false,
    })
    const signInitialBody = envelopeOf(signInitialResponse.body)
    if (signInitialBody.code !== 20000) {
      throw new Error(
        `[server-e2e-client] sign initial 失败：HTTP ${signInitialResponse.status} ` +
          `code=${String(signInitialBody.code)}`,
      )
    }

    const aesKeyResponse = await client.request({
      method: 'POST',
      path: '/security/sign/aes-key',
      sign: false,
    })
    const aesKeyBody = envelopeOf<{ aesKey: string; hkdfInfo: string }>(aesKeyResponse.body)
    if (aesKeyBody.code !== 20000 || aesKeyBody.data === undefined) {
      throw new Error(
        `[server-e2e-client] sign aes-key 失败：HTTP ${aesKeyResponse.status} ` +
          `code=${String(aesKeyBody.code)}`,
      )
    }

    client.aesKey = decryptAesKeyEnvelope(client.rsa.privateKeyPem, aesKeyBody.data.aesKey)

    return client
  }

  /**
   * 真实 OPAQUE 登录（不抛业务错误版）：login/start → 客户端 finishLogin → login/finish。
   * `clientTypeHeader` 用于负路径（非法端 / 跨 realm）；成功路径不传（服务端默认 admin-web）。
   */
  async attemptOpaqueLogin(input: {
    userName: string
    password: string
    clientTypeHeader?: string
  }): Promise<{ code: number; tokens: ServerE2eAuthTokens | null }> {
    const opaque = await loadOpaqueClient()
    const extraHeaders: Record<string, string> =
      input.clientTypeHeader === undefined ? {} : { 'x-client-type': input.clientTypeHeader }

    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
      password: input.password,
    })

    const startResponse = await this.anon(
      'POST',
      '/auth/opaque/user/login/start',
      { userName: input.userName, start: startLoginRequest },
      extraHeaders,
    )
    const startBody = envelopeOf<string>(startResponse.body)
    if (startBody.code !== 20000) {
      return { code: startBody.code, tokens: null }
    }

    const loginResult = opaque.client.finishLogin({
      clientLoginState,
      loginResponse: startBody.data,
      password: input.password,
      identifiers: {
        client: input.userName,
        server: this.options.opaqueServerIdentifier,
      },
    })
    if (loginResult === undefined || loginResult === null) {
      throw new Error('[server-e2e-client] opaque 客户端 finishLogin 返回空')
    }

    const finishResponse = await this.anon(
      'POST',
      '/auth/opaque/user/login/finish',
      { userName: input.userName, finish: loginResult.finishLoginRequest },
      extraHeaders,
    )
    const finishBody = envelopeOf<{
      accessToken: string
      sessionKey: string
      refreshToken?: string
    }>(finishResponse.body)
    if (finishBody.code !== 20000 || finishBody.data === undefined) {
      return { code: finishBody.code, tokens: null }
    }

    return {
      code: finishBody.code,
      tokens: {
        accessToken: finishBody.data.accessToken,
        sessionKey: finishBody.data.sessionKey,
        ...(typeof finishBody.data.refreshToken === 'string'
          ? { refreshToken: finishBody.data.refreshToken }
          : {}),
      },
    }
  }

  /** 成功登录（失败抛错）；成功后自动 setAuth。clientTypeHeader 用于 admin-desktop 等端登录 */
  async loginWithOpaque(input: {
    userName: string
    password: string
    clientTypeHeader?: string
  }): Promise<ServerE2eAuthTokens> {
    if (this.auth !== null) {
      throw new Error('[server-e2e-client] 登录链要求匿名客户端：先 setAuth(null)')
    }

    const attempt = await this.attemptOpaqueLogin(input)
    if (attempt.code !== 20000 || attempt.tokens === null) {
      throw new Error(`[server-e2e-client] OPAQUE 登录失败：code=${attempt.code}`)
    }

    this.setAuth(attempt.tokens)
    return attempt.tokens
  }

  /** 用 RT cookie 轮换 AT（真实 `/auth/refresh`）；返回新 AT */
  async refresh(): Promise<string> {
    if (this.auth === null) {
      throw new Error('[server-e2e-client] refresh() 需要先登录')
    }

    const response = await this.root('POST', '/auth/refresh')
    const body = envelopeOf<{ accessToken: string }>(response.body)
    if (body.code !== 20000 || body.data?.accessToken === undefined) {
      throw new Error(
        `[server-e2e-client] refresh 失败：HTTP ${response.status} code=${String(body.code)}`,
      )
    }

    this.auth = { ...this.auth, accessToken: body.data.accessToken }
    return body.data.accessToken
  }

  /** 只读解码 AT payload（测试侧不验签） */
  static decodeAccessToken(accessToken: string): Record<string, unknown> {
    return JSON.parse(
      Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>
  }

  private captureCookies(response: Response): void {
    const setCookies = response.headers.getSetCookie?.() ?? []
    for (const raw of setCookies) {
      const [pair = ''] = raw.split(';')
      const index = pair.indexOf('=')
      if (index > 0) {
        this.cookies.set(pair.slice(0, index), pair.slice(index + 1))
      }
    }
  }
}

/** 健康探针（裸 Express 路由，不带 API 前缀 / 签名 / cookie） */
export async function fetchHealth(
  baseUrl: string,
  path: '/health/live' | '/health/ready' = '/health/ready',
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(5_000) })
  const text = await response.text()
  let body: unknown = null
  try {
    body = text === '' ? null : JSON.parse(text)
  } catch {
    body = text
  }
  return { status: response.status, body }
}
