import type { DesktopDeepLink } from '../shared/desktop-api'
import { createHash } from 'node:crypto'
import process from 'node:process'
import {
  DEEP_LINK_MAX_CHALLENGE_LENGTH,
  DEEP_LINK_MAX_INTENT_LENGTH,
  DEEP_LINK_MAX_TICKET_LENGTH,
  isValidDeepLinkParameter,
} from '../shared/deep-link-guard'

export {
  DEEP_LINK_MAX_CHALLENGE_LENGTH,
  DEEP_LINK_MAX_INTENT_LENGTH,
  DEEP_LINK_MAX_TICKET_LENGTH,
} from '../shared/deep-link-guard'

/**
 * 深链解析、白名单与投递队列：只接受 `auth/device` / `auth/qr` / `qr/confirm` 三条路径，
 * host/path 精确匹配，参数按 base64url + 长度上限校验。
 * 日志只打 path + ref（sha256 前 8 字节），不打 URL / query / fragment / ticket；
 * QR ticket 只经 IPC 交给主窗 renderer（不落盘、不进日志 / URL），确认页展示与显式
 * approve / deny 由 admin renderer 完成。冷启动排队，renderer 订阅握手后按序投递。
 */

export const DEEP_LINK_PROTOCOL = 'walnut-admin'

/** 整条 URL 的长度上限（防御性上限，参数本身另有更严格的上限）。 */
export const DEEP_LINK_MAX_URL_LENGTH = 2048

/** 未 ready 时最多保留的深链条数；超出丢最旧的一条并记日志。 */
export const DEEP_LINK_MAX_PENDING = 20

export type DeepLinkRoute = 'auth/device' | 'auth/qr' | 'qr/confirm'

interface RouteSpec {
  route: DeepLinkRoute
  host: string
  path: string
}

/**
 * host / path 白名单（DNS host 大小写不敏感，path 精确匹配）。
 * 注意 `new URL()` 对自定义协议不会把 host 转小写，比较前统一 lowercase。
 */
const ROUTE_SPECS: readonly RouteSpec[] = [
  { route: 'auth/device', host: 'auth', path: '/device' },
  { route: 'auth/qr', host: 'auth', path: '/qr' },
  { route: 'qr/confirm', host: 'qr', path: '/confirm' },
]

const DEVICE_QUERY_PARAMETERS = new Set(['intent', 'challenge'])
const TICKET_FRAGMENT_PARAMETERS = new Set(['t'])

export type ParsedDeepLink =
  | { route: 'auth/device'; intent: string; challenge: string }
  | { route: 'auth/qr'; ticket: string }
  | { route: 'qr/confirm'; ticket: string }

export type DeepLinkRejectionReason =
  | 'invalid-url'
  | 'url-too-long'
  | 'unsupported-protocol'
  | 'invalid-url-shape'
  | 'unknown-host'
  | 'unknown-path'
  | 'unexpected-query'
  | 'unexpected-fragment'
  | 'missing-parameter'
  | 'duplicate-parameter'
  | 'invalid-parameter'
  | 'parameter-too-long'

export type DeepLinkParseResult =
  | { ok: true; link: ParsedDeepLink; ref: string }
  | { ok: false; reason: DeepLinkRejectionReason; route: DeepLinkRoute | 'unknown' }

/** 从 argv 里找出第一个 `walnut-admin://` 开头的参数（scheme 大小写不敏感）；没有则返回 null。 */
export function findDeepLink(argv: readonly string[]): string | null {
  const prefix = `${DEEP_LINK_PROTOCOL}://`

  return (
    argv.find(
      (arg) => typeof arg === 'string' && arg.slice(0, prefix.length).toLowerCase() === prefix,
    ) ?? null
  )
}

/** `registerProtocolClient` 只需要 Electron `app` 的这三项能力（便于单测替身）。 */
export interface ProtocolClientApp {
  readonly isPackaged: boolean
  getAppPath: () => string
  setAsDefaultProtocolClient: (protocol: string, path?: string, args?: string[]) => boolean
}

