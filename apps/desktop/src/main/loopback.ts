import type {
  IWalnutAdminDesktopLoopbackStatus,
  IWalnutAdminDesktopPortAttempt,
} from '@walnut/contract/desktop'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { LocalApiHandler, LocalIntent } from './local-api'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import process from 'node:process'
import { DESKTOP_LOCAL_PORTS } from '@walnut/contract/desktop'
import httpProxy from 'http-proxy'
import {
  createLocalApiHandler,
  isAllowedLoopbackHost,
  isLocalApiPathname,
  localIntentQueue,
  requestPathname,
} from './local-api'
import { buildLoopbackStatus, classifyPortListenError } from './loopback-status'

/**
 * 壳内 loopback 服务（dist 接入方案 A，计划）：
 *
 *   127.0.0.1:<随机端口> ──┬─ 静态：apps/admin/dist（SPA history fallback → index.html）
 *                          ├─ /api/**    → API 上游
 *                          └─ /socket/** → socket 上游（HTTP 轮询 + WebSocket upgrade）
 *
 * 等效于「随壳分发的一台迷你 nginx」：admin 产物零改动（它本来就按同源 `/api` / `/socket`
 * 相对路径发请求），壳只负责把这两条前缀接到真实后端。
 */

export const LOOPBACK_HOST = '127.0.0.1'

/**
 * 默认上游：生产演示站（浏览器访问该站点时走的同一条边缘）。
 * 本地联调用 `DESKTOP_BACKEND_ORIGIN` / `DESKTOP_SOCKET_ORIGIN` 覆盖。
 */
export const DEFAULT_BACKEND_ORIGIN = 'https://www.walnut-admin.com'

const API_PREFIX = '/api'
const SOCKET_PREFIX = '/socket'

/** MIME 白名单（与 apps/e2e/scripts/static-server.ts 同口径）。 */
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

export interface LoopbackServerOptions {
  /** admin 构建产物目录（通常是 `apps/admin/dist`）。 */
  distDir: string
  /** API 上游 origin（可带路径前缀）；默认 `DEFAULT_BACKEND_ORIGIN`。 */
  backendOrigin?: string
  /** socket 上游 origin（可带路径前缀）；默认与 `backendOrigin` 相同。 */
  socketOrigin?: string
  /**
   * 固定发现端口候选（顺序尝试，占用则下一个）；默认 `DESKTOP_LOCAL_PORTS`。
   * 长度上限 3，非法值丢弃；空数组表示「整组不可用」，直接走降级。
   */
  ports?: readonly number[]
  /** 是否开启本地发现面（`DESKTOP_LOCAL_API=0` 时为 false；默认开启）。 */
  localApi?: boolean
  /** 发现面 Origin 白名单；默认见 `local-api.ts` 的 `DEFAULT_LOCAL_API_ALLOWED_ORIGINS`。 */
  adminOrigins?: readonly string[]
  /** intent 唤醒回调；默认推入 `localIntentQueue`，确认批次再挂 sink。 */
  onIntent?: (intent: LocalIntent) => void
  /** 日志出口（info），默认 `console.info`。 */
  log?: (message: string) => void
  /** 错误日志出口，默认 `console.error`（固定端口整组不可用等需要显式 error）。 */
  errorLog?: (message: string) => void
}

export interface LoopbackServer {
  /** 实际监听地址（恒为 127.0.0.1；暴露出来供单测断言「没有绑到 0.0.0.0」）。 */
  readonly host: string
  readonly port: number
  /** `http://127.0.0.1:<port>`，主窗口 loadURL 用。 */
  readonly url: string
  /** 本地发现面是否可用（固定端口绑定成功且未被开关关闭）。 */
  readonly localApiEnabled: boolean
  /** 绑定到的固定发现端口；发现面关闭 / 整组不可用时为 null。 */
  readonly discoveryPort: number | null
  /** 诊断快照（端口尝试 / 发现面可用性 / 降级原因 / loopback-only 提示） */
  readonly status: IWalnutAdminDesktopLoopbackStatus
  close: () => Promise<void>
}

