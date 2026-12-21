import type { TestSessionKeyRegistration } from '../../api/helpers/sign-handshake'
import type { ServerE2eHttpResponse } from './client'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import {
  buildSignV3TestHeaders,
  decodeTestAccessToken,
  registerTestSessionKey,
  solveCapChallenge,
  WALNUT_TEST_USER_AGENT,
} from '../../api/helpers/sign-handshake'
import { loadOpaqueClient } from './client'
import { performNativeSignHandshake } from './native-sign-handshake'

/**
 * 真实 server e2e 的 **原生载体无 cookie 客户端**（miniapp / mobile-app）。
 *
 * 刻意不复用 ServerE2eApiClient：原生端没有 cookie jar；登录入口按
 * `@NativePreAuth` 免签，登录后走 `x-device-id` + body RT + 设备 RSA/browser-style 签名。
 * 四端（含 miniapp 的 cap-wx / mobile-app 的 cap-js）走标准 CAP：
 * CAP 错误时本地求解一次并以 X-Cap-Token 重试。
 */

const CAP_RETRY_CODES: ReadonlySet<number> = new Set([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_BOT_VERIFY_FAILED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
])
export type ServerE2eNativeClientType = 'miniapp' | 'mobile-app'

export interface ServerE2eNativeClientOptions {
  apiPrefix: string
  apiVersion: string
  /** 载体：miniapp / mobile-app（同一 native 通道，只有 x-client-type 不同） */
  clientType: ServerE2eNativeClientType
  /** OPAQUE server identifier —— 与服务端 `app.name` 同源（仅 app 账号 OPAQUE 用） */
  opaqueServerIdentifier?: string
  forwardedFor?: string
  userAgent?: string
}

export interface ServerE2eNativeSession {
  accessToken: string
  sessionKey: string
  /** RT jti（原生行必须回 body；没有 cookie） */
  refreshToken: string
}

interface NativeRequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
  headers?: Record<string, string>
  /** true = 带 Authorization（已登录） */
  auth?: boolean
  /** true = 生成 Sign v3 会话签名头（登录并完成签名握手 / sk1 登记后的受保护端点） */
  sign?: boolean
}

interface Envelope<T = unknown> {
  code: number
  data: T
  msg?: string
}

export class ServerE2eNativeClient {
  private readonly deviceId: string
  private session: ServerE2eNativeSession | null = null
  private aesKey = ''
  private hkdfInfo = ''
  private capToken = ''
  /** 已登记 sk1（按 sid 复用：刷新 AT 同 sid 不重登记）；失败按 AT 记一次，防 pending 重复打。 */
  private readonly sessionKeysBySid = new Map<string, TestSessionKeyRegistration>()
  private readonly sessionKeyFailedTokens = new Set<string>()

  private constructor(
    private readonly baseUrl: string,
    private readonly options: ServerE2eNativeClientOptions,
    deviceId: string,
  ) {
    this.deviceId = deviceId
  }

