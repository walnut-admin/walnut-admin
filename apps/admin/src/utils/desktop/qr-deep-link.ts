/**
 * 桌面壳 QR 深链（auth/qr / qr/confirm）纯逻辑：载荷校验、一次性内存票槽、去重与导航。
 * 安全边界：ticket 只在内存里转交确认页（不写 URL / 存储 / 日志）；深链绝不自动 approve /
 * 登录，approve / deny 只能由用户在确认页显式点击；消费 / 出错 / 过期即清票。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

export type DesktopQrDeepLinkRoute = 'auth/qr' | 'qr/confirm'

export interface IDesktopQrDeepLinkEvent {
  route: DesktopQrDeepLinkRoute
  ticket: string
  ref: string
}

export interface IPendingQrDeepLink extends IDesktopQrDeepLinkEvent {
  receivedAt: number
}

/** 与主进程解析器 / `DesktopTicketDeepLink` 同口径的上限（计划 §4.8）。 */
export const QR_DEEP_LINK_MAX_TICKET_LENGTH = 256
export const QR_DEEP_LINK_PENDING_TTL_MS = 180_000
export const QR_DEEP_LINK_HANDLED_LIMIT = 50

/** 服务端 `randomBytes(32).toString('base64url')` 的字符集（不带 padding）。 */
const PARAMETER_PATTERN = /^[\w-]+$/
/** 主进程日志 / 关联摘要：sha256 前 8 字节（16 个 hex 字符）。 */
const REF_PATTERN = /^[0-9a-f]{16}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isValidQrDeepLinkTicket(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= QR_DEEP_LINK_MAX_TICKET_LENGTH &&
    PARAMETER_PATTERN.test(value)
  )
}

/**
 * 校验并重建深链事件。只接受 `auth/qr` / `qr/confirm`；其它路由（例如 `auth/device`）
 * 返回 null（不归 QR 处理器管）。未知字段一律丢弃，非法载荷不调用任何导航 / API。
 */
export function sanitizeDesktopQrDeepLinkEvent(value: unknown): IDesktopQrDeepLinkEvent | null {
  if (!isRecord(value)) return null

  const { route, ticket, ref } = value
  if (route !== 'auth/qr' && route !== 'qr/confirm') return null
  if (!isValidQrDeepLinkTicket(ticket)) return null
  if (typeof ref !== 'string' || !REF_PATTERN.test(ref)) return null

  return { route, ticket, ref }
}

export type QrDeepLinkSubmitResult =
  | { ok: true; entry: IPendingQrDeepLink }
  | { ok: false; reason: 'duplicate' }

export interface QrDeepLinkStoreOptions {
  now?: () => number
  maxHandled?: number
  pendingTtlMs?: number
}

/**
 * 单条待确认深链的内存槽（单例由 `qrDeepLinkStore` 持有，单测用独立实例）。
 *
 * - `submit`：只入待处理槽并发布给已订阅的确认页；**不**提前记入 handled（导航失败 /
 *   被守卫中止后同一深链还能重试）；
 * - `take`：取出并**立即清空**槽里的 ticket，此时才把 `route:ref` 记入 handled 去重表；
 *   过期票直接丢弃且不记 handled；
 * - `handled` 只存 `route:ref`（摘要），不保留 ticket 原文，避免用后残留。
 */
export class QrDeepLinkStore {
  private pending: IPendingQrDeepLink | null = null
  private readonly handled = new Set<string>()
  private readonly listeners = new Set<(entry: IPendingQrDeepLink) => void>()
  private readonly now: () => number
  private readonly maxHandled: number
  private readonly pendingTtlMs: number

  constructor(options: QrDeepLinkStoreOptions = {}) {
    this.now = options.now ?? Date.now
    this.maxHandled = options.maxHandled ?? QR_DEEP_LINK_HANDLED_LIMIT
    this.pendingTtlMs = options.pendingTtlMs ?? QR_DEEP_LINK_PENDING_TTL_MS
  }

  submit(event: IDesktopQrDeepLinkEvent): QrDeepLinkSubmitResult {
    if (this.pending !== null && this.now() - this.pending.receivedAt > this.pendingTtlMs) {
      this.pending = null
    }

    const key = `${event.route}:${event.ref}`
    const pendingKey = this.pending === null ? null : `${this.pending.route}:${this.pending.ref}`
    if (this.handled.has(key) || pendingKey === key || this.pending?.ticket === event.ticket) {
      return { ok: false, reason: 'duplicate' }
    }

    const entry: IPendingQrDeepLink = { ...event, receivedAt: this.now() }
    this.pending = entry

    for (const listener of [...this.listeners]) listener(entry)

    return { ok: true, entry }
  }

  /** 取走待消费的 ticket；过期 / 空槽返回 null。取出即清空内存槽并记入去重表。 */
  take(): IDesktopQrDeepLinkEvent | null {
    const entry = this.pending
    if (entry === null) return null

    this.pending = null

    if (this.now() - entry.receivedAt > this.pendingTtlMs) return null

    this.markHandled(`${entry.route}:${entry.ref}`)
    return { route: entry.route, ticket: entry.ticket, ref: entry.ref }
  }

  hasPending(): boolean {
    if (this.pending === null) return false

    if (this.now() - this.pending.receivedAt > this.pendingTtlMs) {
      this.pending = null
      return false
    }

    return true
  }

  /** 丢弃待消费 ticket（导航失败 / 显式关闭 / 出错）。不影响去重表。 */
  clear(): void {
    this.pending = null
  }

  /** 认证边界（登出 / 账号切换）：同时清待消费票与已消费去重表。 */
  reset(): void {
    this.pending = null
    this.handled.clear()
  }

