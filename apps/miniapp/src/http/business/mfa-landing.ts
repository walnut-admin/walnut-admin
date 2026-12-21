import { getCurrentRoute, LOGIN_ROUTE } from '@/pages/login/guard'
import { MFA_ROUTE, resolveMfaRedirect } from '@/pages/login/post-login'
import { isMiniAppMfaLanding, resolveMiniAppErrorPresentation } from './error-presentation'

/**
 * 非登录页的 40114（MFA 未完成）/ 40115（MFA 验证失败）统一落点（miniapp）。
 *
 * resolver（miniapp override）对这两个码给 `ui: 'inline'` + `tags: mfa-required / mfa-verify-failed`：
 *   - 已在登录页 / MFA 页 / 安全重置页（页内自带 MFA 表单）：由页面状态机 inline 承接，不打断；
 *   - 其它已登录页面：adapter 按 tag 统一 `reLaunch` 到 MFA 页（带白名单 `redirect`，回跳原页），
 *     用户不可能停在「只看到一句错误、没有出口」的页面。
 * 落点由 resolver 的 tag 判定，不写码表 if/else；1s 去抖防并发 40114/40115 叠跳。
 * 40119（step-up）是独立流程（resolver → step-up 页），本模块不处理。
 */
export const MINIAPP_MFA_REQUIRED_DEBOUNCE_MS = 1_000

/** 自带 MFA / 登录内联状态的页面：命中时不切页。 */
export const MINIAPP_MFA_INLINE_ROUTES: ReadonlySet<string> = new Set([
  LOGIN_ROUTE,
  MFA_ROUTE,
  '/pages/sign-recovery/index',
])

let lastNavigateAt = 0

function normalizeRoute(route: string): string {
  return `/${route.replace(/^\/+|\/+$/g, '')}`
}

/**
 * 纯函数：40114 / 40115 在给定当前路由下的统一落点。
 * 返回 null = 不切页（页面已能 inline 承接 / 路由尚未就绪 / 非 MFA 码）。
 */
export function resolveMiniAppMfaLandingRoute(input: {
  code: number
  meta?: Record<string, unknown>
  currentRoute?: string
}): string | null {
  const resolution = resolveMiniAppErrorPresentation(input.code, {
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  })
  if (!isMiniAppMfaLanding(resolution)) return null

  const currentRoute = normalizeRoute(input.currentRoute ?? getCurrentRoute())
  if (currentRoute === '/' || MINIAPP_MFA_INLINE_ROUTES.has(currentRoute)) return null

  const redirect = resolveMfaRedirect(currentRoute)
  return `${MFA_ROUTE}?redirect=${encodeURIComponent(redirect)}`
}

/** 记录去抖 + `reLaunch` 到 MFA 页；返回是否真的导航。 */
export function showMiniAppMfaLanding(input: {
  code: number
  meta?: Record<string, unknown>
  currentRoute?: string
}): boolean {
  const target = resolveMiniAppMfaLandingRoute(input)
  if (target === null) return false

  const now = Date.now()
  if (now - lastNavigateAt < MINIAPP_MFA_REQUIRED_DEBOUNCE_MS) return false
  lastNavigateAt = now

  try {
    wx.reLaunch({ url: target })
    return true
  } catch {
    // 页面栈未就绪：错误仍抛给调用页（调用页按 inline 处理）。
    return false
  }
}

/** 测试用：清去抖状态。 */
export function resetMiniAppMfaLandingForTests(): void {
  lastNavigateAt = 0
}
