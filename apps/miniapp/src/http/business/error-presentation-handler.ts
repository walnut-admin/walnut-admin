import { showMiniAppDeviceBlocked, showMiniAppDeviceLocked } from './device-block'
import {
  readMiniAppErrorShape,
  resolveMiniAppDevicePage,
  resolveMiniAppErrorPresentation,
} from './error-presentation'
import { rememberMiniAppSessionEndNoticeFromError } from './session-end-notice'

/**
 * layer 错误出口的终态表现收口（错误仍抛给调用页；不发请求、不重试、不清态）：
 * 1) sessionEnded → 记 40102+revokeReason 等原因（stale 跳过）；
 * 2) 40102+deviceBanned → resolver variant 落 `device-blocked`（与 onForbidden 共用去抖）。
 * 40606/07 走 onForbidden、40114/15 走 onMfa*、40119 走 StepUpPort；40122/40125–29/40099 不全局导航。
 */
export function applyMiniAppPresentation(error: unknown): void {
  const shape = readMiniAppErrorShape(error)
  if (shape === null || shape.kind === 'stale-session' || shape.kind === 'canceled') return

  const resolution = resolveMiniAppErrorPresentation(shape.code, {
    ...(shape.meta === undefined ? {} : { meta: shape.meta }),
    ...(shape.kind === undefined ? {} : { kind: shape.kind }),
  })
  const devicePage = resolveMiniAppDevicePage(resolution)

  if (devicePage !== null) {
    const input = {
      code: shape.code,
      ...(shape.meta === undefined ? {} : { meta: shape.meta }),
    }
    if (devicePage === 'device-blocked') showMiniAppDeviceBlocked(input)
    else showMiniAppDeviceLocked(input)
    return
  }

  // 只有 request 真正结束了会话（sessionEnded）才记一次性原因；stale / 未清态 / 自愈码不记。
  const sessionEnded = (error as { sessionEnded?: unknown } | null)?.sessionEnded === true
  if (sessionEnded) rememberMiniAppSessionEndNoticeFromError(error)
}