export interface ProxyTarget {
  kind: 'api' | 'socket'
  /** http-proxy 的 target（scheme://host[:port][basePath]）。 */
  target: string
  /** 实际发给上游的 path（含 query）。 */
  path: string
}

/**
 * 把一条站点请求映射到上游：
 * - 上游 URL 无路径（默认生产边缘）⇒ 原路径透传，由边缘做 `/api` → `/w/v1` 等改写；
 * - 上游 URL 有路径（本机直连）⇒ 剥掉 `/api` / `/socket` 挂载前缀，base path 由 target 带上。
 */
export function resolveProxyTarget(
  url: string,
  upstreams: { backendOrigin: string; socketOrigin?: string },
): ProxyTarget | null {
  const socketOrigin = upstreams.socketOrigin ?? upstreams.backendOrigin

  if (isUnderPrefix(url, API_PREFIX))
    return buildTarget('api', API_PREFIX, upstreams.backendOrigin, url)
  if (isUnderPrefix(url, SOCKET_PREFIX))
    return buildTarget('socket', SOCKET_PREFIX, socketOrigin, url)
  return null
}

function isUnderPrefix(url: string, prefix: string): boolean {
  const pathname = url.split('?')[0] ?? '/'
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

function buildTarget(
  kind: ProxyTarget['kind'],
  prefix: string,
  baseOrigin: string,
  url: string,
): ProxyTarget {
  const base = new URL(baseOrigin)
  const basePath = base.pathname.replace(/\/+$/, '')
  const target = `${base.origin}${basePath}`

  const queryIndex = url.indexOf('?')
  const pathname = queryIndex === -1 ? url : url.slice(0, queryIndex)
  const search = queryIndex === -1 ? '' : url.slice(queryIndex)

  // 上游没有路径前缀 ⇒ 原样透传（生产边缘自己认识 /api、/socket）
  const path =
    basePath === '' ? `${pathname}${search}` : `${pathname.slice(prefix.length) || '/'}${search}`

  return { kind, target, path }
}

/**
 * 剥掉 Set-Cookie 的 Domain 属性（`; Domain=.walnut-admin.com`）。
 * 只动 Domain —— Secure / HttpOnly / SameSite / Path / Max-Age 全部原样保留。
 */
export function stripCookieDomain(setCookie: string): string {
  return setCookie.replace(/;\s*domain=[^;]*/gi, '')
}

/**
 * Host 头白名单：只接受 `127.0.0.1:<port>` / `localhost:<port>`。
 * 端口参与比较，避免「另一个 loopback 服务」的 Host 借道。
 *
 * 实现与本地发现面共用（`local-api.ts`），这里保留名字是因为它服务整个 loopback
 * （静态 / 反代 / discover 全部先过这一关）。
 */
export const isAllowedHost = isAllowedLoopbackHost

/** 按生产 nginx 口径覆盖转发头（XFF / X-Real-IP 覆盖而非追加）。 */
export function applyForwardedHeaders(req: IncomingMessage, upstreamTarget: string): void {
  const ip = normalizeIp(req.socket.remoteAddress)
  req.headers['x-forwarded-for'] = ip
  req.headers['x-real-ip'] = ip
  req.headers['x-forwarded-proto'] =
    new URL(upstreamTarget).protocol === 'https:' ? 'https' : 'http'
}

/** 桌面端 clientType 声明头（与 @walnut/contract 的 `ClientType.ADMIN_DESKTOP` 同值）。 */
export const DESKTOP_CLIENT_TYPE = 'admin-desktop'

/** admin 产物的默认端声明（`apps/admin` 的请求拦截器无条件写入）。 */
const ADMIN_WEB_CLIENT_TYPE = 'admin-web'

/**
 * loopback 同源信任信号头（与后端 `auth-request-origin.guard.ts` 的同名常量对齐）。
 *
 * 反代把 Host / X-Forwarded-Proto 改写成上游（ADR 0040 Decision 3），auth 端点会被
 * Origin 守卫判成跨站。本信号只在「浏览器 Origin 恰为 loopback 页面自身」时注入；
 * 后端只认「信号值 === Origin 且 Origin 是 loopback」。不改写 Host 是因为生产边缘
 * nginx 按 server_name 选 vhost（改成 loopback Host 会落到默认 vhost、`/api` 改写失效）；
 * 不放行任意 loopback Origin 是因为同机跨端口网页与桌面页 cookie 同站。
 */
export const LOOPBACK_ORIGIN_HEADER = 'x-walnut-loopback-origin'

/** 取首个字符串头值（Node 对重复头给数组；Origin/Referer 按首个处理）。 */
function firstHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

/** 归一化 Origin/Referer 的 origin；非 http(s) / 非法值返回 undefined。 */
function normalizeOriginValue(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined
  } catch {
    return undefined
  }
}

