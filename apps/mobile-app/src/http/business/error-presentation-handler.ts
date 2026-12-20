import {
  readMobileErrorShape,
  resolveMobileDevicePage,
  resolveMobileErrorPresentation,
} from './error-presentation'
import { showMobileDeviceBlocked, showMobileDeviceLocked } from './flows'
import { rememberMobileSessionEndNoticeFromError } from './session-end-notice'

/**
 * call() 错误出口的终态表现收口（错误仍原样抛出；不发请求、不重试、不清态）：
 * 1) 40102+deviceBanned → resolver variant 落 `device-blocked`（与 onForbidden 共用去抖）；
 * 2) sessionEnded → 记登录页一次性原因（stale-session 不算本次结束）。
 * 40606/07 走 onForbidden、40114/15 走 onMfa*、40119 走 StepUpPort；40122/40125–29/40099 不全局导航。
 */
export function applyMobilePresentation(error: unknown, options: { deviceId?: string } = {}): void {
  const shape = readMobileErrorShape(error)
  if (shape === null || shape.kind === 'stale-session' || shape.kind === 'canceled') return

  const resolution = resolveMobileErrorPresentation(shape.code, {
    ...(shape.meta === undefined ? {} : { meta: shape.meta }),
    ...(shape.kind === undefined ? {} : { kind: shape.kind }),
  })
  const devicePage = resolveMobileDevicePage(resolution)

  if (devicePage !== null) {
    const input = {
      code: shape.code,
      ...(shape.meta === undefined ? {} : { meta: shape.meta }),
      ...(options.deviceId === undefined ? {} : { deviceId: options.deviceId }),
    }
    if (devicePage === 'device-blocked') showMobileDeviceBlocked(input)
    else showMobileDeviceLocked(input)
    return
  }

  // 只有 request 真正结束了会话（sessionEnded）才记一次性原因；stale / 未清态 / 自愈码不记。
  if (shape.sessionEnded === true) rememberMobileSessionEndNoticeFromError(error)
}
