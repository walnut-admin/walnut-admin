import type { IWalnutAdminDesktopHello } from '@walnut/contract/desktop'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import {
  DESKTOP_LOCAL_PROTOCOL,
  WalnutAdminDesktopLocalClient,
  WalnutAdminDesktopLocalPaths,
} from '@walnut/contract/desktop'

/**
 * 桌面 loopback 的本地发现面（ADR 0042 Decision 2 / 3）：只读握手、唤醒、运维冒烟。
 *
 * 三个端点都不判身份、不读 / 不设 cookie、不转发上游，也不返回账号 / token / 审批结果；
 * Host / Origin / 预检 / JSON / body 上限 / 限流就是全部边界（细节见 ADR 与 H2 计划）。
 * 端口与路径的单一真源是 `@walnut/contract/desktop`；本文件只消费，不复制取值。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0042-desktop-quick-login-fixed-port-device-key.md
 */

/** `/v1/desktop` 前缀（由契约路径派生，避免与 `WalnutAdminDesktopLocalPaths` 漂移）。 */
export const LOCAL_API_PATH_PREFIX = WalnutAdminDesktopLocalPaths.HELLO.slice(
  0,
  WalnutAdminDesktopLocalPaths.HELLO.lastIndexOf('/'),
)

/** 请求体上限（ADR 0042 Decision 2）。 */
export const LOCAL_API_BODY_LIMIT_BYTES = 4 * 1024

/** 单请求超时（只作用于本地发现面，不影响静态 / 反代）。 */
export const LOCAL_API_REQUEST_TIMEOUT_MS = 2_000

/** 限流窗口与配额（按 Origin + 本地源计数，防弹窗轰炸与端口探测）。 */
export const LOCAL_API_RATE_LIMIT_WINDOW_MS = 10_000
export const LOCAL_API_RATE_LIMIT_MAX = 30

/** 未投递的 intent 最多保留条数；超出丢最旧的一条并记日志（不静默丢）。 */
export const LOCAL_API_MAX_PENDING_INTENTS = 20

/** intentId / challenge 的长度上限与字符集（与 H1 深链解析器同口径）。 */
export const LOCAL_API_PARAMETER_MAX_LENGTH = 128
const BASE64URL_PARAMETER = /^[\w-]+$/

/** preflight 缓存时长（秒）。 */
const PREFLIGHT_MAX_AGE_SECONDS = 600

/**
 * 默认 Origin 白名单：生产 admin 站点 + 开发态 admin 默认端口（3100）。
 * `DESKTOP_ADMIN_ORIGINS` 可覆盖（逗号分隔，只取 http(s) origin）。
 */
export const DEFAULT_LOCAL_API_ALLOWED_ORIGINS = [
  'https://www.walnut-admin.com',
  'http://localhost:3100',
  'http://127.0.0.1:3100',
] as const

export type LocalApiLog = (message: string) => void

/** 一次已投递到主进程的唤醒请求；只含公开值，不含 verifier / token。 */
export interface LocalIntent {
  intentId: string
  challenge: string
  /** 发起请求的 Origin；直接请求（curl / 冒烟）为 undefined。 */
  origin?: string
  /** 日志用摘要（sha256 前 8 字节），不含原始值。 */
  ref: string
  /** 主进程收到的时间（epoch ms）。 */
  receivedAt: number
}

/**
 * 主进程内的 intent 队列。
 *
 * 本批只保证「loopback 收到的公开值进入主进程队列」；确认 / 投递批次通过 `setSink`
 * 接上原生确认与 IPC（与 H1 的 `DeepLinkReceiver` 同形态：未 ready 时排队，ready 后按序 flush）。
 * 队列项在投递成功后移除；投递失败就停在该项，等下一次 `setSink` / 重试。
 */
export class LocalIntentQueue {
  private readonly pending: LocalIntent[] = []
  private readonly log: LocalApiLog
  private readonly maxPending: number
  private sink: ((intent: LocalIntent) => boolean) | null = null

  constructor(
    log: LocalApiLog = (message) => console.info(message),
    maxPending = LOCAL_API_MAX_PENDING_INTENTS,
  ) {
    this.log = log
    this.maxPending = maxPending
  }

