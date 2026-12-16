import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router'
import { isNil, isUndefined } from 'lodash-es'

export interface IBeforeEachHandlerDeps {
  getAccessToken: () => string
  isPathInWhiteList: (path: string) => boolean
  getIndexMenuName: () => string | undefined
  getProfileId: () => unknown
  fetchProfile: () => Promise<void>
  isLockedProfileError: (error: unknown) => boolean
  onInitLockState: () => Promise<void>
  isLocked: () => boolean
  getMenusLength: () => number
  runCoreFn1: () => Promise<boolean>
  hasRoute: (name: string) => boolean
  addMissingPermissionsRoute: () => void
  missingPermissionsName: string
  authPath: string
}

/**
 * `beforeEach` 的纯决策函数（依赖注入，单测不启动 Vue / Pinia / Router）。
 *
 * 顺序：`_auth: true` 优先于白名单 → 公开白名单 / `_auth: false` 放行 → 无 AT 回登录页
 * → `_authFlow`（锁屏/MFA）凭 AT 跳过 profile/menu → 拉 profile / 锁状态 / 构建动态路由。
 */
export function createBeforeEachHandler(deps: IBeforeEachHandlerDeps) {
  return async (to: RouteLocationNormalized): Promise<true | RouteLocationRaw | undefined> => {
    const hasToken = Boolean(deps.getAccessToken())
    const requiresAuth = to.meta?._auth === true

    // 白名单只对「未显式要求登录」的路由生效：即使历史遗留条目把 `_auth: true`
    // 路径塞进白名单，也不能绕过认证判定。
    if (!requiresAuth && deps.isPathInWhiteList(to.path)) {
      // Login and push to auth page, will go index menu
      if (hasToken && to.path === deps.authPath) {
        const indexMenuName = deps.getIndexMenuName()
        // 首页菜单未就绪（如仅恢复 AT 尚未拉权限）：不能返回非法 `{ name: undefined }`，先放行。
        return indexMenuName ? { name: indexMenuName } : true
      }
      return true
    }

    // since almost all the routes are fetch from backend
    // default _auth would be undefined
    // this flag below should only works for hard-coded routes in frontend codes
    if (!isUndefined(to.meta?._auth) && !to.meta._auth) return true

    // No token, next to auth page and return
    if (!hasToken) return { path: deps.authPath, replace: true }

    // 锁屏 / MFA 等认证流程页：有 AT 即可进入，但不要在这里拉 profile/menu
    if (to.meta?._authFlow === true) return true

    // Get user info
    if (isNil(deps.getProfileId())) {
      try {
        // fetch profile
        await deps.fetchProfile()
      } catch (error) {
        // 锁定态**硬刷新 / 新标签页**：`getProfile` 被 Lock guard 拦成 40118，响应拦截器
        // 已注册 `/lock` 路由并 replace 过去。这里必须接住并补读一次 LockFree 的锁状态 ——
        // 否则 app-lock store 停在默认值（`lockMode=default`），`/lock` 渲染成免密按钮，
        if (deps.isLockedProfileError(error)) {
          await deps.onInitLockState()
          return to.fullPath
        }
        throw error
      }
      // LINK https://router.vuejs.org/guide/advanced/dynamic-routing.html#adding-routes-inside-navigation-guards
      return to.fullPath
    }

    // user locked, early return
    if (deps.isLocked()) {
      return true
    }

    // not locked => Get permission
    if (deps.getMenusLength() === 0) {
      // At this step, user has login but didn't got dynamic routes generated
      // Below we call app core fn1 to handle logic
      const hasPermissions = await deps.runCoreFn1()

      // If no permissions, redirect to missing permissions page
      if (!hasPermissions) {
        if (!deps.hasRoute(deps.missingPermissionsName)) deps.addMissingPermissionsRoute()
        return { name: deps.missingPermissionsName, replace: true }
      }

      // LINK https://router.vuejs.org/guide/advanced/dynamic-routing.html#adding-routes-inside-navigation-guards
      return to.fullPath
    }
  }
}
