import type { IWalnutAdminPermissionMatchMode } from '@walnut/contract'
import { matchesWalnutAdminPermission, matchesWalnutAdminPermissionList } from '@walnut/contract'

/**
 * 导航 / 页面权限判定（薄封装共享 matcher；不实现第二套通配规则）。
 * 唯一判定是 `@walnut/contract` 的 `matchesWalnutAdminPermission(List)`：
 * 精确优先、授予侧 `:` / `.` 边界通配、需求 `*` 仅 root、数组缺省 and（fail-closed）。
 * 本模块只把菜单 / registry 的需求形状归一成 matcher 入参。
 * `permissionStrings === null`（数据未到）不按权限过滤；`[]` 交给 matcher 判 false。
 */
export type NavigationPermissionRequirement =
  | string
  | readonly string[]
  | {
      permissions?: string | readonly string[] | null
      mode?: IWalnutAdminPermissionMatchMode
    }

export interface NavigationPermissionMatchOptions {
  /** root 身份只来自服务端权威快照；缺省 false（不从 grants 里的 `*` 推断）。 */
  isRoot?: boolean
}

function isPermissionList(
  requirement: NavigationPermissionRequirement,
): requirement is readonly string[] {
  return Array.isArray(requirement)
}

function matchMode(value: unknown): IWalnutAdminPermissionMatchMode {
  return value === 'or' ? 'or' : 'and'
}

/**
 * 需求是否满足：null / undefined / '' 无需求 ⇒ true；字符串走 matcher；数组缺省 AND；
 * `{ permissions, mode }` 用显式 mode（空需求 fail-closed）；granted=null（数据未到）⇒ true。
 */
export function isPermissionSatisfied(
  requirement: NavigationPermissionRequirement | null | undefined,
  granted: readonly string[] | null,
  options: NavigationPermissionMatchOptions = {},
): boolean {
  if (requirement === null || requirement === undefined) return true
  if (typeof requirement === 'string') {
    if (requirement === '') return true
    if (granted === null) return true
    return matchesWalnutAdminPermission(granted, requirement, {
      isRoot: options.isRoot === true,
    })
  }

  if (granted === null) return true

  if (isPermissionList(requirement)) {
    return matchesWalnutAdminPermissionList(granted, requirement, 'and', {
      isRoot: options.isRoot === true,
    })
  }

  const permissions = requirement.permissions
  if (permissions === null || permissions === undefined) return false
  return matchesWalnutAdminPermissionList(granted, permissions, matchMode(requirement.mode), {
    isRoot: options.isRoot === true,
  })
}

/** 需求是否声明了至少一个非空权限串（用于诊断 / 测试，不参与判定）。 */
export function hasPermissionRequirement(
  requirement: NavigationPermissionRequirement | null | undefined,
): boolean {
  if (requirement === null || requirement === undefined) return false
  if (typeof requirement === 'string') return requirement !== ''
  if (isPermissionList(requirement)) return requirement.some((item) => item !== '')
  const permissions = requirement.permissions
  if (typeof permissions === 'string') return permissions !== ''
  return Array.isArray(permissions) && permissions.some((item) => item !== '')
}
