import { getCurrentRoute } from '@/pages/login/guard'

/**
 * R2-B（旧签名密钥丢失）miniapp UI 接线：请求层识别到「本机签名密钥需重置」错误后，
 * `wx.navigateTo` 到恢复页（内联 MFA / 退出后重新登录）。错误本身仍原样抛给调用页面
 * （不静默成功）；已在恢复页不再叠页；短时间去抖（并发签名请求只导航一次）。
 * 恢复需求本身由 `api/sign-handshake.ts` 的会话级闸门持有，本模块只负责导航。
 */
export const MINIAPP_SIGN_RECOVERY_ROUTE = '/pages/sign-recovery/index'
export const SIGN_RECOVERY_NAV_DEBOUNCE_MS = 1_000

let lastNavigateAt = 0

export function showMiniAppSignRecovery(): void {
  const now = Date.now()
  if (getCurrentRoute() === MINIAPP_SIGN_RECOVERY_ROUTE) return
  if (now - lastNavigateAt < SIGN_RECOVERY_NAV_DEBOUNCE_MS) return
  lastNavigateAt = now
  try {
    wx.navigateTo({ url: MINIAPP_SIGN_RECOVERY_ROUTE })
  } catch {
    // 页面栈已满 / 页面栈尚未就绪：错误仍会抛给调用页，用户可从「我的」页手动进入恢复页。
  }
}

export function resetMiniAppSignRecoveryNavigationForTests(): void {
  lastNavigateAt = 0
}