  get pendingCount(): number {
    return this.pending.length
  }

  /** 投递通道；返回 false 表示本次没送出去（留在队列里等下一次 flush）。 */
  setSink(sink: ((intent: LocalIntent) => boolean) | null): void {
    this.sink = sink
    this.flush()
  }

  push(intent: LocalIntent): void {
    // 同一 intent 重复 POST（用户连点 / 网页重试）只保留一条；终态由确认批次负责。
    if (this.pending.some((item) => item.intentId === intent.intentId)) {
      this.log(
        `[desktop/local-api] intent duplicate ref=${intent.ref} pending=${this.pending.length}`,
      )
      return
    }

    this.pending.push(intent)
    if (this.pending.length > this.maxPending) {
      const dropped = this.pending.shift()
      if (dropped) {
        this.log(
          `[desktop/local-api] intent dropped reason=queue-full ref=${dropped.ref} pending=${this.pending.length}`,
        )
      }
    }

    this.flush()
    if (this.pending.some((item) => item.intentId === intent.intentId)) {
      this.log(`[desktop/local-api] intent queued ref=${intent.ref} pending=${this.pending.length}`)
    }
  }

  private flush(): void {
    if (!this.sink) return

    while (this.pending.length > 0) {
      const next = this.pending[0]
      if (!next) return

      let delivered = false
      try {
        delivered = this.sink(next)
      } catch {
        delivered = false
      }

      if (!delivered) {
        this.log(
          `[desktop/local-api] intent delivery-failed ref=${next.ref} pending=${this.pending.length}`,
        )
        return
      }

      this.pending.shift()
      this.log(`[desktop/local-api] intent delivered ref=${next.ref}`)
    }
  }
}

/** 主进程单例：本批只入队；确认 / 投递批次负责 `setSink` 接原生确认与 IPC。 */
export const localIntentQueue = new LocalIntentQueue()

export interface LocalApiRateLimitOptions {
  windowMs?: number
  max?: number
}

export interface LocalApiOptions {
  /** 当前 loopback 实际监听的端口（Host 精确比较；必须在 listen 之后读取）。 */
  getPort: () => number
  /** Origin 白名单；默认 {@link DEFAULT_LOCAL_API_ALLOWED_ORIGINS}。 */
  allowedOrigins?: readonly string[]
  /** 本次进程的随机实例 id；默认 `randomUUID()`（不落盘、不跨启动复用）。 */
  instanceId?: string
  /** intent 投递回调；默认推入 {@link localIntentQueue}。 */
  onIntent?: (intent: LocalIntent) => void
  log?: LocalApiLog
  /** 可注入时钟（限流窗口 / hello.ts；测试用）。 */
  now?: () => number
  rateLimit?: LocalApiRateLimitOptions
  bodyLimitBytes?: number
  requestTimeoutMs?: number
}

export interface LocalApiHandler {
  readonly instanceId: string
  /**
   * 处理一条请求。返回 `false` 表示不是 `/v1/desktop/**`（调用方继续走静态 / 反代）；
   * 返回 `true` 表示已经拥有该请求（包括前缀内未知路径的 404）。
   */
  handle: (req: IncomingMessage, res: ServerResponse) => boolean
}

/** `/v1/desktop/**` 是否归本地发现面所有（关闭时也要拦下，避免落进 SPA fallback）。 */
export function isLocalApiPathname(pathname: string): boolean {
  return pathname === LOCAL_API_PATH_PREFIX || pathname.startsWith(`${LOCAL_API_PATH_PREFIX}/`)
}

/**
 * Host 白名单：精确等于 `127.0.0.1:<实际端口>` / `localhost:<实际端口>`（端口参与比较）。
 * 防 DNS rebinding，也拒绝同机其它 loopback 服务借道。
 */
export function isAllowedLoopbackHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader || port <= 0) return false
  const host = hostHeader.trim().toLowerCase()
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

/**
 * 解析 `DESKTOP_ADMIN_ORIGINS`（逗号分隔）。
 * 非法项丢弃；全部非法或未配置时回退 {@link DEFAULT_LOCAL_API_ALLOWED_ORIGINS}。
 */