/**
 * 注册为协议默认客户端。
 *
 * 开发态（未打包）Windows 需要显式把 electron.exe 与本项目目录一起注册，否则系统会去启动
 * `electron.exe` 而不知道要跑哪个 app；打包态直接注册最终 exe 即可（之后才真正生效）。
 */
export function registerProtocolClient(target: ProtocolClientApp): void {
  if (target.isPackaged) {
    target.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL)
    return
  }
  target.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL, process.execPath, [target.getAppPath()])
}

function reject(
  reason: DeepLinkRejectionReason,
  route: DeepLinkRoute | 'unknown' = 'unknown',
): DeepLinkParseResult {
  return { ok: false, reason, route }
}

/** log 里用的引用值：只暴露 sha256 前 8 字节（16 个 hex 字符），不可逆。 */
function digestRef(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 16)
}

function parameterError(value: string, maxLength: number): DeepLinkRejectionReason | null {
  if (value.length > maxLength) return 'parameter-too-long'
  if (!isValidDeepLinkParameter(value, maxLength)) return 'invalid-parameter'
  return null
}

/** 读「恰好出现一次」的参数；缺失 / 重复分别给出可区分的拒绝原因。 */
function singleParameterError(
  parameters: URLSearchParams,
  name: string,
): DeepLinkRejectionReason | null {
  const values = parameters.getAll(name)
  if (values.length === 0) return 'missing-parameter'
  if (values.length > 1) return 'duplicate-parameter'
  return null
}

/**
 * 纯解析：不写日志、不排队、不碰 IPC。
 *
 * 所有失败都返回带 `reason` 的结果（不抛异常），调用方负责记录脱敏日志。
 */
export function parseDeepLink(rawUrl: string): DeepLinkParseResult {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return reject('invalid-url')
  if (rawUrl.length > DEEP_LINK_MAX_URL_LENGTH) return reject('url-too-long')

  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return reject('invalid-url')
  }

  if (url.protocol !== `${DEEP_LINK_PROTOCOL}:`) return reject('unsupported-protocol')
  // 协议 URL 不承载凭据 / 端口；出现即视为异常形状（防止 `walnut-admin://user:pw@auth/...`）。
  if (url.username !== '' || url.password !== '' || url.port !== '') {
    return reject('invalid-url-shape')
  }

  const host = url.hostname.toLowerCase()
  const hostRoutes = ROUTE_SPECS.filter((spec) => spec.host === host)
  if (hostRoutes.length === 0) return reject('unknown-host')

  const route = hostRoutes.find((spec) => spec.path === url.pathname)
  if (!route) return reject('unknown-path')

  if (route.route === 'auth/device') {
    if (url.hash !== '') return reject('unexpected-fragment', route.route)

    for (const key of url.searchParams.keys()) {
      if (!DEVICE_QUERY_PARAMETERS.has(key)) return reject('unexpected-query', route.route)
    }

    const intentError = singleParameterError(url.searchParams, 'intent')
    if (intentError) return reject(intentError, route.route)
    const challengeError = singleParameterError(url.searchParams, 'challenge')
    if (challengeError) return reject(challengeError, route.route)

    const intent = url.searchParams.get('intent') ?? ''
    const challenge = url.searchParams.get('challenge') ?? ''
    const intentFormatError = parameterError(intent, DEEP_LINK_MAX_INTENT_LENGTH)
    if (intentFormatError) return reject(intentFormatError, route.route)
    const challengeFormatError = parameterError(challenge, DEEP_LINK_MAX_CHALLENGE_LENGTH)
    if (challengeFormatError) return reject(challengeFormatError, route.route)

    return {
      ok: true,
      link: { route: route.route, intent, challenge },
      ref: digestRef(route.route, intent, challenge),
    }
  }

  // auth/qr 与 qr/confirm：ticket 只从 fragment 取，query 一律不允许。
  if (url.search !== '') return reject('unexpected-query', route.route)
  if (url.hash === '' || url.hash === '#') return reject('missing-parameter', route.route)

  const fragment = new URLSearchParams(url.hash.slice(1))
  for (const key of fragment.keys()) {
    if (!TICKET_FRAGMENT_PARAMETERS.has(key)) return reject('unexpected-fragment', route.route)
  }

  const ticketError = singleParameterError(fragment, 't')
  if (ticketError) return reject(ticketError, route.route)

  const ticket = fragment.get('t') ?? ''
  const ticketFormatError = parameterError(ticket, DEEP_LINK_MAX_TICKET_LENGTH)
  if (ticketFormatError) return reject(ticketFormatError, route.route)

  return {
    ok: true,
    link: { route: route.route, ticket },
    ref: digestRef(route.route, ticket),
  }
}

