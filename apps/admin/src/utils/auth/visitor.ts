import { isWalnutAdminVisitorReadOnlyPermission, Role } from '@walnut/contract'

/**
 * 与 server 共用的只读后缀判据（规范真源：@walnut/contract `permission-match`）。
 * 这里保留 admin 既有导出名 `isVisitorReadOnlyPermission`，不再维护第二份后缀表。
 *
 * visitor 的权限串 = 可见菜单派生的只读后缀 + ALI STS；隐私面端点虽然在 controller 上
 * 挂了 `@VisitorDeny`（40105），但权限串里仍带 `:list` / `:read`，不能只靠 `hasPermission`
 * 判断能否请求 —— 需要额外的 visitor-only 身份判定。
 */
export const isVisitorReadOnlyPermission = isWalnutAdminVisitorReadOnlyPermission

export interface IVisitorProfileLike {
  roles_list?: Array<{ id?: string | null; roleName?: string | null; status?: boolean }> | null
  currentRole?: string | null
}

/**
 * 前端可判定口径的 visitor-only 近似：角色集合全是 visitor，或当前角色是 visitor 且
 * 权限串只有只读后缀（业务角色被 SWITCH 排除；COMBINE 带写权限不会误判）。
 */
export function isVisitorOnlyUser(
  profile: IVisitorProfileLike | null | undefined,
  permissions: readonly string[] = [],
): boolean {
  if (!profile) return false

  const activeRoles = (profile.roles_list ?? []).filter((role) => role.status !== false)
  if (activeRoles.length === 0) return false

  if (activeRoles.every((role) => role.roleName === Role.VISITOR)) return true

  const currentRole = activeRoles.find((role) => role.id === profile.currentRole)
  if (currentRole?.roleName !== Role.VISITOR) return false

  // 权限串为空（未加载完成/被清空）时不贸然隐藏，避免误伤。
  if (permissions.length === 0) return false

  return permissions.every(isVisitorReadOnlyPermission)
}
