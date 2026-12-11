import type { RoleModeType, RoleType } from '@walnut/contract'
import { Role, RoleMode } from '@walnut/contract'

/**
 * 权限匹配纯函数（P2-2，2026-12-11）。
 *
 * 语义（与计划 §3.3 P2-2 一一对应）：
 * 1. **精确匹配**优先：`system:user:list` 只匹配同名串；
 * 2. **授予侧通配符**：授予串以 `*` 结尾且前缀以 `:` 或 `.` 结尾时按前缀匹配 ——
 *    `system:user:*` 匹配 `system:user:list`（本仓真实权限串是冒号分隔），
 *    `art.*` 匹配 `art.add` / `art.add.sub`；
 *    **反向不匹配** —— 需求串带 `*`（如 `art.*`）不会被授予串 `art.add` 命中，
 *    否则「给了一个具体动作」会被解释成「给了整个命名空间」；
 * 3. `*` 仅 root：非 root 的授予串里出现 `*` 不产生任何匹配；需求串为 `*` 时只有 root 通过；
 * 4. 数组未显式 mode 时 **fail-closed（and）**：旧实现在数组无 mode 时 `canNext` 保持
 *    `true`（静默放行），本函数把「未声明」收敛为「必须全部命中」；
 * 5. `orRole`：任一角色命中即通过（权限点的角色替代腿，例如 `@HasRole` 与权限点二选一）。
 *
 * 本文件不依赖 Nest / Redis / DB，可完整单测。
 */

export type IWalnutAdminPermissionMatchMode = 'and' | 'or'

/** 授予侧（当前用户）的权限与角色面 */
export interface IWalnutAdminPermissionGrant {
  /** 权限串；可含授予侧前缀通配符（`system:user:*` / `art.*`）与 root 专用的 `*` */
  permissions: readonly string[]
  /** 角色名（`orRole` 腿使用；自定义角色是任意 string，内置角色用 `Role` 常量） */
  roleNames?: readonly string[]
  /** 是否 root（唯一允许 `*` 的身份；由调用方按 roleMode/currentRole 判定） */
  isRoot?: boolean
}

/** 需求侧（装饰器元数据） */
export interface IWalnutAdminPermissionRequirement {
  /** 单串或数组；数组的 mode 未声明时按 and（fail-closed） */
  permissions?: string | readonly string[]
  mode?: IWalnutAdminPermissionMatchMode
  /** 角色替代腿：任一角色命中即通过（与 permissions 是 OR 关系） */
  orRole?: readonly RoleType[]
}

function normalizePermissions(
  permissions: string | readonly string[] | undefined,
): readonly string[] {
  if (typeof permissions === 'string') {
    return permissions === '' ? [] : [permissions]
  }
  return (permissions ?? []).filter((permission) => permission !== '')
}

/**
 * 授予串是否为「带分隔符边界的末尾通配」并命中需求串。
 *
 * 只认 `*` 前一位是 `:` 或 `.` 的形态：`system:user:*` / `art.*`。
 * `system:user*` / `art*` 不猜边界（否则 `art*` 会把 `article:add` 也放进来）。
 * 前缀本身（含末尾分隔符）不算命中：`system:user:*` 不匹配 `system:user:` /
 * `system:user`，`art.*` 不匹配 `art.` / `art`。
 */
function matchesGrantWildcardPrefix(pattern: string, required: string): boolean {
  if (!pattern.endsWith('*')) {
    return false
  }

  const prefix = pattern.slice(0, -1)
  if (!prefix.endsWith(':') && !prefix.endsWith('.')) {
    return false
  }

  return required.startsWith(prefix) && required.length > prefix.length
}

/**
 * 单条权限是否被授予。
 *
 * @param granted 授予串集合（可含 `system:user:*` / `art.*`；`*` 只在 `isRoot` 时生效）
 * @param required 需求串；带 `*` 的需求串只做精确匹配（不做反向通配）
 */
export function matchesWalnutAdminPermission(
  granted: readonly string[],
  required: string,
  options: { isRoot?: boolean } = {},
): boolean {
  if (required === '') {
    return false
  }

  // 需求是 `*`：只有 root 能过（不是「谁被授予了 *」就能过）
  if (required === '*') {
    return options.isRoot === true
  }

  for (const pattern of granted) {
    if (pattern === required) {
      return true
    }

    if (pattern === '*') {
      if (options.isRoot === true) {
        return true
      }
      continue
    }

    // 授予侧前缀通配只支持 `:` / `.` 边界；需求串本身带 `*` 时不参与通配（反向不匹配）
    if (!required.includes('*') && matchesGrantWildcardPrefix(pattern, required)) {
      return true
    }
  }

  return false
}

/**
 * 多条需求串按 mode 判定。
 *
 * - `and`（缺省，fail-closed）：全部命中；
 * - `or`：任一命中；
 * - 空集合：false（不把「没有任何需求」解释为「人人可过」）。
 */
export function matchesWalnutAdminPermissionList(
  granted: readonly string[],
  required: string | readonly string[],
  mode: IWalnutAdminPermissionMatchMode = 'and',
  options: { isRoot?: boolean } = {},
): boolean {
  const requirements = normalizePermissions(required)
  if (requirements.length === 0) {
    return false
  }

  if (mode === 'or') {
    return requirements.some((permission) =>
      matchesWalnutAdminPermission(granted, permission, options),
    )
  }

  return requirements.every((permission) =>
    matchesWalnutAdminPermission(granted, permission, options),
  )
}

/**
 * 完整需求判定（权限 + orRole + root 通配）。
 */
export function matchesWalnutAdminPermissionRequirement(
  grant: IWalnutAdminPermissionGrant,
  requirement: IWalnutAdminPermissionRequirement,
): boolean {
  const roleNames = grant.roleNames ?? []

  if (requirement.orRole !== undefined && requirement.orRole.length > 0) {
    if (requirement.orRole.some((role) => roleNames.includes(role))) {
      return true
    }
  }

  if (requirement.permissions === undefined) {
    return false
  }

  return matchesWalnutAdminPermissionList(
    grant.permissions,
    requirement.permissions,
    requirement.mode ?? 'and',
    { isRoot: grant.isRoot === true },
  )
}

/** 由角色快照推导 isRoot（与 permission.guard 的 root 短路同口径） */
export function isWalnutAdminRootActor(
  roleMode: RoleModeType,
  roleNames: readonly string[],
  currentRoleName: string,
): boolean {
  if (roleMode === RoleMode.COMBINE) {
    return roleNames.includes(Role.ROOT)
  }

  return currentRoleName === Role.ROOT
}