/**
 * 解析结果 → IPC 事件形状：`auth/device` 给公开的 intent / challenge；QR 路径的 ticket
 * 只随 IPC 交给主窗 renderer 的内存处理逻辑（等待用户显式 approve / deny），
 * 原始 URL / query / fragment 永不过 IPC。
 */
function toDesktopDeepLink(link: ParsedDeepLink, ref: string): DesktopDeepLink {
  if (link.route === 'auth/device') {
    return { route: link.route, intent: link.intent, challenge: link.challenge, ref }
  }
  return { route: link.route, ticket: link.ticket, ref }
}

export type DeepLinkLog = (message: string) => void

interface PendingDeepLink {
  route: DeepLinkRoute
  ref: string
  event: DesktopDeepLink
}

/**
 * 深链接收器：解析 → 脱敏日志 → 排队 / 投递。
 *
 * 单独成类（而不是模块级散装状态）是为了单测能拿独立实例；主进程用文件末尾的
 * {@link deepLinkReceiver} 单例。
 */
export class DeepLinkReceiver {
  private readonly pending: PendingDeepLink[] = []
  /** 当前 renderer 生命周期内已成功投递的 QR 摘要（reload / 重建时清空）。 */
  private readonly deliveredQrRefs = new Set<string>()
  private readonly log: DeepLinkLog
  private readonly maxPending: number
  private rendererReady = false
  private sink: ((event: DesktopDeepLink) => boolean) | null = null

  constructor(
    log: DeepLinkLog = (message) => console.info(message),
    maxPending = DEEP_LINK_MAX_PENDING,
  ) {
    this.log = log
    this.maxPending = maxPending
  }

  /** 投递通道（主进程里是 `mainWindow.webContents.send`）；返回 false 表示本次没送出去。 */
  setSink(sink: ((event: DesktopDeepLink) => boolean) | null): void {
    this.sink = sink
    // 握手可能早于 sink 安装（窗口先重建后 bootstrap 才走到这里）：补一次投递。
    this.flush()
  }

  receive(rawUrl: string): DeepLinkParseResult {
    const parsed = parseDeepLink(rawUrl)
    if (!parsed.ok) {
      this.log(`[desktop/deeplink] rejected reason=${parsed.reason} path=${parsed.route}`)
      return parsed
    }

    const { link, ref } = parsed

    // 重复的 QR 深链（例如系统重复投递 second-instance argv）在排队 / 已投递阶段去重；
    // 只比较内存里的待投递项与当前 renderer 的已投递摘要，不保留已投递 ticket 的历史副本。
    if (
      link.route !== 'auth/device' &&
      (this.hasPendingTicket(link.route, link.ticket) ||
        (this.rendererReady && this.deliveredQrRefs.has(ref)))
    ) {
      this.log(
        `[desktop/deeplink] duplicate path=${link.route} ref=${ref} pending=${this.pending.length}`,
      )
      return parsed
    }

    this.log(`[desktop/deeplink] accepted path=${link.route} ref=${ref}`)

    this.pending.push({ route: link.route, ref, event: toDesktopDeepLink(link, ref) })
    if (this.pending.length > this.maxPending) {
      const dropped = this.pending.shift()
      if (dropped) {
        this.log(
          `[desktop/deeplink] dropped reason=queue-full path=${dropped.route} ref=${dropped.ref}`,
        )
      }
    }

    if (!this.rendererReady) {
      this.log(
        `[desktop/deeplink] queued path=${link.route} ref=${ref} pending=${this.pending.length}`,
      )
      return parsed
    }

    this.flush()
    return parsed
  }

