import type { RouteRecordSingleView } from 'vue-router'
import type { IStoreApp } from '@/store/types'
import { defineStore } from 'pinia'
import { getCurrentInstance } from 'vue'
import { useAppRouter } from '@/router/index'
import { layoutConst } from '@/router/routes/builtin'
import { mainoutConst, mainoutRoutes } from '@/router/routes/mainout'
import { buildWhiteListPaths } from '@/router/utils/whitelist'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

const useAppStoreRouteInside = defineStore(StoreKeys.APP_ROUTE, {
  state: (): IStoreApp.Route => ({
    // 公开白名单不含 `_auth: true` 路由（CL-14）；动态认证流程页也不进白名单，
    // 改由路由 meta `_authFlow` 在「已有 AT」之后显式放行。
    whiteListPath: buildWhiteListPaths(mainoutRoutes, [
      layoutConst.redirect.path,
      layoutConst.notFound.path,
      layoutConst.serverError.path,
    ]),
    dynamicAuthRouteNames: [],
  }),

  getters: {
    getWhiteListPath(state) {
      return state.whiteListPath
    },
  },

  actions: {
    isPathInWhiteList(path: string) {
      return this.whiteListPath.includes(path)
    },

    addDynamicAuthRoute(route: RouteRecordSingleView) {
      const { addRoute, hasRoute } = useAppRouter()

      if (!hasRoute(route.name as string)) {
        addRoute(mainoutConst.root.name, route)
      }

      if (route.name !== undefined && !this.dynamicAuthRouteNames.includes(route.name as string)) {
        this.dynamicAuthRouteNames.push(route.name as string)
      }
    },

    removeDynamicAuthRoute(route: RouteRecordSingleView) {
      const { hasRoute, removeRoute } = useAppRouter()

      if (hasRoute(route.name as string)) {
        removeRoute(route.name as string)
      }

      if (route.name !== undefined) {
        this.dynamicAuthRouteNames = this.dynamicAuthRouteNames.filter(
          (name) => name !== route.name,
        )
      }
    },

    /** 登出 / 角色切换时移除所有动态认证流程路由（锁屏 / MFA / 无权限页）。 */
    resetDynamicAuthRoutes() {
      const { hasRoute, removeRoute } = useAppRouter()

      for (const name of this.dynamicAuthRouteNames) {
        if (hasRoute(name)) removeRoute(name)
      }

      this.dynamicAuthRouteNames = []
    },
  },
})

const useAppStoreRouteOutside = () => useAppStoreRouteInside(store)

export function useAppStoreRoute() {
  if (getCurrentInstance()) return useAppStoreRouteInside()
  return useAppStoreRouteOutside()
}
