import type { ErrorAction } from '@walnut/error-presentation'
import { getCurrentRoute } from '@/pages/login/guard'
import { resolveMiniAppErrorPresentation } from './error-presentation'

/**
 * 40118（账号锁定）miniapp UI 接线：`onAccountLocked` → `reLaunch` 独立锁定页。
 * 锁定页只读服务端 `msg`（缺省固定文案）、无自动请求 / 无自动重试（不循环）；唯一主操作
 * 「返回登录页」走 auth-sdk `clearSession('unauthenticated')` 清态回登录。错误仍以
 * `account-locked` 抛出（不静默成功）；并发 40118 去抖只 reLaunch 一次。
 * 细节见 error-code-matrix §2.5 / §4。
 */
export const MINIAPP_ACCOUNT_LOCKED_ROUTE = '/pages/account-locked/index'
/** 文案兜底来自 resolver（copy fallback），端内不再自写一份 40118 文案。 */
const ACCOUNT_LOCKED_PRESENTATION = resolveMiniAppErrorPresentation(40118) // Code.UNAUTHORIZED_ACCOUNT_LOCKED
export const MINIAPP_ACCOUNT_LOCKED_TITLE =
  ACCOUNT_LOCKED_PRESENTATION.copy.fallbackTitle ?? '账号已锁定'
export const MINIAPP_ACCOUNT_LOCKED_FALLBACK =
  ACCOUNT_LOCKED_PRESENTATION.copy.fallbackMessage ?? '账号已被锁定，请先解锁账号后再继续操作。'
export const ACCOUNT_LOCKED_RELAUNCH_DEBOUNCE_MS = 1_500

/** 40118 的端侧动作（resolver native override：route + logout，无 retry / 无 Web 解锁面板）。 */
export function getMiniAppAccountLockedActions(): readonly ErrorAction[] {
  return ACCOUNT_LOCKED_PRESENTATION.actions
}

/** resolver `page` 应为 account-locked；返回 false 时页面不应把它当锁定页入口。 */
export function isMiniAppAccountLockedPresentation(): boolean {
  return ACCOUNT_LOCKED_PRESENTATION.page === 'account-locked'
}

let lastServerMessage = ''
let lastRelaunchAt = 0

/** 记录本次 40118 的服务端文案（锁定页读取）；空串 = 用固定兜底文案。 */
export function setMiniAppAccountLockedMessage(message?: string): void {
  lastServerMessage = typeof message === 'string' ? message : ''
}

export function getMiniAppAccountLockedMessage(): string {
  return lastServerMessage !== '' ? lastServerMessage : MINIAPP_ACCOUNT_LOCKED_FALLBACK
}

/**
 * 40118 effect：记录文案 + `reLaunch` 到锁定页；已在锁定页 / 去抖窗口内不重复跳转。
 * `wx.reLaunch` 失败不抛出（错误仍由 runtime 以 account-locked 抛给调用方，页面 catch 仍可显示）。
 */
export function showMiniAppAccountLocked(input: { msg?: string } = {}): void {
  setMiniAppAccountLockedMessage(input.msg)

  const now = Date.now()
  if (
    getCurrentRoute() === MINIAPP_ACCOUNT_LOCKED_ROUTE ||
    now - lastRelaunchAt < ACCOUNT_LOCKED_RELAUNCH_DEBOUNCE_MS
  ) {
    return
  }
  lastRelaunchAt = now

  try {
    wx.reLaunch({ url: MINIAPP_ACCOUNT_LOCKED_ROUTE })
  } catch {
    // 页面栈尚未就绪：保留文案，错误仍会抛给调用页面（不会静默成功）。
  }
}

/** 测试用：清空文案 / 去抖状态。 */
export function resetMiniAppAccountLockedForTests(): void {
  lastServerMessage = ''
  lastRelaunchAt = 0
}
