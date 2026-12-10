/**
 * 登录路由守卫（纯逻辑 + 薄 wx 包装）。
 *
 * 本端没有 vue-router（weapp-vite 的 pages 是显式数组，见 `app.vue` 的 `defineAppJson`），
 * 所以拦截分三层，缺一不可：
 *   1. `app.vue` 的 `onShow`（冷启动 / 回前台）用 `shouldRedirectToLogin` 判一次；
 *   2. **受保护页面的 `onShow`**（首页 / 组件 / 我的）用 `guardProtectedPageOnShow` 每次
 *      显示都判一次 —— 小程序切 tab **不会**触发 App.onShow，已打开的页面实例只能靠
 *      页面自己的 onShow 重新检查；token 在运行期被清（退出登录 / 40102 / 外部清 storage）
 *      后，用户切 tab 仍能看到主体内容就是这个缺口；
 *   3. 请求层在 401 / 刷新失败时清 token 后调 `reLaunchToLogin`（见 `src/http/axios-client.ts`）。
 *
 * 为什么不能让 `getAccessToken()` 带模块级缓存：退出登录只清 storage 时，内存里的旧
 * 会话会让上面三层全部误判为已登录。token 读取永远以 storage 为真源（见 auth-token.ts）。
 */

import { getAccessToken } from '@/api/auth-token'
import { clearKeepAlive } from '@/composables/keep-alive'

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
 * 未登录且不在登录页 ⇒ 跳登录。
 * `route` 为空（app onLaunch 阶段 getCurrentPages 尚未就绪）时按「需要拦截」处理：
 * 没有 token 的用户无论如何都该去登录页。
 */
export function shouldRedirectToLogin(input: { accessToken: string; route: string }): boolean {
  if (input.accessToken) return false
  return !isLoginRoute(input.route)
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
 * `clearAuthSession()` 也会清一次；重复清只是代数自增，没有副作用。
 */
export function reLaunchToLogin(): void {
  clearKeepAlive()
  try {
    wx.reLaunch({ url: LOGIN_ROUTE })
  } catch {
    // 页面栈尚未就绪（极早期 onLaunch）时忽略：app onShow 会再判一次。
  }
}

/**
 * 受保护页面（首页 / 组件 / 我的）的 `onShow` 守卫：无 token 立即弹回登录页。
 *
 * 这是 app 级守卫的必要补充：小程序切 tab 不触发 App.onShow，页面实例也不会重建，
 * 所以「已打开的主包页面」在 token 失效后仍会原样显示。页面 onShow 是唯一会在每次
 * tab 切换 / 返回时触发的时机。返回值仅用于测试与调用方短路（false = 已重定向）。
 */
export function guardProtectedPageOnShow(): boolean {
  if (!shouldRedirectToLogin({ accessToken: getAccessToken(), route: getCurrentRoute() })) {
    return true
  }

  reLaunchToLogin()
  return false
}