export function resolveLocalApiAllowedOrigins(raw: string | undefined): string[] {
  if (!raw?.trim()) return [...DEFAULT_LOCAL_API_ALLOWED_ORIGINS]

  const origins: string[] = []
  for (const part of raw.split(',')) {
    const origin = normalizeOrigin(part.trim())
    if (origin && !origins.includes(origin)) origins.push(origin)
  }
  return origins.length > 0 ? origins : [...DEFAULT_LOCAL_API_ALLOWED_ORIGINS]
}

/** 创建本地发现面处理器；`getPort` 在每次请求时读取，绑定完成后自然可用。 */
export function createLocalApiHandler(options: LocalApiOptions): LocalApiHandler {
  return new LocalApiHandlerImpl(options)
}

class LocalApiHandlerImpl implements LocalApiHandler {
  readonly instanceId: string

  private readonly getPort: () => number
  private readonly allowedOrigins: ReadonlySet<string>
  private readonly onIntent: (intent: LocalIntent) => void
  private readonly log: LocalApiLog
  private readonly now: () => number
  private readonly bodyLimitBytes: number
  private readonly requestTimeoutMs: number
  private readonly rateLimiter: LocalRateLimiter

  constructor(options: LocalApiOptions) {
    this.getPort = options.getPort
    this.instanceId = options.instanceId ?? randomUUID()
    this.allowedOrigins = new Set(options.allowedOrigins ?? DEFAULT_LOCAL_API_ALLOWED_ORIGINS)
    this.onIntent = options.onIntent ?? ((intent) => localIntentQueue.push(intent))
    this.log = options.log ?? ((message) => console.info(message))
    this.now = options.now ?? Date.now
    this.bodyLimitBytes = options.bodyLimitBytes ?? LOCAL_API_BODY_LIMIT_BYTES
    this.requestTimeoutMs = options.requestTimeoutMs ?? LOCAL_API_REQUEST_TIMEOUT_MS
    this.rateLimiter = new LocalRateLimiter(
      options.rateLimit?.windowMs ?? LOCAL_API_RATE_LIMIT_WINDOW_MS,
      options.rateLimit?.max ?? LOCAL_API_RATE_LIMIT_MAX,
    )
  }

  handle(req: IncomingMessage, res: ServerResponse): boolean {
    const pathname = requestPathname(req.url)
    if (!isLocalApiPathname(pathname)) return false

    // 只给本地发现面加超时；静态 / 反代是长请求（下载、socket 轮询），不能套 2s。
    req.setTimeout(this.requestTimeoutMs, () => {
      if (res.headersSent) return
      this.sendJson(res, 408, { error: 'request_timeout' })
      req.destroy()
    })
    res.once('close', () => req.setTimeout(0))

    this.dispatch(req, res, pathname)
    return true
  }

  private dispatch(req: IncomingMessage, res: ServerResponse, pathname: string): void {
    const port = this.getPort()
    if (!isAllowedLoopbackHost(firstHeader(req.headers.host), port)) {
      this.log(
        `[desktop/local-api] rejected reason=host method=${req.method ?? '?'} path=${pathname} host=${firstHeader(req.headers.host) ?? 'missing'}`,
      )
      this.sendJson(res, 403, { error: 'forbidden_host' })
      return
    }

    const origin = normalizeOrigin(firstHeader(req.headers.origin))
    const originAllowed = origin !== null && this.allowedOrigins.has(origin)
    const secFetchSite = firstHeader(req.headers['sec-fetch-site'])
    const baseHeaders = this.baseHeaders(originAllowed ? origin : null)

    this.recordFetchSignal(req, pathname, origin, secFetchSite, originAllowed)

    // 限流按 Origin + 本地源；未知 Origin 的只读探测不占配额（它对任何主体都没有副作用）。
    if (origin === null || originAllowed) {
      const key = `${origin ?? 'direct'}|${req.socket.remoteAddress ?? 'unknown'}`
      const limit = this.rateLimiter.consume(key, this.now())
      if (!limit.allowed) {
        this.log(`[desktop/local-api] rejected reason=rate-limited path=${pathname}`)
        this.sendJson(
          res,
          429,
          { error: 'rate_limited' },
          {
            ...baseHeaders,
            'retry-after': String(limit.retryAfterSeconds),
          },
        )
        return
      }
    }

    if (req.method === 'OPTIONS') {
      this.handleOptions(res, pathname, origin, originAllowed, baseHeaders)
      return
    }

    if (pathname === WalnutAdminDesktopLocalPaths.HELLO) {
      this.handleHello(req, res, baseHeaders)
      return
    }

    if (pathname === WalnutAdminDesktopLocalPaths.HEALTH) {
      this.handleHealth(req, res, baseHeaders)
      return
    }

    if (pathname === WalnutAdminDesktopLocalPaths.INTENT) {
      void this.handleIntent(req, res, origin, originAllowed, baseHeaders)
      return
    }

    this.sendJson(res, 404, { error: 'not_found' }, baseHeaders)
  }

