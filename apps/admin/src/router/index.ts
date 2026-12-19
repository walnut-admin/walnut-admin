import type { App } from 'vue'
import type { RouteLocationRaw } from 'vue-router'

import { getCurrentInstance } from 'vue'
import { createRouter, createWebHistory, useRoute, useRouter } from 'vue-router'
import { useAppMessage } from '@/hooks/component/useMessage'
import { AppI18n } from '@/locales/index'
import { builtinRoutes } from './routes/builtin'
import { createDynamicRouteManager } from './utils/dynamic-routes'
import { parseQuery, stringifyQuery } from './utils/query'

export const AppRouter = createRouter({
  history: createWebHistory(),
  routes: builtinRoutes,
  strict: true,
  stringifyQuery,
  parseQuery,
})

/** 动态权限路由树的唯一管理器（登出 / 40120 / 切角色 / 首登都走它） */
export const appDynamicRoutes = createDynamicRouteManager(AppRouter)

/**
 * 只做 `app.use(router)`。
 *
 * 守卫的接线（`createRouterGuard`）**不在本模块**：守卫要用 store，而 store 侧要 import 本模块的
 * `AppRouter` / `useAppRouterPush` —— 两者放在一起就是 `router → guard → store → router` 的模块级
 */
export function setupRouter(app: App) {
  app.use(AppRouter)
  return AppRouter
}

export function useAppRoute() {
  return useRoute()
}

export function useAppRouter() {
  if (!getCurrentInstance()) {
    return AppRouter
  }

  return useRouter()
}

export async function useAppRouterPush(info: RouteLocationRaw) {
  try {
    return await AppRouter.push(info)
  } catch (error) {
    console.error('Router push', error)
    useAppMessage().warning(AppI18n().global.t('app.menu.error'))
    window.$loadingBar?.finish()
  }
}