/**
 * 注入 loopback 同源信任信号：仅当浏览器声明的 origin 就是本 loopback 页面。
 * 客户端自带的同名头一律先删（信号只能按 Host + Origin 现算）；其他 origin
 * （远端站点、本机其他端口、`null`）不注入，后端按跨站 40000 处理。
 */
export function applyLoopbackOriginSignal(req: IncomingMessage): void {
  delete req.headers[LOOPBACK_ORIGIN_HEADER]

  const host = firstHeader(req.headers.host)
  const claimed =
    normalizeOriginValue(firstHeader(req.headers.origin)) ??
    normalizeOriginValue(firstHeader(req.headers.referer))

  if (host === undefined || claimed === undefined) return
  if (claimed !== `http://${host.toLowerCase()}`) return

  req.headers[LOOPBACK_ORIGIN_HEADER] = claimed
}

/**
 * /api 反代的 clientType 口径：缺失或 admin 产物的默认 `admin-web` → `admin-desktop`，
 * 其它明确声明原样保留。不纠正 admin-web 则 admin-desktop 策略 / 审计 / 独立会话
 * 在真实桌面壳里永不生效。Node 把 header 名归一成小写，只认字符串声明。
 */
export function applyDesktopClientTypeHeader(req: IncomingMessage): void {
  const current = req.headers['x-client-type']
  if (current === undefined || current === ADMIN_WEB_CLIENT_TYPE) {
    req.headers['x-client-type'] = DESKTOP_CLIENT_TYPE
  }
}

/**
 * /socket 通道：缺失时补 `admin-desktop`，已有声明原样保留。
 *
 * socket 不承载登录 / 刷新 / 审计的端级决策（那是 /api 的事），因此不套用 `/api`
 * 的 `admin-web` 纠正规则 —— 这次修复只收紧 API 反代，socket 转发行为保持不变。
 */
export function injectDesktopClientTypeHeader(req: IncomingMessage): void {
  if (req.headers['x-client-type'] === undefined) {
    req.headers['x-client-type'] = DESKTOP_CLIENT_TYPE
  }
}

/** `::ffff:127.0.0.1` → `127.0.0.1`；取不到时回退 loopback 地址。 */
function normalizeIp(remoteAddress: string | undefined): string {
  if (!remoteAddress) return LOOPBACK_HOST
  return remoteAddress.startsWith('::ffff:') ? remoteAddress.slice('::ffff:'.length) : remoteAddress
}

function contentTypeOf(file: string): string {
  return MIME[extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/** 存在的普通文件？（EACCES / ENOENT 都按「不存在」处理，不让静态服务把进程带走） */
function isRegularFile(file: string): boolean {
  try {
    return existsSync(file) && statSync(file).isFile()
  } catch {
    return false
  }
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(text)
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    // 与生产 frontend nginx 同口径的三条安全头；CSP 仍待与 admin 产物一起评估（当前未启用）。
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'SAMEORIGIN',
    'referrer-policy': 'strict-origin-when-cross-origin',
  })
  res.end(html)
}

/**
 * 流式回文件。读失败时：头未发 → 500；头已发 → 直接断开（别把半截响应当完整响应）。
 */