  private handleOptions(
    res: ServerResponse,
    pathname: string,
    origin: string | null,
    originAllowed: boolean,
    baseHeaders: Record<string, string>,
  ): void {
    const methods = allowedMethodsFor(pathname)
    if (!methods) {
      this.sendJson(res, 404, { error: 'not_found' }, baseHeaders)
      return
    }

    // 预检只对白名单成功；未知 Origin 不泄漏能力（也不回 ACAO）。
    if (!originAllowed) {
      this.log(
        `[desktop/local-api] rejected reason=preflight-origin path=${pathname} origin=${origin ?? 'missing'}`,
      )
      this.sendJson(res, 403, { error: 'origin_not_allowed' }, baseHeaders)
      return
    }

    res.writeHead(204, {
      ...baseHeaders,
      'access-control-allow-methods': methods,
      'access-control-allow-headers': `content-type, ${WalnutAdminDesktopLocalClient.HEADER}`,
      'access-control-max-age': String(PREFLIGHT_MAX_AGE_SECONDS),
      // 兼容旧版 Chromium 的 PNA 预检；它不是安全控制（真正的边界是 Host / Origin / 头）。
      'access-control-allow-private-network': 'true',
    })
    res.end()
  }

  private handleHello(
    req: IncomingMessage,
    res: ServerResponse,
    headers: Record<string, string>,
  ): void {
    if (req.method !== 'GET') {
      this.sendJson(
        res,
        405,
        { error: 'method_not_allowed' },
        {
          ...headers,
          allow: 'GET, OPTIONS',
        },
      )
      return
    }

    const body: IWalnutAdminDesktopHello = {
      protocol: DESKTOP_LOCAL_PROTOCOL,
      instanceId: this.instanceId,
      ts: this.now(),
    }
    this.sendJson(res, 200, body, headers)
  }

  private handleHealth(
    req: IncomingMessage,
    res: ServerResponse,
    headers: Record<string, string>,
  ): void {
    if (req.method !== 'GET') {
      this.sendJson(
        res,
        405,
        { error: 'method_not_allowed' },
        {
          ...headers,
          allow: 'GET, OPTIONS',
        },
      )
      return
    }
    this.sendJson(res, 200, { ok: true }, headers)
  }

