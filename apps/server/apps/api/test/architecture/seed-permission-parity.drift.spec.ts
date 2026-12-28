import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { isWalnutAdminVisitorReadOnlyPermission } from '@walnut-server/const/app/permission'
import { AppPermissions, SystemPermissions } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { scanAuthorizationMatrix } from '../api/auth/authorization-matrix.scan'

/**
 * seed 权限对账（BE-03 / R2-A）：DB seed ↔ `@walnut/contract` ↔ controller 装饰器。
 *
 * 判据：每个 contract / controller 权限点有 `sys_menu` 行或显式豁免；`sys_menu` 权限
 * 有内置角色授权或 root-only / visitor-derived 登记；角色/菜单/junction 无重复、悬空、
 * 悬空；全局唯一（角色名 / 菜单名 / 权限码）；自助权限授予内置非 visitor 角色（app-user
 * 最小自助）；visitor 显式授权仅只读；root 不写 junction。细则见各 `it` 失败信息。
 */

interface ISeedMenuRow {
  id: string
  pid: string | null
  type: string
  name: string | null
  path: string | null
  component: string | null
  title: string | null
  status: boolean
  permission: string | null
}

interface ISeedRoleRow {
  id: string
  role_name: string
  status: boolean
  data_scope: number
  is_super: boolean
  is_read_only: boolean
  require_mfa: boolean
  is_protected: boolean
}

interface ISeedRoleMenuRow {
  role_id: string
  menu_id: string
}

interface ISeedMenuExemption {
  owner: string
  reason: string
  expiresAt: string
}

const SEED_DIR = join(process.cwd(), 'db/seed')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 已登记豁免：contract 权限有意不进 `sys_menu`（当前无；新增必须给 owner/reason/expiresAt）。 */
const MENU_ROW_EXEMPTIONS: Readonly<Record<string, ISeedMenuExemption>> = {}

/** 仅 root 可达、无需 role_menu 的菜单权限（当前无；保留显式登记口）。 */
const ROOT_ONLY_PERMISSIONS: readonly string[] = []

/** 由 visitor「可见菜单只读派生」承载、无需显式 role_menu 的菜单权限（当前无）。 */
const VISITOR_DERIVED_PERMISSIONS: readonly string[] = []

const BUILT_IN_ROLES = {
  admin: 'admin',
  developer: 'developer',
  visitor: 'visitor',
  root: 'root',
  appUser: 'app-user',
} as const

/**
 * admin / developer 的内置自助权限点；偏好写入与 OPAQUE 改密是认证自助，
 * 不挂权限点，不在菜单 / 角色授权内。
 */
const SELF_SERVICE_ADMIN_PERMISSIONS = [
  SystemPermissions.USER.UPDATE_PROFILE,
  SystemPermissions.USER.DEVICE.LIST,
  SystemPermissions.USER.DEVICE.UPDATE_NAME,
  SystemPermissions.USER.DEVICE.LOCK,
  SystemPermissions.USER.DEVICE.UNLOCK,
  SystemPermissions.USER.DEVICE.FORCE_QUIT,
] as const

const CONTRACT_PERMISSION_ROOTS = {
  SystemPermissions,
  AppPermissions,
} as const

function readSeed<T>(name: string): T[] {
  return JSON.parse(readFileSync(join(SEED_DIR, name), 'utf8')) as T[]
}

function collectLeaves(node: unknown, out: string[] = []): string[] {
  if (typeof node === 'string') {
    out.push(node)
    return out
  }
  if (node !== null && typeof node === 'object') {
    for (const value of Object.values(node)) collectLeaves(value, out)
  }
  return out
}

const CONTRACT_PERMISSIONS = collectLeaves(CONTRACT_PERMISSION_ROOTS).sort()

function resolveContractExpression(expression: string): string | null {
  const trimmed = expression.trim()
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1)
  }

  const [root, ...keys] = trimmed.split('.')
  if (root === undefined) return null
  const rootObject = CONTRACT_PERMISSION_ROOTS[root as keyof typeof CONTRACT_PERMISSION_ROOTS]
  if (rootObject === undefined) return null

  let node: unknown = rootObject
  for (const key of keys) {
    if (node === null || typeof node !== 'object') return null
    node = (node as Record<string, unknown>)[key]
  }
  return typeof node === 'string' ? node : null
}

