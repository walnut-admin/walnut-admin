import type { RoleModeType, RoleType } from './role'
import { AppPermissions } from './permissions'
import { Role, RoleMode } from './role'

/**
 * 权限匹配纯函数（跨端唯一实现：server permission.guard 与 admin user-permission 共用）。
 * 精确优先；授予侧 `:`/`.` 边界通配；`*` 仅 root；数组缺省 and（fail-closed）；
 * 反向不匹配（需求串带 `*` 不会被具体授予串命中）。
 * `orRole` 不接线（D-8，无生产调用方）：角色门归 @HasRole，OR 进 permission 是隐式后门。
 * 细节见 plans/auth-r2-policy-management-plan.md §5.1。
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

/** 需求侧（装饰器元数据 / admin 组件的 `auths` 声明） */
export interface IWalnutAdminPermissionRequirement {
  /** 单串或数组；数组的 mode 未声明时按 and（fail-closed） */
  permissions?: string | readonly string[]
  mode?: IWalnutAdminPermissionMatchMode
  /** 角色替代腿：任一角色命中即通过（与 permissions 是 OR 关系；本包内不参与 guard 接线） */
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
 * 授予串是否为「带分隔符边界的末尾通配」并命中需求串。只认 `*` 前一位是 `:` 或 `.` 的形态：`system:user:*` / `art.*`。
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
 * **无生产调用方**（D-8）：保留为显式 `@HasPermissionOrRole` 语义的测试基座。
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

/**
 * visitor（访客角色）只读权限后缀白名单（产品语义，跨端唯一真源）。
 * visitor = 所有页面可见 + 只读，不能改数据库；菜单行可能同时挂写权限，
 * 因此只能从后缀派生非写动作，不能把整行 permission 原样并入。
 * 口径：`list/read/tree/detail/export/download`、读取类 `getDevice/getSnapshot`、
 * 监控只读指标、ALI STS；不含 `mine/refresh/reset/lock/ban/recover`。
 * 设备隐私反查（`getCurrentUser/getHistoryUsers`）不在白名单；设备敏感只读端点
 * 另由 root/developer/admin 角色策略收口。
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/authorization.md
 */
export const WalnutAdminConstVisitorReadOnlyPermissionSuffixes: ReadonlySet<string> = new Set([
  'list',
  'read',
  'tree',
  'detail',
  'export',
  'download',
  'getDevice',
  'getSnapshot',
  'cpu',
  'memory',
  'memory-heap',
  'memory-rss',
  'os',
  'system',
  'disk',
  'battery',
  'time',
  'network',
  'postgres',
])

/** 权限串是否属于 visitor 可持有的只读动作（含 ALI STS 白名单） */
export function isWalnutAdminVisitorReadOnlyPermission(permission: string): boolean {
  if (permission === AppPermissions.SHARED.ALI.STS) {
    return true
  }

  const separator = permission.lastIndexOf(':')
  const suffix = separator >= 0 ? permission.slice(separator + 1) : permission
  return WalnutAdminConstVisitorReadOnlyPermissionSuffixes.has(suffix)
}
