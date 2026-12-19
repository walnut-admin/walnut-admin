import type { Router, RouteRecordRaw } from 'vue-router'
import { App404Route, App500Route, AppRootRoute, layoutConst } from '../routes/builtin'
import { mainoutConst } from '../routes/mainout'

/**
 * 动态路由树（权限路由）的唯一拆装入口。
 *
 * 旧实现登出/40120 后旧路由仍留在 `Layout` 下、新树只增不减。这里统一负责：
 * 拆掉本轮登记过的路由名、外部菜单页路由，恢复 404/500 兜底路由并清掉根 redirect；
 * 重建时再按新权限树重新登记。暴露给 `AppRouter` 的绑定在 `router/index.ts`。
 */
export interface IDynamicRouteManagerOptions {
  /** 承载权限子路由的父路由名称（默认 `Layout`） */
  rootName?: string
  /** 父路由缺失时用于恢复的干净根路由 */
  rootRoute?: RouteRecordRaw
  /** 无动态路由时仍需存在的兜底路由（404 捕获所有未知路径） */
  fallbackRoutes?: RouteRecordRaw[]
  /** 外部菜单页路由名（仅按权限树动态注册，需随重建清理） */
  externalLinkRouteName?: string
}

const DYNAMIC_ROUTE_FALLBACK_NAME_PREFIX = '__walnut_dynamic__'

/** 匿名动态路由的确定性兜底名称（由 path 派生，仅用 `[a-zA-Z0-9_]`）。 */
export function createDynamicRouteFallbackName(path: string): string {
  const slug = path.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '')

  return `${DYNAMIC_ROUTE_FALLBACK_NAME_PREFIX}${slug || 'root'}`
}

export function createDynamicRouteManager(
  router: Router,
  options: IDynamicRouteManagerOptions = {},
) {
  const rootName = options.rootName ?? layoutConst.root.name
  const rootRoute = options.rootRoute ?? AppRootRoute
  const fallbackRoutes = options.fallbackRoutes ?? [App404Route, App500Route]
  const externalLinkRouteName = options.externalLinkRouteName ?? mainoutConst.openExternal.name

  const addedRouteNames = new Set<string>()

  function resolveUniqueFallbackName(path: string): string {
    const base = createDynamicRouteFallbackName(path)
    if (!router.hasRoute(base) && !addedRouteNames.has(base)) return base

    let suffix = 2
    while (router.hasRoute(`${base}_${suffix}`) || addedRouteNames.has(`${base}_${suffix}`)) {
      suffix += 1
    }

    return `${base}_${suffix}`
  }

  function ensureRootRoute() {
    if (!router.hasRoute(rootName)) router.addRoute(rootRoute)
  }

  function clearRootRedirect() {
    const rootRecord = router.getRoutes().find((route) => route.name === rootName)
    if (rootRecord) (rootRecord as { redirect?: unknown }).redirect = undefined
  }

  function ensureFallbackRoutes() {
    for (const route of fallbackRoutes) {
      if (route.name !== undefined && !router.hasRoute(route.name)) router.addRoute(route)
    }
  }

  /**
   * 拆掉旧权限路由树：移除登记过的子路由、外部菜单页路由，恢复兜底路由与根 redirect。
   * 之后旧路径会落到 404，而不是继续命中已撤销的页面。
   */
  function teardown() {
    for (const name of [...addedRouteNames]) {
      if (router.hasRoute(name)) router.removeRoute(name)
    }
    addedRouteNames.clear()

    if (router.hasRoute(externalLinkRouteName)) router.removeRoute(externalLinkRouteName)

    ensureRootRoute()
    clearRootRedirect()
    ensureFallbackRoutes()
  }

  /**
   * 把新权限树路由挂到根路由下并记录名称，供下一轮 teardown 精确移除。
   *
   * 匿名路由（无 name）在 Vue Router 里无法按名移除 —— 克隆一份并分配由 path 派生的
   * 确定性兜底名（冲突时追加序号），否则登出 / 权限撤销后旧匿名页面会永久留在 Layout 下。
   */
  function addLayoutRoutes(routes: readonly RouteRecordRaw[]) {
    ensureRootRoute()

    for (const route of routes) {
      if (route.name !== undefined) {
        if (router.hasRoute(route.name)) continue

        router.addRoute(rootName, route)
        addedRouteNames.add(String(route.name))
        continue
      }

      const fallbackName = resolveUniqueFallbackName(route.path)
      const routeWithName = { ...route, name: fallbackName } as RouteRecordRaw

      router.addRoute(rootName, routeWithName)
      addedRouteNames.add(fallbackName)
    }

    ensureFallbackRoutes()
  }

  /** 一次完整替换（测试 / 其他调用方）：先拆旧树，再挂新树。 */
  function rebuild(routes: readonly RouteRecordRaw[]) {
    teardown()
    addLayoutRoutes(routes)
  }

  return {
    teardown,
    rebuild,
    addLayoutRoutes,
    getAddedRouteNames: () => [...addedRouteNames],
  }
}

export type AppDynamicRouteManager = ReturnType<typeof createDynamicRouteManager>
