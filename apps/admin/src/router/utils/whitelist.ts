import type { RouteRecordRaw } from 'vue-router'

/** 路由是否显式要求登录（`_auth: true`）。这类路径永远不能被白名单绕过。 */
export function isAuthRequiredRoute(route: Pick<RouteRecordRaw, 'meta'>): boolean {
  return route.meta?._auth === true
}

/**
 * 构造**公开**白名单：只收不需要登录的路径（不含 `_auth: true` 路由）。
 *
 * 旧实现把 `mainoutRoutes` 全部塞进白名单，`testFrontAuth` 等 `_auth: true` 页面
 * 被先判的白名单分支放行；白名单构造与守卫判定两处都按「`_auth: true` 优先」收口。
 */
export function buildWhiteListPaths(
  routes: readonly Pick<RouteRecordRaw, 'path' | 'meta'>[],
  extraPaths: readonly string[] = [],
): string[] {
  const paths: string[] = []

  const add = (path: string) => {
    if (path !== '' && !paths.includes(path)) paths.push(path)
  }

  for (const route of routes) {
    if (!isAuthRequiredRoute(route)) add(route.path)
  }

  for (const path of extraPaths) add(path)

  return paths
}
