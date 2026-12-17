import type { Session, WebContents } from 'electron'
import { shell } from 'electron'

/**
 * Electron 官方安全清单中本批适用的项。
 *
 * 口径：**默认拒绝**，只按 origin / 协议白名单放行；任何「为方便先放开」的改动都要在这里
 * 留下理由，否则下次审计看不出来是漏了还是故意的。
 * 本批**不**在运行时处理 Fuses（runAsNode / nodeCliInspect 等）：它们由打包钩子
 * `build/after-pack.ts` 在 对最终 exe 烧制并读回校验。
 */

/**
 * 解析 origin；非法 URL 返回 null。自定义协议（walnut://bundle）的 `URL.origin` 是
 * 字符串 `'null'`，会导致兜底页导航 / IPC 信任校验误判；这里按 `protocol//host` 归一化，
 * `http(s)` 仍用标准 origin。
 */
export function originOf(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin
    if (parsed.host === '') return null
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return null
  }
}

/** 导航只允许留在壳自己的 loopback origin 内。 */
export function isAllowedNavigation(url: string, loopbackOrigin: string): boolean {
  return originOf(url) === loopbackOrigin
}

/** 外链只放行 https（`http://` / `file://` / `javascript:` 等一律拒绝）。 */
export function isSafeExternalUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

export interface SessionSecurityOptions {
  /** 壳 origin（loopback 或兜底自定义协议 / dev URL）；`notifications` 仍按它放行。 */
  loopbackOrigin: string
  /**
   * 实际 loopback 服务 origin（`http://127.0.0.1:<port>`）。只有它存在时
   * `clipboard-sanitized-write` 才放行；兜底页 / dev URL 没有该项。
   */
  loopbackServerOrigin?: string
  log?: (message: string) => void
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost'])

/**
 * 剪贴板写权限只认实际 loopback 服务的 HTTP(S) origin：
 * host 必须为 `127.0.0.1` / `localhost`，且端口等于实际 loopback 服务端口。
 * 兜底页（`walnut://bundle`）/ dev URL 即使也是本机地址（如 `localhost:3100`）也不放行。
 */
export function isAllowedClipboardOrigin(
  requestingOrigin: string,
  loopbackServerOrigin: string,
): boolean {
  if (loopbackServerOrigin === '') return false

  let requesting: URL
  let server: URL
  try {
    requesting = new URL(requestingOrigin)
    server = new URL(loopbackServerOrigin)
  } catch {
    return false
  }

  if (requesting.origin !== requestingOrigin) return false
  if (requesting.protocol !== 'http:' && requesting.protocol !== 'https:') return false
  if (server.protocol !== 'http:' && server.protocol !== 'https:') return false
  if (!LOOPBACK_HOSTNAMES.has(requesting.hostname)) return false
  if (!LOOPBACK_HOSTNAMES.has(server.hostname)) return false
  if (server.port === '') return false
  return requesting.port === server.port
}

/**
 * 会话级允许的权限名：`notifications` 仅壳 origin（含兜底 / dev）；
 * `clipboard-sanitized-write` 仅实际 loopback HTTP(S) origin（127.0.0.1 / localhost
 * 预期端口，只写不读）；其余（`clipboard-read` / `media` 等）一律拒绝。
 */
export function isAllowedSessionPermission(
  permission: string,
  requestingOrigin: string,
  loopbackOrigin: string,
  loopbackServerOrigin = '',
): boolean {
  if (permission === 'notifications') {
    return loopbackOrigin !== '' && requestingOrigin === loopbackOrigin
  }
  if (permission === 'clipboard-sanitized-write') {
    return isAllowedClipboardOrigin(requestingOrigin, loopbackServerOrigin)
  }
  return false
}

/**
 * 会话级策略：
 * - `setPermissionRequestHandler`：Electron 默认**自动批准**所有权限请求，必须显式接管。
 *   通知按壳 origin 放行；剪贴板写仅放行实际 loopback 服务的 HTTP(S) origin，其余一律拒绝。
 * - `setPermissionCheckHandler`：同步检查通道同样按 origin 拒绝（两条通道都设才不会有缝）。
 */
export function applySessionSecurity(
  targetSession: Session,
  options: SessionSecurityOptions,
): void {
  const { loopbackOrigin, loopbackServerOrigin = '', log = console.info } = options

  targetSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingOrigin =
      originOf(details.requestingUrl ?? '') ?? originOf(webContents?.getURL() ?? '') ?? ''
    const allowed = isAllowedSessionPermission(
      permission,
      requestingOrigin,
      loopbackOrigin,
      loopbackServerOrigin,
    )
    if (!allowed)
      log(`[desktop/security] 拒绝权限请求：${permission}（origin=${requestingOrigin}）`)
    callback(allowed)
  })

  targetSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    return isAllowedSessionPermission(
      permission,
      requestingOrigin,
      loopbackOrigin,
      loopbackServerOrigin,
    )
  })
}

export interface NavigationSecurityOptions extends SessionSecurityOptions {
  /**
   * 壳内页面主动导航到应用自有深链（如 `walnut-admin://auth/device?...`）时的接管入口。
   * 返回 true 表示已接管（不实际导航、不按外链拦截）。
   */
  handleInternalDeepLink?: (url: string) => boolean
}

/**
 * 窗口级导航策略：
 * - `will-navigate`：只允许 loopback origin；自有深链可交由主进程接管，其余一律 preventDefault。
 * - `setWindowOpenHandler`：默认拒绝新窗口；https 外链交给系统浏览器，其余静默丢弃。
 */
export function applyNavigationSecurity(
  webContents: WebContents,
  options: NavigationSecurityOptions,
): void {
  const { loopbackOrigin, log = console.info, handleInternalDeepLink } = options

  webContents.on('will-navigate', (event, url) => {
    if (isAllowedNavigation(url, loopbackOrigin)) return
    event.preventDefault()

    let handled = false
    try {
      handled = handleInternalDeepLink?.(url) === true
    } catch (error) {
      log(`[desktop/security] 内部深链处理失败：${String(error)}`)
    }
    if (handled) {
      log('[desktop/security] 内部深链导航由主进程接管')
      return
    }
    log(`[desktop/security] 拦截导航：${url}`)
  })

  webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      log(`[desktop/security] 外链交由系统浏览器：${url}`)
      void shell.openExternal(url).catch((error: unknown) => {
        log(`[desktop/security] openExternal 失败：${String(error)}`)
      })
    } else {
      log(`[desktop/security] 拒绝新窗口：${url}`)
    }
    return { action: 'deny' }
  })
}

/** IPC 发送方校验：只认 loopback origin 里的 frame（notify 这类有副作用的通道用）。 */
export function isTrustedSender(senderUrl: string, loopbackOrigin: string): boolean {
  return originOf(senderUrl) === loopbackOrigin
}
