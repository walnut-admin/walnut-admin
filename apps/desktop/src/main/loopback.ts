import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import httpProxy from 'http-proxy'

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
  /** 监听端口；0（默认）= 由内核分配随机端口。测试可传固定值。 */
  port?: number
  /** 日志出口，默认 `console.info`。 */
  log?: (message: string) => void
}

export interface LoopbackServer {
  /** 实际监听地址（恒为 127.0.0.1；暴露出来供单测断言「没有绑到 0.0.0.0」）。 */
  readonly host: string
  readonly port: number
  /** `http://127.0.0.1:<port>`，主窗口 loadURL 用。 */
  readonly url: string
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
 */
export function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false
  const host = hostHeader.toLowerCase()
  return host === `${LOOPBACK_HOST}:${port}` || host === `localhost:${port}`
}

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

export async function startLoopbackServer(options: LoopbackServerOptions): Promise<LoopbackServer> {
  const { distDir, port = 0 } = options
  const backendOrigin = options.backendOrigin ?? DEFAULT_BACKEND_ORIGIN
  const socketOrigin = options.socketOrigin ?? backendOrigin
  const log = options.log ?? ((message: string) => console.info(message))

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

  const server = createServer((req, res) => {
    if (!isAllowedHost(req.headers.host, getBoundPort(server))) {
      // DNS rebinding 防线：恶意网页把自己的域名解析到 127.0.0.1 时，Host 仍是它自己的域名
      sendText(res, 403, 'forbidden host')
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

  await new Promise<void>((resolveListen, rejectListen) => {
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

  const actualPort = getBoundPort(server)
  const url = `http://${LOOPBACK_HOST}:${actualPort}`

  log(
    `[desktop/loopback] ${url} ← 静态 ${distDir}` +
      `${hasIndex ? '' : '（缺 index.html，将返回 503 兜底页）'}；` +
      `/api → ${backendOrigin}，/socket → ${socketOrigin}（含 ws upgrade）`,
  )

  return {
    host: LOOPBACK_HOST,
    port: actualPort,
    url,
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
