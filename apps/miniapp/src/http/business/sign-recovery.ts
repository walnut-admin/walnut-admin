import { getAuthSession } from '@/api/auth-token'
import { readSignRecoveryRequirement } from '@/api/sign-recovery'
import { getCurrentRoute } from '@/pages/login/guard'

/**
 * R2-B（旧签名密钥丢失）miniapp UI 接线：请求层识别到恢复需求错误后 `wx.navigateTo` 恢复页；
 * 错误本身仍原样抛给页面；已在恢复页不叠页；并发去抖。恢复需求由 `api/sign-handshake.ts` 闸门持有。
 * 唯一触发点 `notifyMiniAppSignRecoveryRequired` 覆盖 prepare 与响应 / 重放 / transport 全部出口
 * （暖会话 40113 → 重握手 old-key → reset 40119 走响应路径）；同会话同需求只自动导航一次，
 * 显式入口 `openSignRecoveryPage` 不受去重影响。
 */
export const MINIAPP_SIGN_RECOVERY_ROUTE = '/pages/sign-recovery/index'
export const SIGN_RECOVERY_NAV_DEBOUNCE_MS = 1_000

let lastNavigateAt = 0
/** 已自动导航过的「会话 + 恢复需求」指纹；同会话同需求只自动 push 一次。 */
let autoNavigatedFingerprint: string | null = null

function recoverySessionKey(): string {
  try {
    return getAuthSession()?.sessionKey ?? ''
  } catch {
    return ''
  }
}

function recoveryFingerprint(reason: string, code: number | null): string {
  return `${recoverySessionKey()}|${reason}|${code ?? ''}`
}

function navigateToSignRecovery(): void {
  const now = Date.now()
  if (now - lastNavigateAt < SIGN_RECOVERY_NAV_DEBOUNCE_MS) return
  lastNavigateAt = now
  try {
    wx.navigateTo({ url: MINIAPP_SIGN_RECOVERY_ROUTE })
  } catch {
    // 页面栈已满 / 页面栈尚未就绪：错误仍会抛给调用页，用户可从「我的」页手动进入恢复页。
  }
}

/** 显式导航（保留给兜底入口 / 测试）：已在恢复页不叠页，去抖窗口内只导航一次。 */
export function showMiniAppSignRecovery(): void {
  if (getCurrentRoute() === MINIAPP_SIGN_RECOVERY_ROUTE) return
  navigateToSignRecovery()
}

/**
 * 请求层统一恢复触发点（prepare / 响应 / 重放 / transport 出口共用）：只对 readSignRecoveryRequirement
 * 判定的恢复需求触发；已在恢复页不叠页；同登录会话（sessionKey）同需求只自动导航一次。
 * 普通 40119 step-up / response-signature fail-closed / 网络抖动不触发。错误仍由调用方原样抛出。
 */
export function notifyMiniAppSignRecoveryRequired(error: unknown): boolean {
  const requirement = readSignRecoveryRequirement(error)
  if (requirement === null) return false
  const fingerprint = recoveryFingerprint(requirement.reason, requirement.code)
  if (autoNavigatedFingerprint === fingerprint) return true
  autoNavigatedFingerprint = fingerprint
  if (getCurrentRoute() !== MINIAPP_SIGN_RECOVERY_ROUTE) navigateToSignRecovery()
  return true
}

export function resetMiniAppSignRecoveryNavigationForTests(): void {
  lastNavigateAt = 0
  autoNavigatedFingerprint = null
}