  subscribe(listener: (entry: IPendingQrDeepLink) => void): () => void {
    if (typeof listener !== 'function') {
      throw new TypeError('[qr-deep-link] store listener 必须是函数')
    }

    this.listeners.add(listener)

    return () => {
      this.listeners.delete(listener)
    }
  }

  private markHandled(key: string): void {
    this.handled.add(key)
    if (this.handled.size <= this.maxHandled) return

    const oldest = this.handled.values().next().value
    if (oldest !== undefined) this.handled.delete(oldest)
  }
}

/** 壳内 renderer 的单例内存槽；不落盘、不暴露给 window。 */
export const qrDeepLinkStore = new QrDeepLinkStore()

/** 确认页挂载时消费待处理 ticket（没有则返回 null）。 */
export function takePendingQrDeepLinkTicket(): IDesktopQrDeepLinkEvent | null {
  return qrDeepLinkStore.take()
}

/** 确认页已挂载时订阅新的深链 ticket（后到深链无需重新挂载组件）。 */
export function subscribePendingQrDeepLinkTicket(
  listener: (entry: IPendingQrDeepLink) => void,
): () => void {
  return qrDeepLinkStore.subscribe(listener)
}

/** 清除待处理 ticket（错误 / 取消 / 离开确认页）。 */
export function clearPendingQrDeepLinkTicket(): void {
  qrDeepLinkStore.clear()
}

/** 认证边界清态：清待消费 ticket 与 handled 去重表。 */
export function resetQrDeepLinkStore(): void {
  qrDeepLinkStore.reset()
}

/**
 * 账号切换判定：有已知旧主体且与新主体不同 → 清 pending + handled 并返回 true；
 * 同主体 / 未知旧主体（首次登录）不改状态（未登录深链仍要在登录后接续）。
 */
export function resetQrDeepLinkStoreOnPrincipalChange(
  store: QrDeepLinkStore,
  previousPrincipal: string | null | undefined,
  nextPrincipal: string | null | undefined,
): boolean {
  if (
    previousPrincipal === undefined ||
    previousPrincipal === null ||
    previousPrincipal === '' ||
    previousPrincipal === nextPrincipal
  ) {
    return false
  }

  store.reset()
  return true
}

export interface IDesktopDeepLinkBridge {
  /** 订阅主进程深链事件；回调载荷在进入控制器前会再次做形状校验。 */
  onDeepLink: (listener: (link: unknown) => void) => () => void
}

export interface IDesktopQrDeepLinkRouter {
  isOnQrConfirmRoute: () => boolean
  /** 返回 false 或缺省 = 导航成功；false 表示路由被中止/重复/失败（不要消费 ticket）。 */
  navigateToQrConfirm: () => void | boolean | Promise<void | boolean>
}

export interface IDesktopQrDeepLinkControllerDeps {
  bridge: IDesktopDeepLinkBridge
  store?: QrDeepLinkStore
  router: IDesktopQrDeepLinkRouter
  log?: (message: string) => void
}

export interface IDesktopQrDeepLinkController {
  store: QrDeepLinkStore
  /** 处理一条深链事件（单测可直接调用；preload 订阅也会走这里）。 */
  handleDeepLink: (payload: unknown) => Promise<void>
  /** 登录完成后把尚未消费的 ticket 接续到确认页；返回是否接续了待处理深链。 */
  resumePending: () => Promise<boolean>
  dispose: () => void
}

/**
 * 深链 → 确认页的控制器：`auth/qr` 与 `qr/confirm` 都只把 ticket 交给 `/qr/confirm`
 * （桌面端不是发起端；是否批准始终由用户显式点击）。
 */
export function createDesktopQrDeepLinkController(
  deps: IDesktopQrDeepLinkControllerDeps,
): IDesktopQrDeepLinkController {
  const log = deps.log ?? ((message: string) => console.info(message))
  const store = deps.store ?? new QrDeepLinkStore()
  let disposed = false

  async function navigate(): Promise<boolean> {
    try {
      const result = await deps.router.navigateToQrConfirm()
      if (result === false) {
        // 路由被守卫中止 / 重复导航失败 / 显式失败：清掉待处理票，不记 handled（可重试）。
        store.clear()
        log('[desktop/qr-deep-link] navigation-failed')
        return false
      }
      return true
    } catch {
      // 导航失败（例如懒加载 chunk 拉取失败）：清掉 ticket，只记脱敏分类。
      store.clear()
      log('[desktop/qr-deep-link] navigation-failed')
      return false
    }
  }

  async function handleDeepLink(payload: unknown): Promise<void> {
    if (disposed) return

    const event = sanitizeDesktopQrDeepLinkEvent(payload)
    if (event === null) {
      log('[desktop/qr-deep-link] rejected reason=invalid-event')
      return
    }

    const submitted = store.submit(event)
    if (!submitted.ok) {
      log(`[desktop/qr-deep-link] ignored reason=duplicate path=${event.route} ref=${event.ref}`)
      return
    }

    log(`[desktop/qr-deep-link] accepted path=${event.route} ref=${event.ref}`)

    // 已在确认页：页面订阅会立即消费新票并重新加载；重复 push 同路由没有意义。
    if (deps.router.isOnQrConfirmRoute()) return

    await navigate()
  }

  async function resumePending(): Promise<boolean> {
    if (disposed) return false
    if (!store.hasPending()) return false

    // 登录完成时通常停在登录页 / 首页；若已在确认页，让页面订阅消费即可。
    if (deps.router.isOnQrConfirmRoute()) return true

    return navigate()
  }

  const unsubscribe = deps.bridge.onDeepLink((link) => {
    void handleDeepLink(link)
  })

  return {
    store,
    handleDeepLink,
    resumePending,
    dispose() {
      disposed = true
      unsubscribe()
      store.reset()
    },
  }
}