  private async handleIntent(
    req: IncomingMessage,
    res: ServerResponse,
    origin: string | null,
    originAllowed: boolean,
    headers: Record<string, string>,
  ): Promise<void> {
    if (req.method !== 'POST') {
      this.sendJson(
        res,
        405,
        { error: 'method_not_allowed' },
        {
          ...headers,
          allow: 'POST, OPTIONS',
        },
      )
      return
    }

    // 浏览器跨源 POST 一定带 Origin；缺失即拒绝（curl 冒烟也要显式声明白名单 Origin）。
    if (!originAllowed || origin === null) {
      this.log(`[desktop/local-api] rejected reason=intent-origin origin=${origin ?? 'missing'}`)
      this.sendJson(res, 403, { error: 'origin_not_allowed' }, headers)
      return
    }

    if (!isJsonContentType(firstHeader(req.headers['content-type']))) {
      this.sendJson(res, 415, { error: 'unsupported_media_type' }, headers)
      return
    }

    if (
      firstHeader(req.headers[WalnutAdminDesktopLocalClient.HEADER]) !==
      WalnutAdminDesktopLocalClient.VALUE
    ) {
      this.sendJson(res, 403, { error: 'forbidden_client' }, headers)
      return
    }

    const contentLength = parseContentLength(firstHeader(req.headers['content-length']))
    if (contentLength !== undefined && contentLength > this.bodyLimitBytes) {
      this.log(`[desktop/local-api] rejected reason=body-too-large length=${contentLength}`)
      res.once('finish', () => req.resume())
      this.sendJson(res, 413, { error: 'payload_too_large' }, headers)
      return
    }

    const body = await readRequestBody(req, this.bodyLimitBytes)
    if (!body.ok) {
      if (body.reason === 'too-large') {
        this.log('[desktop/local-api] rejected reason=body-too-large stream=true')
        res.once('finish', () => req.resume())
        this.sendJson(res, 413, { error: 'payload_too_large' }, headers)
      } else {
        this.sendJson(res, 400, { error: 'invalid_body' }, headers)
      }
      return
    }

    const parsed = parseIntent(body.text)
    if (!parsed) {
      this.log('[desktop/local-api] rejected reason=invalid-intent')
      this.sendJson(res, 400, { error: 'invalid_intent' }, headers)
      return
    }

    const intent: LocalIntent = {
      intentId: parsed.intentId,
      challenge: parsed.challenge,
      origin,
      ref: digestRef(parsed.intentId, parsed.challenge),
      receivedAt: this.now(),
    }

    try {
      this.onIntent(intent)
    } catch (error) {
      this.log(
        `[desktop/local-api] rejected reason=intent-delivery ref=${intent.ref} error=${String(error)}`,
      )
      this.sendJson(res, 500, { error: 'intent_delivery_failed' }, headers)
      return
    }

    // 只表示「已投递到主进程队列」，不表示身份、账号或审批结果。
    this.sendJson(res, 202, { accepted: true }, headers)
  }

  private baseHeaders(origin: string | null): Record<string, string> {
    const headers: Record<string, string> = {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      vary: 'Origin',
    }
    // 只对白名单回 ACAO；不回 `*`，不带 credentials（Cookie 一律不读不设）。
    if (origin !== null) headers['access-control-allow-origin'] = origin
    return headers
  }

  private recordFetchSignal(
    req: IncomingMessage,
    pathname: string,
    origin: string | null,
    secFetchSite: string | undefined,
    originAllowed: boolean,
  ): void {
    const method = req.method ?? '?'
    const signal = secFetchSite ?? 'missing'

    if (secFetchSite === 'cross-site') {
      this.log(
        `[desktop/local-api] security sec-fetch-site=cross-site method=${method} path=${pathname} origin=${origin ?? 'missing'} origin-allowed=${originAllowed}`,
      )
      return
    }

    // 现代 Chromium 的浏览器请求一定带 Sec-Fetch-Site；POST 缺失只可能是非浏览器
    // 或旧客户端 —— 记安全日志，但**不作为唯一控制**（Origin / 自定义头才是硬门槛）。
    if (method === 'POST' && secFetchSite === undefined) {
      this.log(
        `[desktop/local-api] security sec-fetch-site=missing method=POST path=${pathname} origin=${origin ?? 'missing'} origin-allowed=${originAllowed}`,
      )
      return
    }

    this.log(
      `[desktop/local-api] request method=${method} path=${pathname} sec-fetch-site=${signal} origin-allowed=${originAllowed}`,
    )
  }

  private sendJson(
    res: ServerResponse,
    status: number,
    body: unknown,
    extraHeaders: Record<string, string> = {},
  ): void {
    const payload = JSON.stringify(body)
    res.removeHeader('server')
    res.writeHead(status, {
      // 安全头放在默认值里：连 Host 拒绝这类没有 CORS 头的错误响应也必须遵守
      // 「所有响应 no-store + nosniff」的既有约定。
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(Buffer.byteLength(payload)),
      ...extraHeaders,
    })
    res.end(payload)
  }
}

