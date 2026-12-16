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
  loopbackOrigin: string
  log?: (message: string) => void
}

/**
 * 会话级策略：
 * - `setPermissionRequestHandler`：Electron 默认**自动批准**所有权限请求，必须显式接管。
 *   本批只放行 loopback origin 的 `notifications`，其余一律拒绝。
 * - `setPermissionCheckHandler`：同步检查通道同样按 origin 拒绝（两条通道都设才不会有缝）。
 */
export function applySessionSecurity(
  targetSession: Session,
  options: SessionSecurityOptions,
): void {
  const { loopbackOrigin, log = console.info } = options

  targetSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingOrigin =
      originOf(details.requestingUrl ?? '') ?? originOf(webContents?.getURL() ?? '') ?? ''
    const allowed = permission === 'notifications' && requestingOrigin === loopbackOrigin
    if (!allowed)
      log(`[desktop/security] 拒绝权限请求：${permission}（origin=${requestingOrigin}）`)
    callback(allowed)
  })

  targetSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    return permission === 'notifications' && requestingOrigin === loopbackOrigin
  })
}

/**
 * 窗口级导航策略：
 * - `will-navigate`：只允许 loopback origin；其他一律 preventDefault。
 * - `setWindowOpenHandler`：默认拒绝新窗口；https 外链交给系统浏览器，其余静默丢弃。
 */
export function applyNavigationSecurity(
  webContents: WebContents,
  options: SessionSecurityOptions,
): void {
  const { loopbackOrigin, log = console.info } = options

  webContents.on('will-navigate', (event, url) => {
    if (isAllowedNavigation(url, loopbackOrigin)) return
    event.preventDefault()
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