  static async create(
    baseUrl: string,
    options: ServerE2eNativeClientOptions,
  ): Promise<ServerE2eNativeClient> {
    const headers: Record<string, string> = {
      'user-agent': options.userAgent ?? WALNUT_TEST_USER_AGENT,
      'x-client-type': options.clientType,
    }
    if (options.forwardedFor !== undefined) {
      headers['x-forwarded-for'] = options.forwardedFor
    }

    const response = await fetch(
      new URL(`/${options.apiPrefix}/v${options.apiVersion}/system/device/initial`, baseUrl),
      {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          deviceInfo: {},
          hardwareInfo: {},
          sr: { height: 1080, width: 1920 },
          vp: { height: 900, width: 1600 },
          private: false,
        }),
      },
    )

    const body = (await response.json()) as Envelope<{ deviceId?: string }>
    if (
      body.code !== 20000 ||
      typeof body.data?.deviceId !== 'string' ||
      body.data.deviceId === ''
    ) {
      throw new Error(
        `[native-client] device initial 失败：HTTP ${response.status} code=${String(body.code)}`,
      )
    }

    return new ServerE2eNativeClient(baseUrl, options, body.data.deviceId)
  }

  get declaredClientType(): ServerE2eNativeClientType {
    return this.options.clientType
  }

  get serverDeviceId(): string {
    return this.deviceId
  }

  get currentSession(): ServerE2eNativeSession | null {
    return this.session
  }

  /** `/{prefix}/v{version}` + 路径 */
  apiPath(path: string): string {
    return `/${this.options.apiPrefix}/v${this.options.apiVersion}${path}`
  }

  private baseHeaders(): Record<string, string> {
    return {
      'user-agent': this.options.userAgent ?? WALNUT_TEST_USER_AGENT,
      'x-client-type': this.options.clientType,
      ...(this.options.forwardedFor === undefined
        ? {}
        : { 'x-forwarded-for': this.options.forwardedFor }),
    }
  }

  private async solveCapToken(): Promise<void> {
    const challengeRes = await fetch(
      new URL(`${this.apiPath('/security/cap/challenge')}`, this.baseUrl),
      { method: 'POST', headers: this.baseHeaders() },
    )
    const challenge = (await challengeRes.json()) as {
      challenge?: { c: number; s: number; d: number }
      token?: string
    }
    if (challenge.challenge === undefined || typeof challenge.token !== 'string') {
      throw new Error('[native-client] cap challenge 响应异常')
    }
    const solutions = solveCapChallenge(challenge.challenge, challenge.token)
    const redeemRes = await fetch(new URL(this.apiPath('/security/cap/redeem'), this.baseUrl), {
      method: 'POST',
      headers: { ...this.baseHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ token: challenge.token, solutions }),
    })
    const redeemed = (await redeemRes.json()) as { success?: boolean; token?: string }
    if (redeemed.success !== true || typeof redeemed.token !== 'string') {
      throw new Error('[native-client] cap redeem 失败')
    }
    this.capToken = redeemed.token
  }

  async request(options: NativeRequestOptions): Promise<ServerE2eHttpResponse> {
    const capBypass = options.path.startsWith('/security/cap')
    let retriedCap = false

    for (;;) {
      const headers: Record<string, string> = {
        ...this.baseHeaders(),
        'x-device-id': this.deviceId,
        ...options.headers,
      }

      if (this.capToken !== '' && !capBypass) {
        headers['x-cap-token'] = this.capToken
      }

      if (options.body !== undefined) {
        headers['content-type'] = 'application/json'
      }

      if (options.auth === true) {
        if (this.session === null) {
          throw new Error('[native-client] auth request 需要先登录')
        }
        headers.authorization = `Bearer ${this.session.accessToken}`
      }

      if (options.sign === true) {
        if (this.session === null || this.aesKey === '') {
          throw new Error('[native-client] sign request 需要先登录并完成签名握手')
        }

        // v3-only：已登记 sk1 → v3；原生载体无 pk1，登记被拒（MFA-pending / 无有效会话）时不发
        // 签名头（受保护端点由 MFA/Sign guard 拒绝，SignFree 的 MFA 端点仍可完成）；UA 固定
        // MINIAPP_SIGN_UA（与真实请求头 user-agent 无关）。
        const ticketId =
          options.headers?.['X-Sign-Ticket'] ?? options.headers?.['x-sign-ticket'] ?? undefined
        const registration = await this.ensureSessionKey()
        if (registration !== null) {
          const signed = buildSignV3TestHeaders({
            method: options.method,
            url: this.apiPath(options.path),
            body: options.body,
            key: registration.key,
            sid: registration.sid,
            ...(ticketId === undefined || ticketId === '' ? {} : { ticketId }),
            ua: MINIAPP_SIGN_UA,
            apiPrefix: this.options.apiPrefix,
            apiVersion: this.options.apiVersion,
          })
          for (const [name, value] of Object.entries(signed.headers)) headers[name] = value
        }
      }

      const response = await fetch(new URL(this.apiPath(options.path), this.baseUrl), {
        method: options.method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: 'manual',
      })

      const text = await response.text()
      let body: unknown = null
      if (text !== '') {
        try {
          body = JSON.parse(text)
        } catch {
          body = text
        }
      }

      const code = (body as { code?: unknown } | null)?.code
      if (!retriedCap && !capBypass && typeof code === 'number' && CAP_RETRY_CODES.has(code)) {
        retriedCap = true
        await this.solveCapToken()
        continue
      }

      return { status: response.status, body, headers: response.headers }
    }
  }

  /** 匿名（无 Authorization / 无签名）：登录入口与 sign-free 引导端点 */
  async anon(
    method: NativeRequestOptions['method'],
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ServerE2eHttpResponse> {
    return this.request({ method, path, body, headers })
  }

  /** 已登录但免签（SignFree 端点，如 refresh） */
  async authed(
    method: NativeRequestOptions['method'],
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ServerE2eHttpResponse> {
    return this.request({ method, path, body, headers, auth: true })
  }

  /** 已登录 + Sign v3 会话签名（受保护端点） */
  async signed(
    method: NativeRequestOptions['method'],
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ServerE2eHttpResponse> {
    return this.request({ method, path, body, headers, auth: true, sign: true })
  }

  setSession(session: ServerE2eNativeSession | null): void {
    this.session = session
  }

  /**
   * 懒登记当前会话 sk1（真实 challenge → PoP → register；两者 SignFree，走同一无 cookie 通道）。
   * 返回 null：登记被拒（MFA-pending / 旧会话）→ 调用方不发签名头。
   */
  private async ensureSessionKey(): Promise<TestSessionKeyRegistration | null> {
    if (this.session === null) return null
    const token = this.session.accessToken
    const claims = decodeTestAccessToken(token)
    if (claims === null) return null
    const cached = this.sessionKeysBySid.get(claims.sid)
    if (cached !== undefined) return cached
    if (this.sessionKeyFailedTokens.has(token)) return null

    const registration = await registerTestSessionKey({
      accessToken: token,
      deviceId: this.deviceId,
      call: async (method, path, body) => {
        const res = await this.request({ method, path, body, auth: true })
        return { status: res.status, body: res.body }
      },
    })
    if (registration === null) this.sessionKeyFailedTokens.add(token)
    else this.sessionKeysBySid.set(claims.sid, registration)
    return registration
  }

  /** 真实 OPAQUE 登录（仅 app 账号的原生入口；admin 账号走 OTP + MFA） */
  async loginWithOpaque(userName: string, password: string): Promise<ServerE2eNativeSession> {
    if (this.options.opaqueServerIdentifier === undefined) {
      throw new Error('[native-client] loginWithOpaque 需要 opaqueServerIdentifier')
    }
    const opaque = await loadOpaqueClient()
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password })

    const start = await this.anon('POST', '/auth/opaque/user/login/start', {
      userName,
      start: startLoginRequest,
    })
    const startBody = start.body as Envelope<string>
    if (startBody.code !== 20000) {
      throw new Error(`[native-client] OPAQUE start 失败：code=${String(startBody.code)}`)
    }

    const loginResult = opaque.client.finishLogin({
      clientLoginState,
      loginResponse: startBody.data,
      password,
      identifiers: { client: userName, server: this.options.opaqueServerIdentifier },
    })
    if (loginResult === undefined || loginResult === null) {
      throw new Error('[native-client] OPAQUE 客户端 finishLogin 返回空')
    }

    const finish = await this.anon('POST', '/auth/opaque/user/login/finish', {
      userName,
      finish: loginResult.finishLoginRequest,
    })
    const finishBody = finish.body as Envelope<{
      accessToken?: string
      sessionKey?: string
      refreshToken?: string
    }>
    if (
      finishBody.code !== 20000 ||
      typeof finishBody.data?.accessToken !== 'string' ||
      typeof finishBody.data?.sessionKey !== 'string' ||
      typeof finishBody.data?.refreshToken !== 'string'
    ) {
      throw new Error(`[native-client] OPAQUE finish 失败：code=${String(finishBody.code)}`)
    }

    this.session = {
      accessToken: finishBody.data.accessToken,
      sessionKey: finishBody.data.sessionKey,
      refreshToken: finishBody.data.refreshToken,
    }
    return this.session
  }

  /**
   * 登录后完成设备 RSA/browser-style 签名握手（幂等：同一客户端只握手一次）。
   * AT 绑定 `x-device-id`；sign 端点 SignFree/CapFree，MFA 完成前也可握手。
   */
  async ensureSignHandshake(): Promise<{ aesKey: string; hkdfInfo: string }> {
    if (this.session === null) {
      throw new Error('[native-client] ensureSignHandshake 需要先登录')
    }

    if (this.aesKey === '') {
      const material = await performNativeSignHandshake({
        label: 'native-client',
        call: async (method, path, body, headers) => this.authed(method, path, body, headers),
      })
      this.aesKey = material.aesKey
      this.hkdfInfo = material.hkdfInfo
    }

    return { aesKey: this.aesKey, hkdfInfo: this.hkdfInfo }
  }

  /** body RT 刷新（原生端没有 cookie）；SignFree，但仍要求设备与 RT 归属 */
  async refresh(): Promise<{ accessToken: string; refreshToken: string }> {
    if (this.session === null) {
      throw new Error('[native-client] refresh 需要先登录')
    }

    const response = await this.anon('POST', '/auth/refresh', {
      refreshToken: this.session.refreshToken,
      clientType: this.options.clientType,
    })
    const body = response.body as Envelope<{ accessToken?: string; refreshToken?: string }>
    if (
      body.code !== 20000 ||
      typeof body.data?.accessToken !== 'string' ||
      typeof body.data?.refreshToken !== 'string'
    ) {
      throw new Error(`[native-client] refresh 失败：code=${String(body.code)}`)
    }

    this.session = {
      ...this.session,
      accessToken: body.data.accessToken,
      refreshToken: body.data.refreshToken,
    }
    return { accessToken: body.data.accessToken, refreshToken: body.data.refreshToken }
  }
}

/** 业务码（统一异常壳是 HTTP 200 + body.code；负路径也可能直接给 HTTP 状态） */
export function nativeCodeOf(response: ServerE2eHttpResponse): number {
  const body = response.body as Envelope | null
  return typeof body?.code === 'number' ? body.code : response.status
}