function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  headers: Record<string, string>,
): void {
  const stream = createReadStream(file)

  stream.once('error', () => {
    if (res.headersSent) {
      res.destroy()
      return
    }
    sendText(res, 500, 'internal error')
  })

  // 客户端提前断开（关窗 / 刷新）时别让文件句柄继续跑
  res.once('close', () => stream.destroy())

  stream.once('open', () => {
    if (res.destroyed) {
      stream.destroy()
      return
    }
    res.writeHead(200, headers)
    if (req.method === 'HEAD') {
      stream.destroy()
      res.end()
      return
    }
    stream.pipe(res)
  })
}

/** admin dist 未构建时的兜底页（说清缺什么、怎么补）。 */
function sendMissingDistPage(res: ServerResponse, distDir: string): void {
  sendHtml(
    res,
    503,
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Walnut Admin · 资源未就绪</title>
<body style="font-family:system-ui,sans-serif;padding:2rem;line-height:1.6">
<h1>admin 构建产物未就绪</h1>
<p>壳在 <code>${distDir}</code> 找不到 <code>index.html</code>。</p>
<p>先运行 <code>pnpm --filter @walnut/admin build</code>，再重启壳。</p>
</body></html>`,
  )
}

function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  distDir: string,
  hasIndex: boolean,
): void {
  if (!hasIndex) {
    sendMissingDistPage(res, distDir)
    return
  }

  const url = req.url ?? '/'
  let pathname: string
  try {
    pathname = decodeURIComponent(url.split('?')[0] ?? '/')
  } catch {
    // 非法百分号编码（如 /%E0%A4%A）：400，而不是让 URIError 变成未捕获异常
    sendText(res, 400, 'bad request')
    return
  }

  const resolved = resolve(distDir, `.${pathname}`)
  // 目录穿越防线：解析结果必须仍在 dist 目录内
  const inside = resolved === distDir || resolved.startsWith(`${distDir}${sep}`)
  if (!inside) {
    sendText(res, 403, 'forbidden')
    return
  }

  if (isRegularFile(resolved)) {
    const isHtml = pathname === '/' || pathname.endsWith('.html')
    sendFile(req, res, resolved, {
      'content-type': contentTypeOf(resolved),
      // index.html 不快缓存：换一版产物后不能还拿旧入口；带 hash 的资源给一小时缓存
      'cache-control': isHtml ? 'no-store' : 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    })
    return
  }

  // SPA 回落：无扩展名的路径（/auth、/home…）一律给 index.html
  if (extname(pathname) === '') {
    sendFile(req, res, join(distDir, 'index.html'), {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'SAMEORIGIN',
      'referrer-policy': 'strict-origin-when-cross-origin',
    })
    return
  }

  sendText(res, 404, 'not found')
}

/* ────────────────────────── 固定发现端口 ────────────────────────── */

export interface ExcludedPortRange {
  start: number
  end: number
}

/** 候选端口上限（ADR 0042：最多三个，单端口冲突即失去发现能力）。 */
const MAX_DISCOVERY_PORTS = 3

/**
 * 校验并去重固定端口列表：只保留 1..65535 的整数，最多三个。
 * 不排序 —— 顺序就是探测顺序（contract 的 `[47821, 47822, 47823]` 是决策的一部分）。
 */
export function resolveLocalPorts(input?: readonly number[]): number[] {
  const source = input ?? DESKTOP_LOCAL_PORTS
  const ports: number[] = []
  for (const value of source) {
    if (!Number.isInteger(value) || value <= 0 || value > 65535) continue
    if (ports.includes(value)) continue
    ports.push(value)
    if (ports.length >= MAX_DISCOVERY_PORTS) break
  }
  return ports
}

/**
 * 解析 `DESKTOP_LOCAL_PORTS`（逗号分隔，最多三个；仅开发 / 企业内网覆盖）。
 * 非法项 / 全部非法时回退 contract 的默认列表 —— 不允许运行时随机挑选。
 */
export function parseLocalPorts(raw: string | undefined): number[] {
  if (!raw?.trim()) return resolveLocalPorts()
  const parsed = raw
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isInteger(value))
  const ports = resolveLocalPorts(parsed)
  return ports.length > 0 ? ports : resolveLocalPorts()
}

/**
 * 解析 `netsh int ipv4 show excludedportrange protocol=tcp` 的端口段。
 * 只认「两个整数」的数据行（标题 / 表头 / 本地化文本全部跳过）。
 */
export function parseNetshExcludedPortRanges(output: string): ExcludedPortRange[] {
  const ranges: ExcludedPortRange[] = []
  for (const line of output.split(/\r?\n/)) {
    // 管理员的排除段在真实 netsh 输出里带一个行尾 `*`（本地化表头照旧跳过）。
    const match = /^\s*(\d{1,5})\s+(\d{1,5})(?:\s+\*)?\s*$/.exec(line)
    if (!match) continue
    const start = Number(match[1])
    const end = Number(match[2])
    if (start < 1 || end > 65535 || start > end) continue
    ranges.push({ start, end })
  }
  return ranges
}

/** 端口是否落在 Windows 排除段内（Hyper-V / WSL / Docker 保留的 TCP 段）。 */
export function isPortInExcludedRanges(
  port: number,
  ranges: readonly ExcludedPortRange[],
): boolean {
  return ranges.some((range) => port >= range.start && port <= range.end)
}

/**
 * 读取 Windows 的 excluded port range。
 *
 * 读不到（非 Windows / netsh 不可用 / 权限不足）不是失败：绑定本身还会用
 * `EACCES` / `EADDRINUSE` 再判一次，这里只负责把「可预见的跳过」提前记日志。
 */
export function readWindowsExcludedPortRanges(
  log: (message: string) => void = (message) => console.error(message),
): ExcludedPortRange[] {
  if (process.platform !== 'win32') return []
  try {
    const output = execFileSync(
      'netsh',
      ['int', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'],
      { encoding: 'utf8', timeout: 3_000, windowsHide: true },
    )
    return parseNetshExcludedPortRanges(output)
  } catch (error) {
    log(`[desktop/loopback] 读取 Windows 排除端口段失败（继续按绑定错误判断）：${String(error)}`)
    return []
  }
}

/** 绑定失败的日志原因（不打印完整 Error，保持一行可读）。 */
function describeListenError(error: unknown): string {
  return classifyPortListenError(error)
}

/** 在指定端口上 listen；失败时把 server 恢复到可再次 listen 的状态。 */
function listenOnPort(server: Server, port: number): Promise<void> {
  return new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      rejectListen(error)
    }
    function onListening(): void {
      server.off('error', onError)
      resolveListen()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, LOOPBACK_HOST)
  })
}

interface DiscoveryBinding {
  localApiEnabled: boolean
  discoveryPort: number | null
  attemptedPorts: IWalnutAdminDesktopPortAttempt[]
}

/**
 * 按 contract 顺序绑定固定端口；命中 Windows 排除段 / 占用都记录并跳过。
 * 整组不可用只回退 `port = 0` 承载壳内页面并关闭发现面（与 `DESKTOP_LOCAL_API=0`
 * 同行为），随机端口**不冒充**发现端口。
 */
async function bindDiscoveryPort(
  server: Server,
  candidates: readonly number[],
  enabled: boolean,
  log: (message: string) => void,
  errorLog: (message: string) => void,
): Promise<DiscoveryBinding> {
  if (!enabled) {
    log(
      '[desktop/loopback] 本地发现面已关闭（DESKTOP_LOCAL_API=0）；页面使用随机端口，深链不受影响',
    )
    await listenOnPort(server, 0)
    return { localApiEnabled: false, discoveryPort: null, attemptedPorts: [] }
  }

  const excluded = readWindowsExcludedPortRanges(log)
  const attemptedPorts: IWalnutAdminDesktopPortAttempt[] = []
  for (const port of candidates) {
    if (isPortInExcludedRanges(port, excluded)) {
      attemptedPorts.push({ port, outcome: 'windows-excluded-range' })
      log(`[desktop/loopback] port=${port} skipped reason=windows-excluded-range`)
      continue
    }

    try {
      await listenOnPort(server, port)
      attemptedPorts.push({ port, outcome: 'bound' })
      return { localApiEnabled: true, discoveryPort: port, attemptedPorts }
    } catch (error) {
      const outcome = classifyPortListenError(error)
      attemptedPorts.push({ port, outcome })
      log(`[desktop/loopback] port=${port} skipped reason=${describeListenError(error)}`)
    }
  }

  errorLog(
    `[desktop/loopback] 固定发现端口全部不可用（${candidates.join(', ') || '空列表'}），` +
      '本地发现面降级为关闭；壳内页面改用随机端口，Web 探测不可用（深链仍可用）',
  )
  await listenOnPort(server, 0)
  return { localApiEnabled: false, discoveryPort: null, attemptedPorts }
}

/** `DESKTOP_LOCAL_API=0` 时 `/v1/desktop/**` 返回 404（不能落进 SPA fallback）。 */
function sendLocalApiDisabled(res: ServerResponse): void {
  const payload = JSON.stringify({ error: 'not_found' })
  res.writeHead(404, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(payload)),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(payload)
}

export async function startLoopbackServer(options: LoopbackServerOptions): Promise<LoopbackServer> {
  const { distDir, localApi = true, ports, adminOrigins, onIntent } = options
  const backendOrigin = options.backendOrigin ?? DEFAULT_BACKEND_ORIGIN
  const socketOrigin = options.socketOrigin ?? backendOrigin
  const log = options.log ?? ((message: string) => console.info(message))
  const errorLog = options.errorLog ?? ((message: string) => console.error(message))

  for (const origin of [backendOrigin, socketOrigin]) {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      throw new Error(`loopback 上游必须是 http(s) origin，收到：${origin}`)
  }

  const indexFile = join(distDir, 'index.html')
  const hasIndex = isRegularFile(indexFile)

  const proxy = httpProxy.createProxyServer({
    changeOrigin: true,
    // 上游是生产 HTTPS：证书校验保持开启（certificate-error 同样不放行）
    secure: true,
    ws: true,
    // 自己按生产 nginx 口径覆盖这几条头，不交给 http-proxy 的 xfwd
    xfwd: false,
  })

  // Set-Cookie 的 Domain 在 loopback 下不可用（见文件头差异 3）。
  // 注意必须在 proxyRes 阶段改**上游响应对象**：http-proxy 是「先 emit proxyRes、再把
  // proxyRes.headers 拷到 res」的顺序，此时 res 上还没有 set-cookie 可改。
  proxy.on('proxyRes', (proxyRes) => {
    const setCookie = proxyRes.headers['set-cookie']
    if (!setCookie) return
    proxyRes.headers['set-cookie'] = setCookie.map((value) => stripCookieDomain(value))
  })

  proxy.on('error', (error, _req, res) => {
    // res 在 ws 场景下是裸 socket、在 http 场景下是 ServerResponse
    if ('writeHead' in res && !res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`loopback upstream error: ${error.message}`)
      return
    }
    res.destroy()
  })

  const upgradedSockets = new Set<Duplex>()

  // listen 完成后才赋值；请求到达时一定已是最终状态（见下方 bindDiscoveryPort 调用）。
  const binding: DiscoveryBinding = {
    localApiEnabled: false,
    discoveryPort: null,
    attemptedPorts: [],
  }
  let localApiHandler: LocalApiHandler | null = null

  const server = createServer((req, res) => {
    if (!isAllowedHost(req.headers.host, getBoundPort(server))) {
      // DNS rebinding 防线：恶意网页把自己的域名解析到 127.0.0.1 时，Host 仍是它自己的域名
      sendText(res, 403, 'forbidden host')
      return
    }

    // 本地发现面与 /api /socket 反代彻底分离：命中 /v1/desktop/** 就永不转发上游。
    if (isLocalApiPathname(requestPathname(req.url))) {
      if (!binding.localApiEnabled || !localApiHandler) {
        sendLocalApiDisabled(res)
        return
      }
      localApiHandler.handle(req, res)
      return
    }

    const target = resolveProxyTarget(req.url ?? '/', { backendOrigin, socketOrigin })
    if (target) {
      applyForwardedHeaders(req, target.target)
      if (target.kind === 'api') {
        // 壳内页面实际是桌面端：把 admin 产物的 admin-web 默认声明纠正为 admin-desktop；
        // loopback 同源信号也只给 API（静态与 socket 不消费后端 Origin 守卫）
        applyDesktopClientTypeHeader(req)
        applyLoopbackOriginSignal(req)
      } else {
        // /socket 保持原语义：只补缺失的端声明，不改写已有声明
        injectDesktopClientTypeHeader(req)
      }
      req.url = target.path
      proxy.web(req, res, { target: target.target })
      return
    }

    serveStatic(req, res, distDir, hasIndex)
  })

  localApiHandler = createLocalApiHandler({
    getPort: () => getBoundPort(server),
    allowedOrigins: adminOrigins,
    onIntent: onIntent ?? ((intent) => localIntentQueue.push(intent)),
    log,
  })

  server.on('upgrade', (req, socket, head) => {
    if (!isAllowedHost(req.headers.host, getBoundPort(server))) {
      socket.destroy()
      return
    }

    const target = resolveProxyTarget(req.url ?? '/', { backendOrigin, socketOrigin })
    // 只代理 /socket 的 upgrade；其余路径没有留在本机长连接的业务理由
    if (!target || target.kind !== 'socket') {
      socket.destroy()
      return
    }

    upgradedSockets.add(socket)
    socket.once('close', () => upgradedSockets.delete(socket))
    applyForwardedHeaders(req, target.target)
    // socket 通道只补缺失的端声明（与 /api 的纠正规则区分）
    injectDesktopClientTypeHeader(req)
    req.url = target.path
    proxy.ws(req, socket, head, { target: target.target })
  })

  const configuredPorts = resolveLocalPorts(ports)
  const bindingResult = await bindDiscoveryPort(server, configuredPorts, localApi, log, errorLog)
  binding.localApiEnabled = bindingResult.localApiEnabled
  binding.discoveryPort = bindingResult.discoveryPort

  const actualPort = getBoundPort(server)
  const url = `http://${LOOPBACK_HOST}:${actualPort}`
  const mode = bindingResult.localApiEnabled ? 'discovery' : localApi ? 'degraded' : 'disabled'
  const status = buildLoopbackStatus({
    mode,
    port: actualPort,
    discoveryPort: bindingResult.discoveryPort,
    configuredPorts,
    attemptedPorts: bindingResult.attemptedPorts,
  })

  log(
    [
      `[desktop/loopback] ${url} ← 静态 ${distDir}${hasIndex ? '' : '（缺 index.html，将返回 503 兜底页）'}；`,
      `/api → ${backendOrigin}，/socket → ${socketOrigin}（含 ws upgrade）；`,
      bindingResult.localApiEnabled
        ? `本地发现面 /v1/desktop/** 固定端口 ${bindingResult.discoveryPort}`
        : '本地发现面已关闭（/v1/desktop/** → 404）',
    ].join(''),
  )

  return {
    host: LOOPBACK_HOST,
    port: actualPort,
    url,
    localApiEnabled: bindingResult.localApiEnabled,
    discoveryPort: bindingResult.discoveryPort,
    status,
    async close() {
      for (const socket of upgradedSockets) socket.destroy()
      upgradedSockets.clear()
      proxy.close()
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
        // Node 18.2+：未升级的 keep-alive 连接也要收掉，否则 close 会等到超时
        server.closeAllConnections()
      })
    },
  }
}

function getBoundPort(server: Server): number {
  const address = server.address()
  return typeof address === 'object' && address !== null ? address.port : 0
}
