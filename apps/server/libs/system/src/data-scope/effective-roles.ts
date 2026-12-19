import type { RoleModeType } from '@walnut/contract'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'

/**
 * 有效角色解析的唯一纯函数口径（与 `RbacAuthorizationProvider` / `RolesGuard` 同语义）：
 * realm + status 过滤后按 junction 绑定序，COMBINE 取全部、SWITCH 取 currentRole
 * （失效/缺省回退首角色），空集 fail-closed。BE-04：操作者高角色判据 / 数据权限收口到此；
 * 目标保护（isProtectedTargetUser）固定按 COMBINE 取全部启用绑定角色，避开当前降权切换。
 */

export interface IWalnutAdminEffectiveRole {
  id: string
  roleName: string
  status: boolean
  realm?: string | null
}

export interface IWalnutAdminEffectiveRoleUser {
  roleMode: RoleModeType
  currentRole: string | null
  realm?: string | null
}

export interface IWalnutAdminEffectiveRoleSelection<
  T extends IWalnutAdminEffectiveRole = IWalnutAdminEffectiveRole,
> {
  effectiveRoleMode: RoleModeType
  /** 有效角色（COMBINE = 全部；SWITCH = 当前/回退角色；按绑定顺序） */
  roles: T[]
  roleIds: string[]
  roleNames: string[]
  /** SWITCH 下实际生效的当前角色 id（空集为 null） */
  currentRole: string | null
  /** 有效当前角色名（空集为空串） */
  currentRoleName: string
}

/** 纯 id 选择：给定已按绑定顺序排序的启用角色 id，按 effectiveRoleMode 收窄 */
export function selectWalnutAdminEffectiveRoleIds(
  effectiveRoleMode: RoleModeType,
  currentRoleId: string | null,
  orderedEnabledRoleIds: readonly string[],
): { roleIds: string[]; currentRole: string | null; currentRoleIndex: number } {
  if (orderedEnabledRoleIds.length === 0) {
    return { roleIds: [], currentRole: null, currentRoleIndex: -1 }
  }

  if (effectiveRoleMode === WalnutAdminConstRoleMode.COMBINE) {
    return {
      roleIds: [...orderedEnabledRoleIds],
      currentRole: currentRoleId,
      currentRoleIndex: 0,
    }
  }

  const index =
    currentRoleId !== null && currentRoleId !== ''
      ? orderedEnabledRoleIds.indexOf(currentRoleId)
      : -1

  if (index >= 0) {
    const currentRole = orderedEnabledRoleIds[index]!
    return { roleIds: [currentRole], currentRole, currentRoleIndex: index }
  }

  const firstRole = orderedEnabledRoleIds[0]!
  return { roleIds: [firstRole], currentRole: firstRole, currentRoleIndex: 0 }
}

/** 解析用户的**有效角色集合**（realm + status 过滤 + effectiveRoleMode + currentRole） */
export function resolveWalnutEffectiveRoles<T extends IWalnutAdminEffectiveRole>(input: {
  /** 用户行；缺失时按 admin 域 / SWITCH / 无 currentRole 处理（供目标保护等容错路径） */
  user: IWalnutAdminEffectiveRoleUser | null | undefined
  /** junction 绑定顺序（`findRoleIdsByUserId` 已按 roleId 排序） */
  boundRoleIds: readonly string[]
  /** 绑定角色行（顺序不保证时仍按 boundRoleIds 排序） */
  roles: readonly T[]
  effectiveRoleMode: RoleModeType
}): IWalnutAdminEffectiveRoleSelection<T> {
  const userRealm = input.user?.realm ?? 'admin'
  const currentRoleId = input.user?.currentRole ?? null
  const rolesById = new Map(input.roles.map((role) => [role.id, role]))

  const enabledRoles: T[] = []
  for (const id of input.boundRoleIds) {
    const role = rolesById.get(id)
    if (role === undefined) continue
    if (role.status !== true) continue
    if ((role.realm ?? 'admin') !== userRealm) continue
    enabledRoles.push(role)
  }

  const orderedEnabledRoleIds = enabledRoles.map((role) => role.id)
  const selection = selectWalnutAdminEffectiveRoleIds(
    input.effectiveRoleMode,
    currentRoleId,
    orderedEnabledRoleIds,
  )

  const selectedIds = new Set(selection.roleIds)
  const selectedRoles = enabledRoles.filter((role) => selectedIds.has(role.id))
  const currentRoleName =
    selectedRoles.find((role) => role.id === selection.currentRole)?.roleName ??
    selectedRoles[0]?.roleName ??
    ''

  return {
    effectiveRoleMode: input.effectiveRoleMode,
    roles: selectedRoles,
    roleIds: selectedRoles.map((role) => role.id),
    roleNames: selectedRoles.map((role) => role.roleName),
    currentRole: selection.currentRole,
    currentRoleName,
  }
}