function controllerPermissions(): string[] {
  const scanned = scanAuthorizationMatrix()
  const resolved = new Set<string>()
  for (const item of scanned) {
    for (const expression of item.permission) {
      const value = resolveContractExpression(expression)
      if (value !== null) resolved.add(value)
    }
  }
  return [...resolved].sort()
}

const menus = readSeed<ISeedMenuRow>('sys_menu.json')
const roles = readSeed<ISeedRoleRow>('sys_role.json')
const roleMenus = readSeed<ISeedRoleMenuRow>('sys_role_menu.json')

const menuById = new Map(menus.map((menu) => [menu.id, menu]))
const roleById = new Map(roles.map((role) => [role.id, role]))

const roleMenuIdsByRoleName = (roleName: string): Set<string> => {
  const roleIds = new Set(
    roles.filter((role) => role.role_name === roleName).map((role) => role.id),
  )
  return new Set(roleMenus.filter((row) => roleIds.has(row.role_id)).map((row) => row.menu_id))
}

const grantedPermissionsByRole = (roleName: string): Set<string> =>
  new Set(
    [...roleMenuIdsByRoleName(roleName)]
      .map((menuId) => menuById.get(menuId)?.permission)
      .filter((permission): permission is string => typeof permission === 'string'),
  )

describe('seed 权限对账（BE-03）：contract / controller ↔ sys_menu ↔ sys_role_menu', () => {
  it('基础面有牙：contract / 菜单 / 角色 / 授权都不是空集合', () => {
    expect(CONTRACT_PERMISSIONS.length).toBeGreaterThan(100)
    expect(menus.length).toBeGreaterThan(100)
    expect(roles.length).toBeGreaterThan(0)
    expect(roleMenus.length).toBeGreaterThan(0)
  })

  it('每个 contract 权限点都有 sys_menu 行，或显式登记了豁免', () => {
    const menuPermissions = new Set(
      menus
        .map((menu) => menu.permission)
        .filter((permission): permission is string => typeof permission === 'string'),
    )

    const missing = CONTRACT_PERMISSIONS.filter((permission) => {
      if (menuPermissions.has(permission)) return false
      return !(permission in MENU_ROW_EXEMPTIONS)
    })
    expect(
      missing,
      `以下 contract 权限点没有 sys_menu 行（补 seed 菜单，或在 MENU_ROW_EXEMPTIONS 登记豁免）：\n${missing.join('\n')}`,
    ).toEqual([])

    const incomplete = Object.entries(MENU_ROW_EXEMPTIONS)
      .filter(
        ([, entry]) =>
          entry.owner.trim() === '' ||
          entry.reason.trim() === '' ||
          Number.isNaN(new Date(entry.expiresAt).getTime()) ||
          new Date(entry.expiresAt) < new Date(),
      )
      .map(([permission]) => permission)
    expect(incomplete, '豁免登记缺 owner/reason 或已过期').toEqual([])

    const exempted = Object.keys(MENU_ROW_EXEMPTIONS).filter((permission) =>
      menuPermissions.has(permission),
    )
    expect(exempted, '已在 sys_menu 落行的权限点必须删掉豁免登记（冗余）').toEqual([])
  })

  it('controller 装饰器里可解析的权限点（contract 常量 / 字面量）都有 sys_menu 行', () => {
    const menuPermissions = new Set(
      menus
        .map((menu) => menu.permission)
        .filter((permission): permission is string => typeof permission === 'string'),
    )
    const decorated = controllerPermissions()
    expect(decorated.length, '扫描到的 controller 权限点过少，扫描器退化？').toBeGreaterThan(100)

    const missing = decorated.filter(
      (permission) => !menuPermissions.has(permission) && !(permission in MENU_ROW_EXEMPTIONS),
    )
    expect(
      missing,
      `以下 controller 权限点没有 sys_menu 行（或豁免登记）：\n${missing.join('\n')}`,
    ).toEqual([])
  })

  it('sys_menu.permission ⊆ contract 全集，且权限串 / 菜单名全局唯一', () => {
    const contractSet = new Set(CONTRACT_PERMISSIONS)
    const dead = menus
      .filter(
        (menu) =>
          typeof menu.permission === 'string' &&
          menu.permission !== '' &&
          !contractSet.has(menu.permission),
      )
      .map((menu) => `${menu.permission}（${menu.id}）`)
    expect(dead, 'seed 出现 contract 之外的死权限').toEqual([])

    const permissionDuplicates = menus
      .filter((row) => typeof row.permission === 'string' && row.permission !== '')
      .map((row) => row.permission!)
      .filter((value, index, all) => all.indexOf(value) !== index)
      .sort()
    expect(
      permissionDuplicates,
      '同一权限串只能有一根菜单行（全局唯一索引 uq_menu_permission）',
    ).toEqual([])

    const nameDuplicates = menus
      .filter((row) => typeof row.name === 'string' && row.name !== '')
      .map((row) => row.name!)
      .filter((value, index, all) => all.indexOf(value) !== index)
      .sort()
    expect(nameDuplicates, '同一菜单名只能有一行（全局唯一索引 uq_menu_name）').toEqual([])
  })

  it('每个 sys_menu 权限点都被内置角色授权覆盖，或显式登记为 root-only / visitor-derived', () => {
    const menuPermissions = [
      ...new Set(
        menus
          .map((menu) => menu.permission)
          .filter((permission): permission is string => typeof permission === 'string'),
      ),
    ].sort()

    const grantedByBuiltInRole = new Set(
      Object.values(BUILT_IN_ROLES).flatMap((roleName) =>
        Array.from(grantedPermissionsByRole(roleName)),
      ),
    )
    const rootOnly = new Set(ROOT_ONLY_PERMISSIONS)
    const visitorDerived = new Set(VISITOR_DERIVED_PERMISSIONS)

    const ungoverned = menuPermissions.filter(
      (permission) =>
        !grantedByBuiltInRole.has(permission) &&
        !rootOnly.has(permission) &&
        !visitorDerived.has(permission),
    )
    expect(
      ungoverned,
      `以下 sys_menu 权限点没有被任何内置角色授权，也未登记 root-only / visitor-derived：\n${ungoverned.join('\n')}`,
    ).toEqual([])

    for (const [label, list] of [
      ['ROOT_ONLY_PERMISSIONS', ROOT_ONLY_PERMISSIONS],
      ['VISITOR_DERIVED_PERMISSIONS', VISITOR_DERIVED_PERMISSIONS],
    ] as const) {
      const stale = list.filter((permission) => !menuPermissions.includes(permission))
      expect(stale, `${label} 里登记了不存在的菜单权限`).toEqual([])
    }
  })

  it('引用完整：无重复 id / 无重复授权行 / 无悬空引用 / 角色名全局唯一', () => {
    const menuIds = menus.map((menu) => menu.id)
    expect(new Set(menuIds).size, 'sys_menu.id 重复').toBe(menuIds.length)
    expect(
      menuIds.every((id) => UUID_RE.test(id)),
      'sys_menu.id 必须是 uuid',
    ).toBe(true)

    const roleIds = roles.map((role) => role.id)
    expect(new Set(roleIds).size, 'sys_role.id 重复').toBe(roleIds.length)
    expect(
      roleIds.every((id) => UUID_RE.test(id)),
      'sys_role.id 必须是 uuid',
    ).toBe(true)
    const roleNames = roles.map((role) => role.role_name)
    expect(new Set(roleNames).size, 'sys_role.role_name 重复（uq_role_name）').toBe(
      roleNames.length,
    )

    const builtIn = Object.values(BUILT_IN_ROLES)
    for (const roleName of builtIn) {
      const matches = roles.filter((role) => role.role_name === roleName)
      expect(matches, `内置角色 ${roleName} 必须恰有一行`).toHaveLength(1)
      expect(matches[0]?.status, `内置角色 ${roleName} 必须启用`).toBe(true)
    }

    const seen = new Set<string>()
    const dangling: string[] = []
    const disabledMenuGrants: string[] = []
    for (const row of roleMenus) {
      const key = `${row.role_id}:${row.menu_id}`
      expect(seen.has(key), `sys_role_menu 重复授权行 ${key}`).toBe(false)
      seen.add(key)

      const role = roleById.get(row.role_id)
      const menu = menuById.get(row.menu_id)
      if (role === undefined) dangling.push(`role_id=${row.role_id}`)
      if (menu === undefined) dangling.push(`menu_id=${row.menu_id}`)
      if (role !== undefined && menu !== undefined) {
        if (!menu.status) {
          disabledMenuGrants.push(`${role.role_name} -> ${menu.permission ?? menu.name ?? menu.id}`)
        }
      }
    }
    expect(dangling, 'sys_role_menu 指向不存在的角色 / 菜单').toEqual([])
    expect(disabledMenuGrants, 'sys_role_menu 不应授权停用菜单').toEqual([])
  })

  it('内置角色显式安全属性（is_super / is_read_only / require_mfa / is_protected）', () => {
    const expected: Record<
      string,
      Pick<ISeedRoleRow, 'is_super' | 'is_read_only' | 'require_mfa' | 'is_protected'>
    > = {
      root: { is_super: true, is_read_only: false, require_mfa: true, is_protected: true },
      developer: { is_super: false, is_read_only: false, require_mfa: true, is_protected: true },
      admin: { is_super: false, is_read_only: false, require_mfa: true, is_protected: false },
      visitor: { is_super: false, is_read_only: true, require_mfa: true, is_protected: false },
      'test-home': { is_super: false, is_read_only: false, require_mfa: true, is_protected: false },
      'test-dashboard': {
        is_super: false,
        is_read_only: false,
        require_mfa: true,
        is_protected: false,
      },
      'app-user': { is_super: false, is_read_only: false, require_mfa: false, is_protected: false },
    }

    for (const [roleName, flags] of Object.entries(expected)) {
      const role = roles.find((row) => row.role_name === roleName)
      expect(role, `缺少内置角色 ${roleName}`).toBeDefined()
      expect(role, roleName).toMatchObject(flags)
    }
  })

  it('自助权限：admin / developer 具备 profile / MFA / 本人设备；app-user 具备最小自助 + shared 能力', () => {
    for (const roleName of [BUILT_IN_ROLES.admin, BUILT_IN_ROLES.developer] as const) {
      const granted = grantedPermissionsByRole(roleName)
      const missing = SELF_SERVICE_ADMIN_PERMISSIONS.filter(
        (permission) => !granted.has(permission),
      )
      expect(missing, `${roleName} 缺自助权限`).toEqual([])
    }

    const appUserGrants = roleMenuIdsByRoleName(BUILT_IN_ROLES.appUser)
    // 公共自助注册默认角色：最小自助（默认自助页菜单 + updateProfile）之外，app-user 还默认
    // 持有共享能力（area children/feedback、vendor keys、STS；STS 自动收窄到本人前缀 u/<userId>/）。
    // 新增 app-user 授权必须同步改这里 + shared-capability-contract.drift.spec.ts。
    expect(
      appUserGrants.size,
      'app-user 应拿最小自助集合 + 4 个 shared 权限（共 6 条 junction）',
    ).toBe(6)

    const appUserGrantedMenu = [...appUserGrants].map((menuId) => menuById.get(menuId))
    expect(
      appUserGrantedMenu.filter((menu) => menu?.type === 'menu').map((menu) => menu?.name),
      'app-user 必须有权进入默认自助页',
    ).toEqual(['AppSelfService'])
    expect(
      appUserGrantedMenu
        .map((menu) => menu?.permission)
        .filter((permission): permission is string => typeof permission === 'string')
        .sort(),
      'app-user 的权限点 = profile 更新 + shared（area children/feedback、vendor keys、STS）',
    ).toEqual(
      [
        SystemPermissions.USER.UPDATE_PROFILE,
        AppPermissions.SHARED.ALI.STS,
        AppPermissions.SHARED.AREA.CHILDREN_LIST,
        AppPermissions.SHARED.AREA.FEEDBACK_LIST,
        AppPermissions.SHARED.VENDOR.KEYS,
      ].sort(),
    )
  })

  it('visitor 显式授权（若有）只能是只读白名单；root 不写 junction（is_super 短路）', () => {
    const visitorGrants = [...grantedPermissionsByRole(BUILT_IN_ROLES.visitor)]
    const writeLike = visitorGrants.filter(
      (permission) => !isWalnutAdminVisitorReadOnlyPermission(permission),
    )
    expect(writeLike, 'visitor 显式授权只能落在只读后缀白名单内').toEqual([])

    expect(
      roleMenuIdsByRoleName(BUILT_IN_ROLES.root).size,
      'root 依赖 is_super 全量权限短路，不应写 sys_role_menu',
    ).toBe(0)
  })
})
