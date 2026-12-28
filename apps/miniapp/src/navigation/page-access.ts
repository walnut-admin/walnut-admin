import type { ProjectionResult } from './menu-projection'
import type { NavigationPermissionMatchOptions } from './permission-match'
import type { MiniAppPageEntry } from '@/app-page-registry'
import { APP_PAGE_REGISTRY, normalizePageRoute } from '@/app-page-registry'
import { isPermissionSatisfied } from './permission-match'

/**
 * 页面级访问判定（W-01 深链 / switchTab 收口，纯函数）。
 * tab 页看投影 `visible`；普通页在 `entries` 可见 ⇒ 允许，被菜单隐藏记入
 * `blockedPageKeys` ⇒ 拒绝；声明 `menuControlled` 的动态入口页在菜单未授予（无菜单行）
 * 时同样拒绝；未纳入菜单的内部页（password / scan / mfa）保持可达。
 * registry 页面权限同口径走共享 matcher（通配 / AND / OR）；`permissionStrings === null`
 * （数据未到）不因缺数据拦截。只是路由层 UX 兜底，安全仍由服务端鉴权保证。
 */
export type PageAccessDenyReason =
  | 'UNKNOWN_PAGE'
  | 'HIDDEN_TAB'
  | 'HIDDEN_PAGE'
  | 'PERMISSION_DENIED'

export type PageAccessDecision =
  | { allowed: true }
  | { allowed: false; reason: PageAccessDenyReason }

export interface PageAccessInput extends NavigationPermissionMatchOptions {
  route: string
  projection: ProjectionResult
  registry?: readonly MiniAppPageEntry[]
}

export function evaluatePageAccess(input: PageAccessInput): PageAccessDecision {
  const registry = input.registry ?? APP_PAGE_REGISTRY
  const route = normalizePageRoute(input.route)
  const page = registry.find((entry) => entry.route === route)

  if (!page) return { allowed: false, reason: 'UNKNOWN_PAGE' }

  if (
    !isPermissionSatisfied(page.permission, input.projection.permissionStrings, {
      isRoot: input.isRoot,
    })
  ) {
    return { allowed: false, reason: 'PERMISSION_DENIED' }
  }

  if (page.kind === 'tab') {
    const tab = input.projection.tabs.find((item) => item.pageKey === page.pageKey)
    if (tab && !tab.visible) return { allowed: false, reason: 'HIDDEN_TAB' }
    return { allowed: true }
  }

  if (page.kind === 'page') {
    if (input.projection.entries.some((entry) => entry.pageKey === page.pageKey)) {
      return { allowed: true }
    }
    if (input.projection.blockedPageKeys.includes(page.pageKey)) {
      return { allowed: false, reason: 'HIDDEN_PAGE' }
    }
    if (page.menuControlled === true) {
      // 菜单授予被移除（服务端菜单树不再包含该行）→ 入口消失且深链直达同样拒绝，
      // 不能因为「没有 blockedPageKeys 记录」而回退成内部页放行。
      return { allowed: false, reason: 'HIDDEN_PAGE' }
    }
    return { allowed: true }
  }

  // hidden 页（登录 / MFA）不参与菜单投影；登录态由三层 token 守卫负责。
  return { allowed: true }
}

/**
 * 被拒绝时的安全回落路由：优先 indexRoute，其次可见 tab，最后 registry 默认 tab。
 * 逐个用同一判定复核，避免 TAB_FALLBACK 极端场景把默认首页指向隐藏 tab（W-06）。
 */
export function resolveAccessFallbackRoute(
  projection: ProjectionResult,
  registry: readonly MiniAppPageEntry[] = APP_PAGE_REGISTRY,
  options: NavigationPermissionMatchOptions = {},
): string {
  const candidates = [
    projection.indexRoute,
    ...projection.tabs.filter((tab) => tab.visible).map((tab) => tab.route),
    ...registry.filter((page) => page.kind === 'tab').map((page) => page.route),
  ]
  const seen = new Set<string>()

  for (const candidate of candidates) {
    const route = normalizePageRoute(candidate)
    if (!route || seen.has(route)) continue
    seen.add(route)
    if (evaluatePageAccess({ route, projection, registry, ...options }).allowed) return route
  }

  return ''
}
