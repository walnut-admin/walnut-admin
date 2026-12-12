import { createHmac } from 'node:crypto'

import type { ServerE2eHttpResponse } from './client'
import { ADMIN_MOBILE_SIGN_UA } from '@walnut/utils/sign-raw'
import {
  buildSignRaw,
  generateNonce,
  WALNUT_TEST_USER_AGENT,
} from '../../api/helpers/sign-handshake'
import { loadOpaqueClient } from './client'

/**
 * 真实 server e2e 的 **admin-mobile 无 cookie 客户端**（M0b）。
 *
 * 刻意不复用 `ServerE2eApiClient` 的 cookie / RSA 握手：admin-mobile 是原生端，
 * 没有 cookie jar、不跑 cap.js，登录入口按 `@NativePreAuth` 免签；登录后只走
 * `x-device-id` + body RT + per-session signKey（HMAC）。本客户端把这条真实通道
 * 完整走一遍，用来证明服务端不是「因为带了浏览器凭据才放行」。
 */
export interface ServerE2eNativeClientOptions {
  apiPrefix: string
  apiVersion: string
  /** OPAQUE server identifier —— 与服务端 `app.name` 同源 */
  opaqueServerIdentifier: string
  forwardedFor?: string
  userAgent?: string
}

export interface ServerE2eNativeSession {
  accessToken: string
  sessionKey: string
  /** RT jti（admin-mobile 行必须回 body；没有 cookie） */
  refreshToken: string
}

interface NativeRequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
  headers?: Record<string, string>
  /** true = 带 Authorization（已登录） */
  auth?: boolean
  /** true = 生成 native signKey HMAC 头（登录后的受保护端点） */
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
  private signKey = ''
  private signKeyId = ''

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
      'x-client-type': 'admin-mobile',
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

  private stripApiPrefix(path: string): string {
    const prefix = `/${this.options.apiPrefix}/v${this.options.apiVersion}`
    return path.startsWith(prefix) ? path.slice(prefix.length) || '/' : path
  }

  async request(options: NativeRequestOptions): Promise<ServerE2eHttpResponse> {
    const headers: Record<string, string> = {
      'user-agent': this.options.userAgent ?? WALNUT_TEST_USER_AGENT,
      'x-client-type': 'admin-mobile',
      'x-device-id': this.deviceId,
      ...(this.options.forwardedFor === undefined
        ? {}
        : { 'x-forwarded-for': this.options.forwardedFor }),
      ...options.headers,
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
      if (this.session === null || this.signKey === '' || this.signKeyId === '') {
        throw new Error('[native-client] sign request 需要先登录并取得 signKey')
      }

      const timestamp = Date.now()
      const nonce = generateNonce()
      const raw = buildSignRaw({
        method: options.method,
        routePath: this.stripApiPrefix(this.apiPath(options.path)),
        body: options.body,
        timestamp,
        nonce,
        ua: ADMIN_MOBILE_SIGN_UA,
      })

      headers['x-sign-mode'] = 'native'
      headers['x-sign-key-id'] = this.signKeyId
      headers['x-sign'] = createHmac('sha256', this.signKey).update(raw, 'utf8').digest('hex')
      headers['x-nonce'] = nonce
      headers['x-timestamp'] = String(timestamp)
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

    return { status: response.status, body, headers: response.headers }
  }

  /** 匿名（无 Authorization / 无签名）：登录入口与 signKey 签发端点 */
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

  /** 已登录 + native signKey 签名（受保护端点） */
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

  setSignKey(issued: { signKey: string; signKeyId: string }): void {
    this.signKey = issued.signKey
    this.signKeyId = issued.signKeyId
  }

  /** 真实 OPAQUE 登录（admin-mobile，无 cookie / 无 CAP / 无签名） */
  async loginWithOpaque(userName: string, password: string): Promise<ServerE2eNativeSession> {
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

  /** 登录后签发 per-session signKey（SignFree + CapFree + 要求 AT/Device） */
  async issueSignKey(): Promise<{ signKey: string; signKeyId: string }> {
    if (this.session === null) {
      throw new Error('[native-client] issueSignKey 需要先登录')
    }

    const response = await this.authed('POST', '/security/sign/miniapp/key')
    const body = response.body as Envelope<{ signKey?: string; signKeyId?: string }>
    if (
      body.code !== 20000 ||
      typeof body.data?.signKey !== 'string' ||
      typeof body.data?.signKeyId !== 'string'
    ) {
      throw new Error(`[native-client] signKey 签发失败：code=${String(body.code)}`)
    }

    this.setSignKey({ signKey: body.data.signKey, signKeyId: body.data.signKeyId })
    return { signKey: body.data.signKey, signKeyId: body.data.signKeyId }
  }

  /** body RT 刷新（admin-mobile 没有 cookie）；SignFree，但仍要求设备与 RT 归属 */
  async refresh(): Promise<{ accessToken: string; refreshToken: string }> {
    if (this.session === null) {
      throw new Error('[native-client] refresh 需要先登录')
    }

    const response = await this.anon('POST', '/auth/refresh', {
      refreshToken: this.session.refreshToken,
      clientType: 'admin-mobile',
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
