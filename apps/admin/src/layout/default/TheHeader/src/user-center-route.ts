/**
 * 头部「个人中心」入口的目标路由解析（纯函数）：
 * - admin realm 有 `Me` 路由 → 去 `Me`；
 * - app realm 没有 `Me`（或仅有最小自助页）→ 回落到 `AppSelfService`；
 * - 两者都不存在 → 返回 null（调用方隐藏/禁用入口，不硬跳不存在的路由）。
 */
export const USER_CENTER_ROUTE_CANDIDATES = ['Me', 'AppSelfService'] as const

export type UserCenterRouteName = (typeof USER_CENTER_ROUTE_CANDIDATES)[number]

export function resolveUserCenterRouteName(
  hasRoute: (name: string) => boolean,
): UserCenterRouteName | null {
  for (const name of USER_CENTER_ROUTE_CANDIDATES) {
    if (hasRoute(name)) return name
  }

  return null
}

export function isUserCenterRouteName(name: unknown): boolean {
  return (USER_CENTER_ROUTE_CANDIDATES as readonly unknown[]).includes(name)
}