  /** renderer 已订阅深链事件（preload 握手后调用）；按序投递排队项。 */
  markRendererReady(): void {
    this.rendererReady = true
    this.flush()
  }

  /** reload / 导航 / 窗口重建时调用：后续深链重新排队，等新的 renderer 订阅。 */
  markRendererNotReady(): void {
    this.rendererReady = false
    // 新 renderer 可能没收到旧 ticket；允许同一条深链重新投递到新页面。
    this.deliveredQrRefs.clear()
  }

  private hasPendingTicket(route: DeepLinkRoute, ticket: string): boolean {
    return this.pending.some((entry) => {
      const event = entry.event
      return event.route !== 'auth/device' && event.route === route && event.ticket === ticket
    })
  }

  private rememberDeliveredQrRef(ref: string): void {
    this.deliveredQrRefs.add(ref)
    while (this.deliveredQrRefs.size > this.maxPending) {
      const oldest = this.deliveredQrRefs.values().next().value
      if (oldest === undefined) break
      this.deliveredQrRefs.delete(oldest)
    }
  }

  private flush(): void {
    if (!this.rendererReady) return

    if (!this.sink) {
      const head = this.pending[0]
      if (head) {
        this.log(
          `[desktop/deeplink] delivery-failed reason=no-channel path=${head.route} ref=${head.ref} pending=${this.pending.length}`,
        )
      }
      return
    }

    // 严格按入队顺序投递；一次失败就停下，保留剩余项等下一次 ready 重试。
    while (this.pending.length > 0) {
      const next = this.pending[0]
      if (!next) return

      let delivered = false
      try {
        delivered = this.sink(next.event)
      } catch {
        delivered = false
      }

      if (!delivered) {
        this.log(
          `[desktop/deeplink] delivery-failed reason=renderer-unavailable path=${next.route} ref=${next.ref} pending=${this.pending.length}`,
        )
        return
      }

      this.pending.shift()
      if (next.event.route !== 'auth/device') {
        this.rememberDeliveredQrRef(next.ref)
      }
      this.log(`[desktop/deeplink] delivered path=${next.route} ref=${next.ref}`)
    }
  }
}

/** 主进程单例：index.ts 负责装 sink / 标记 ready；三种入口都走 `handleDeepLink`。 */
export const deepLinkReceiver = new DeepLinkReceiver()

/** `auth/device` 深链解析成功后的确认链路钩子（接入原生确认；不改变深链投递语义）。 */
export interface DeepLinkHandlers {
  onDeviceIntent?: (link: { intent: string; challenge: string; ref: string }) => void
}

/**
 * 记录并处理 deep link：聚焦主窗（保留既有行为），再把解析结果入队 / 投递。
 * `receiver` / `handlers` 只在单测 / 接线批注入，生产默认值不变。
 */
export function handleDeepLink(
  url: string,
  focusMainWindow: () => void,
  receiver: DeepLinkReceiver = deepLinkReceiver,
  handlers: DeepLinkHandlers = {},
): void {
  focusMainWindow()
  const parsed = receiver.receive(url)

  if (parsed.ok && parsed.link.route === 'auth/device') {
    handlers.onDeviceIntent?.({
      intent: parsed.link.intent,
      challenge: parsed.link.challenge,
      ref: parsed.ref,
    })
  }
}