/** 固定窗口限流：Origin + 本地源；窗口过期即重置，Map 过大时顺手清掉过期项。 */
class LocalRateLimiter {
  private readonly windowMs: number
  private readonly max: number
  private readonly buckets = new Map<string, { windowStart: number; count: number }>()

  constructor(windowMs: number, max: number) {
    this.windowMs = windowMs
    this.max = max
  }

  consume(key: string, now: number): { allowed: boolean; retryAfterSeconds: number } {
    const bucket = this.buckets.get(key)
    if (!bucket || now - bucket.windowStart >= this.windowMs) {
      this.buckets.set(key, { windowStart: now, count: 1 })
      this.prune(now)
      return { allowed: true, retryAfterSeconds: 0 }
    }

    if (bucket.count >= this.max) {
      const retryAfterMs = bucket.windowStart + this.windowMs - now
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      }
    }

    bucket.count += 1
    return { allowed: true, retryAfterSeconds: 0 }
  }

  private prune(now: number): void {
    if (this.buckets.size <= 256) return
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.windowStart >= this.windowMs) this.buckets.delete(key)
    }
  }
}

function allowedMethodsFor(pathname: string): string | null {
  if (
    pathname === WalnutAdminDesktopLocalPaths.HELLO ||
    pathname === WalnutAdminDesktopLocalPaths.HEALTH
  )
    return 'GET, OPTIONS'
  if (pathname === WalnutAdminDesktopLocalPaths.INTENT) return 'POST, OPTIONS'
  return null
}

/** 从 `req.url` 取解码后的 pathname（非法编码回落原值，交给静态服务按 400 处理）。 */
export function requestPathname(url: string | undefined): string {
  const raw = (url ?? '/').split('?')[0] ?? '/'
  try {
    return decodeURIComponent(raw)
  } catch {
    // 非法百分号编码不当作本地路径（静态服务会按 400 处理）
    return raw
  }
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

/** 只接受 http(s) origin；`null` / 非法值 / 带路径的值都返回 null。 */
function normalizeOrigin(value: string | undefined): string | null {
  if (value === undefined) return null
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}

function isJsonContentType(value: string | undefined): boolean {
  if (!value) return false
  const mime = value.split(';')[0]?.trim().toLowerCase()
  return mime === 'application/json'
}

function parseContentLength(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const length = Number(value)
  return Number.isFinite(length) && length >= 0 ? length : undefined
}

type BodyReadResult = { ok: true; text: string } | { ok: false; reason: 'too-large' | 'invalid' }

/** 读请求体；超过上限立刻停止累积（不把大 body 读进内存）。 */
function readRequestBody(req: IncomingMessage, limit: number): Promise<BodyReadResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false

    const finish = (result: BodyReadResult): void => {
      if (settled) return
      settled = true
      resolve(result)
    }

    // 超限时暂停而不是 destroy：先把 413 写回客户端，再由调用方 resume 排空。
    // 事件监听留在请求对象上直到 GC；`settled` 保证只 resolve 一次。
    const onData = (chunk: Buffer): void => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        finish({ ok: false, reason: 'too-large' })
        req.pause()
        return
      }
      chunks.push(chunk)
    }
    const onEnd = (): void => finish({ ok: true, text: Buffer.concat(chunks).toString('utf8') })
    const onError = (): void => finish({ ok: false, reason: 'invalid' })
    const onAborted = (): void => finish({ ok: false, reason: 'invalid' })

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
  })
}

interface ParsedIntent {
  intentId: string
  challenge: string
}

/** 只接受 `intentId + challenge` 两个公开值；额外字段忽略，绝不透传 / 回显。 */
function parseIntent(text: string): ParsedIntent | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const record = value as Record<string, unknown>
  const intentId = record.intentId
  const challenge = record.challenge
  if (!isPublicParameter(intentId) || !isPublicParameter(challenge)) return null

  return { intentId, challenge }
}

function isPublicParameter(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= LOCAL_API_PARAMETER_MAX_LENGTH &&
    BASE64URL_PARAMETER.test(value)
  )
}

/** 日志引用：sha256 前 8 字节（16 hex），不可逆，不含原始 intentId / challenge。 */
function digestRef(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 16)
}
