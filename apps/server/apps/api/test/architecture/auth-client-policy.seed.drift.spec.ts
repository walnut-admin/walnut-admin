import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { SystemPermissions } from '@walnut/contract'
import { describe, expect, it } from 'vitest'

/**
 * `system:auth:policy:*` 的 seed 侧判据（R2 批次 A）。
 *
 * 权限码唯一真源仍是 `sys_menu.permission`；钉住菜单登记 + 角色授权：
 * - 三个元素挂在 System 下的可见 AuthPolicy 菜单下（CL-01 后 UI 需从菜单树可达）；
 * - developer 全授；admin 只读（list/read）；visitor 不授；root 不写 junction（短路）。
 */

interface ISeedMenuRow {
  id: string
  pid: string | null
  type: string
  name: string | null
  path: string | null
  component: string | null
  title: string | null
  is_show: boolean
  realm: string
  status: boolean
  permission: string | null
}

interface ISeedRoleMenuRow {
  role_id: string
  menu_id: string
}

interface ISeedRoleRow {
  id: string
  role_name: string
}

const SEED_DIR = join(process.cwd(), 'db/seed')
const POLICY_PERMISSIONS = [
  SystemPermissions.AUTH.POLICY.LIST,
  SystemPermissions.AUTH.POLICY.READ,
  SystemPermissions.AUTH.POLICY.UPDATE,
] as const

function readSeed<T>(name: string): T[] {
  return JSON.parse(readFileSync(join(SEED_DIR, name), 'utf8')) as T[]
}

const menus = readSeed<ISeedMenuRow>('sys_menu.json')
const roleMenus = readSeed<ISeedRoleMenuRow>('sys_role_menu.json')
const roles = readSeed<ISeedRoleRow>('sys_role.json')

function roleIdOf(name: string): string {
  const role = roles.find((item) => item.role_name === name)
  if (role === undefined) throw new Error(`sys_role.json 缺少角色 ${name}`)
  return role.id
}

function grantedMenuIds(roleName: string): Set<string> {
  const roleId = roleIdOf(roleName)
  return new Set(roleMenus.filter((row) => row.role_id === roleId).map((row) => row.menu_id))
}

describe('auth_client_policy 权限 seed：菜单与角色授权', () => {
  it('三个权限点各有一根 element 行，挂在 System 下可见的 AuthPolicy 菜单下', () => {
    const policyMenus = menus.filter(
      (row) => row.permission !== null && POLICY_PERMISSIONS.includes(row.permission as never),
    )

    expect(policyMenus.map((row) => row.permission).sort()).toEqual([...POLICY_PERMISSIONS].sort())

    for (const menu of policyMenus) {
      expect(menu.type).toBe('element')
      expect(menu.realm).toBe('admin')
      expect(menu.status).toBe(true)
      expect(menu.title).toBeNull()
      expect(menu.path).toBeNull()

      const parent = menus.find((row) => row.id === menu.pid)
      expect(parent, `${menu.permission} 的 pid 必须指向 AuthPolicy 菜单`).toMatchObject({
        type: 'menu',
        name: 'AuthPolicy',
        path: 'auth-policy',
        component: 'system/auth-policy/index',
        is_show: true,
        permission: null,
        realm: 'admin',
        status: true,
      })
      const systemCatalog = menus.find((row) => row.id === parent?.pid)
      expect(systemCatalog, 'AuthPolicy 菜单必须挂在 System catalog 下').toMatchObject({
        type: 'catalog',
        name: 'System',
        realm: 'admin',
        status: true,
      })
    }
  })

  it('developer 全授三个权限点', () => {
    const granted = grantedMenuIds('developer')
    const policyMenuIds = menus
      .filter(
        (row) => row.permission !== null && POLICY_PERMISSIONS.includes(row.permission as never),
      )
      .map((row) => row.id)

    for (const menuId of policyMenuIds) {
      expect(granted.has(menuId)).toBe(true)
    }
  })

  it('admin 只读：只授 list / read；不授 update', () => {
    const granted = grantedMenuIds('admin')
    const byPermission = new Map(
      menus
        .filter(
          (row) => row.permission !== null && POLICY_PERMISSIONS.includes(row.permission as never),
        )
        .map((row) => [row.permission, row.id]),
    )

    expect(granted.has(byPermission.get(SystemPermissions.AUTH.POLICY.LIST)!)).toBe(true)
    expect(granted.has(byPermission.get(SystemPermissions.AUTH.POLICY.READ)!)).toBe(true)
    expect(granted.has(byPermission.get(SystemPermissions.AUTH.POLICY.UPDATE)!)).toBe(false)
  })

  it('visitor 不授策略权限；root 不写 junction（permission guard 短路）', () => {
    const policyMenuIds = new Set(
      menus
        .filter(
          (row) => row.permission !== null && POLICY_PERMISSIONS.includes(row.permission as never),
        )
        .map((row) => row.id),
    )

    for (const roleName of ['visitor', 'root'] as const) {
      const roleId = roleIdOf(roleName)
      const grants = roleMenus.filter((row) => row.role_id === roleId)
      expect(
        grants.some((row) => policyMenuIds.has(row.menu_id)),
        roleName,
      ).toBe(false)
    }
  })

  it('没有重复授权行（复合主键语义；重复会让 seed upsert 噪音）', () => {
    const keys = roleMenus.map((row) => `${row.role_id}:${row.menu_id}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
})
