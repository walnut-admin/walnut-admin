/**
 * 登录路由守卫（纯逻辑 + 薄 wx 包装）。
 *
 * 本端没有 vue-router（weapp-vite 的 pages 是显式数组，见 `app.vue` 的 `defineAppJson`），
 * 所以拦截分三层，缺一不可：
 *   1. `app.vue` 的 `onShow`（冷启动 / 回前台）用 `shouldRedirectToLogin` 判一次；
 *   2. **受保护页面的 `onShow`**（首页 / 组件 / 我的）用 `guardProtectedPageOnShow` 每次
 *      显示都判一次 —— 小程序切 tab **不会**触发 App.onShow，已打开的页面实例只能靠
 *      页面自己的 onShow 重新检查；token 在运行期被清（退出登录 / 40102 / 外部清 storage）
 */

import type { MiniAppPageEntry } from '@/app-page-registry'
import { getAccessToken, isCurrentSessionRoot } from '@/api/auth-token'
import { APP_PAGE_REGISTRY, findPageByRoute } from '@/app-page-registry'
import { clearKeepAlive } from '@/composables/keep-alive'
import { evaluatePageAccess, resolveAccessFallbackRoute } from '@/navigation/page-access'
import { getNavigationProjectionState, readStoredProjection } from '@/navigation/projection-store'

export const LOGIN_ROUTE = '/pages/login/index'
export const HOME_ROUTE = '/pages/home/index'

/** automator / getCurrentPages 的 route 可能带前导 `/`，统一成 app.json 写法。 */
export function normalizeRoute(route: string): string {
  return `/${route.replace(/^\/+|\/+$/g, '')}`
}

export function isLoginRoute(route: string): boolean {
  return normalizeRoute(route) === LOGIN_ROUTE
}

/**
 * 未登录且当前页需要登录 ⇒ 跳登录。
 * 登录页与 registry 中 `requiresAuth: false` 的公开页（如协议 web-view 页）放行；
 * `route` 为空（app onLaunch 阶段 getCurrentPages 尚未就绪）时按「需要拦截」处理：
 * 没有 token 的用户无论如何都该去登录页。
 */
export function shouldRedirectToLogin(input: { accessToken: string; route: string }): boolean {
  if (input.accessToken) return false
  if (isLoginRoute(input.route)) return false

  const route = normalizeRoute(input.route)
  if (route === '/') return true
  const path = route.split('?')[0] ?? route
  return findPageByRoute(path)?.requiresAuth !== false
}

/** 已登录却在登录页 ⇒ 回首页（避免登录后按返回键又看到登录页）。 */
export function shouldLeaveLogin(input: { accessToken: string; route: string }): boolean {
  return Boolean(input.accessToken) && isLoginRoute(input.route)
}

/** 当前页面路由（app onShow / 页面 onShow 都可用）。 */
export function getCurrentRoute(): string {
  try {
    const pages = getCurrentPages()
    const current = pages[pages.length - 1] as { route?: string } | undefined
    return current?.route ? normalizeRoute(current.route) : ''
  } catch {
    return ''
  }
}

/**
 * 统一 reLaunch 到登录页（服务端 401 / 本地无 token 都走这里）。
 *
 * 这里同时清 keep-alive：能走到登录页说明会话已不可用（token 缺失 / 401 / 刷新失败），
 * 不能把上一个会话的页面缓存（profile 的 auth-session、语言包等）带进下一次登录。
 */
export function reLaunchToLogin(): void {
  clearKeepAlive()
  try {
    wx.reLaunch({ url: LOGIN_ROUTE })
  } catch {
    // 页面栈尚未就绪（极早期 onLaunch）时忽略：app onShow 会再判一次。
  }
}

/** 同一目标 / 来回反弹在这个窗口内重复触发时视为 reLaunch 循环。 */
const ACCESS_REDIRECT_LOOP_WINDOW_MS = 1500

export interface GuardNavigationAccessOptions {
  /** 单测注入自定义 registry；运行期默认 `APP_PAGE_REGISTRY`。 */
  registry?: readonly MiniAppPageEntry[]
}

function shouldSkipAccessRedirect(fromRoute: string, toRoute: string, now: number): boolean {
  const last = getNavigationProjectionState().lastAccessRedirect
  if (!last || now - last.at > ACCESS_REDIRECT_LOOP_WINDOW_MS) return false

  const from = normalizeRoute(fromRoute)
  // 重复跳同一目标（reLaunch 异步，页面栈尚未更新）或 A→B→A 快速反弹都跳过。
  return (
    (last.fromRoute === from && last.toRoute === toRoute) ||
    (last.toRoute === from && last.fromRoute === toRoute)
  )
}

/**
 * 页面级访问守卫（W-01）：隐藏 tab 仍可被 `switchTab` / 深链打开，菜单隐藏页也可被
 * `navigateTo` 直达；这里按当前导航投影复核路由并回落默认首页。投影尚未加载时不拦截，
 * 避免启动竞态误跳转；安全仍由服务端鉴权保证。root 身份取自当前 AT payload
 * （`isCurrentSessionRoot`，与 `projectMenu` 同一套 `isWalnutAdminRootActor` 语义）。
 */
function guardNavigationAccess(route: string, options: GuardNavigationAccessOptions = {}): boolean {
  if (!route || isLoginRoute(route)) return true

  const projection = readStoredProjection()
  if (!projection) return true

  const registry = options.registry ?? APP_PAGE_REGISTRY
  const isRoot = isCurrentSessionRoot()
  if (evaluatePageAccess({ route, projection, registry, isRoot }).allowed) return true

  const fallback = resolveAccessFallbackRoute(projection, registry, { isRoot })
  const target = fallback ? `/${fallback}` : ''
  const normalizedRoute = normalizeRoute(route)
  if (!target || normalizedRoute === target) return false

  const now = Date.now()
  if (shouldSkipAccessRedirect(route, target, now)) return false

  try {
    wx.reLaunch({ url: target })
    getNavigationProjectionState().lastAccessRedirect = {
      fromRoute: normalizedRoute,
      toRoute: target,
      at: now,
    }
  } catch {
    // 页面栈尚未就绪（极早期 onShow）时忽略：下一次 onShow 再判。
  }
  return false
}

/**
 * 受保护页面 onShow 守卫：无 token 立即弹回登录页；有 token 再复核权限投影（隐藏 tab /
 * 菜单隐藏页拒绝直达）。切 tab 不触发 App.onShow、页面实例也不重建，必须每次 onShow 复检。
 */
export function guardProtectedPageOnShow(options: GuardNavigationAccessOptions = {}): boolean {
  const route = getCurrentRoute()

  if (shouldRedirectToLogin({ accessToken: getAccessToken(), route })) {
    reLaunchToLogin()
    return false
  }

  return guardNavigationAccess(route, options)
}

/**
 * 投影变化时立即复核**当前路由**：当前页可能因新投影变成隐藏 tab / 菜单隐藏页，不能再
 * 等下一次页面 onShow（异步投影到达 / 角色刷新时页面通常正在前台）。无 token 时跳过，
 * 交由登录守卫处理；reLaunch 循环保护与 onShow 守卫共用同一份记录。
 */
export function enforcePageAccessOnProjectionChange(): boolean {
  if (!getAccessToken()) return true
  return guardNavigationAccess(getCurrentRoute())
}
