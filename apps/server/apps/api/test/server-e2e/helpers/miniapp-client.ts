import { createHmac } from 'node:crypto'

import type { ServerE2eHttpResponse } from './client'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import {
  buildSignRaw,
  generateNonce,
  WALNUT_TEST_USER_AGENT,
} from '../../api/helpers/sign-handshake'

/**
 * 真实 server e2e 的 **miniapp 无 cookie 客户端**（B4）。
 *
 * 与 native-client（无 cookie 原生客户端）同形但独立：`x-client-type: miniapp`、
 * per-session signKey 走 `/security/sign/miniapp/key`，签名 UA 用 `MINIAPP_SIGN_UA`。
 * 刻意不共享 M0b helper，避免两个并行批次互相改同一个测试夹具。
 */
export interface ServerE2eMiniAppClientOptions {
  apiPrefix: string
  apiVersion: string
  forwardedFor?: string
  userAgent?: string
}

export interface ServerE2eMiniAppSession {
  accessToken: string
  sessionKey: string
  refreshToken: string
}

interface MiniAppRequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
  headers?: Record<string, string>
  auth?: boolean
  sign?: boolean
}

interface Envelope<T = unknown> {
  code: number
  data: T
  msg?: string
}

export class ServerE2eMiniAppClient {
  private readonly deviceId: string
  private session: ServerE2eMiniAppSession | null = null
  private signKey = ''
  private signKeyId = ''

  private constructor(
    private readonly baseUrl: string,
    private readonly options: ServerE2eMiniAppClientOptions,
    deviceId: string,
  ) {
    this.deviceId = deviceId
  }

  static async create(
    baseUrl: string,
    options: ServerE2eMiniAppClientOptions,
  ): Promise<ServerE2eMiniAppClient> {
    const headers: Record<string, string> = {
      'user-agent': options.userAgent ?? WALNUT_TEST_USER_AGENT,
      'x-client-type': 'miniapp',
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
    if (body.code !== 20000 || typeof body.data?.deviceId !== 'string') {
      throw new Error(
        `[miniapp-client] device initial 失败：HTTP ${response.status} code=${String(body.code)}`,
      )
    }

    return new ServerE2eMiniAppClient(baseUrl, options, body.data.deviceId)
  }

  get serverDeviceId(): string {
    return this.deviceId
  }

  get currentSession(): ServerE2eMiniAppSession | null {
    return this.session
  }

  apiPath(path: string): string {
    return `/${this.options.apiPrefix}/v${this.options.apiVersion}${path}`
  }

  private stripApiPrefix(path: string): string {
    const prefix = `/${this.options.apiPrefix}/v${this.options.apiVersion}`
    return path.startsWith(prefix) ? path.slice(prefix.length) || '/' : path
  }

  async request(options: MiniAppRequestOptions): Promise<ServerE2eHttpResponse> {
    const headers: Record<string, string> = {
      'user-agent': this.options.userAgent ?? WALNUT_TEST_USER_AGENT,
      'x-client-type': 'miniapp',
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
        throw new Error('[miniapp-client] auth request 需要先登录')
      }
      headers.authorization = `Bearer ${this.session.accessToken}`
    }

    if (options.sign === true) {
      if (this.session === null || this.signKey === '' || this.signKeyId === '') {
        throw new Error('[miniapp-client] sign request 需要先登录并取得 signKey')
      }

      const timestamp = Date.now()
      const nonce = generateNonce()
      const raw = buildSignRaw({
        method: options.method,
        routePath: this.stripApiPrefix(this.apiPath(options.path)),
        body: options.body,
        timestamp,
        nonce,
        ua: MINIAPP_SIGN_UA,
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

  async anon(
    method: MiniAppRequestOptions['method'],
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ServerE2eHttpResponse> {
    return this.request({ method, path, body, headers })
  }

  async authed(
    method: MiniAppRequestOptions['method'],
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ServerE2eHttpResponse> {
    return this.request({ method, path, body, headers, auth: true })
  }

  async signed(
    method: MiniAppRequestOptions['method'],
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ServerE2eHttpResponse> {
    return this.request({ method, path, body, headers, auth: true, sign: true })
  }

  setSession(session: ServerE2eMiniAppSession | null): void {
    this.session = session
  }

  /** 登录后签发 per-session signKey（SignFree + CapFree，要求 AT/Device） */
  async issueSignKey(): Promise<{ signKey: string; signKeyId: string }> {
    if (this.session === null) {
      throw new Error('[miniapp-client] issueSignKey 需要先登录')
    }

    const response = await this.authed('POST', '/security/sign/miniapp/key')
    const body = response.body as Envelope<{ signKey?: string; signKeyId?: string }>
    if (
      body.code !== 20000 ||
      typeof body.data?.signKey !== 'string' ||
      typeof body.data?.signKeyId !== 'string'
    ) {
      throw new Error(`[miniapp-client] signKey 签发失败：code=${String(body.code)}`)
    }

    this.signKey = body.data.signKey
    this.signKeyId = body.data.signKeyId
    return { signKey: body.data.signKey, signKeyId: body.data.signKeyId }
  }
}

/** 业务码（统一异常壳是 HTTP 200 + body.code；负路径也可能直接给 HTTP 状态） */
export function miniAppCodeOf(response: ServerE2eHttpResponse): number {
  const body = response.body as Envelope | null
  return typeof body?.code === 'number' ? body.code : response.status
}
