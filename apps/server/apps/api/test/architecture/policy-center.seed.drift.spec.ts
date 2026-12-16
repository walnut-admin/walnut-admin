import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { SystemPermissions } from '@walnut/contract'
import { describe, expect, it } from 'vitest'

/**
 * Policy Center 权限 seed 判据：
 * - 5 个权限元素挂 System catalog（Admin UI 后续批次再加菜单页，当前只落权限点）；
 * - developer 全授 5 个；admin 只读 + simulate（list/read/simulate）；visitor/root 不授；
 * - 无重复授权行。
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
  SystemPermissions.POLICY_CENTER.LIST,
  SystemPermissions.POLICY_CENTER.READ,
  SystemPermissions.POLICY_CENTER.UPDATE,
  SystemPermissions.POLICY_CENTER.SIMULATE,
  SystemPermissions.POLICY_CENTER.ROLLBACK,
] as const

function readSeed<T>(name: string): T[] {
  return JSON.parse(readFileSync(join(SEED_DIR, name), 'utf8')) as T[]
}

const menus = readSeed<ISeedMenuRow>('sys_menu.json')
const roleMenus = readSeed<ISeedRoleMenuRow>('sys_role_menu.json')
const roles = readSeed<ISeedRoleRow>('sys_role.json')

function roleIdOf(roleName: string): string | undefined {
  return roles.find((item) => item.role_name === roleName)?.id
}

function grantedMenuIds(roleName: string): Set<string> {
  const roleId = roleIdOf(roleName)
  if (roleId === undefined) return new Set()
  return new Set(roleMenus.filter((row) => row.role_id === roleId).map((row) => row.menu_id))
}

describe('policy_center 权限 seed：元素与角色授权', () => {
  const policyMenus = menus.filter(
    (row) => row.permission !== null && POLICY_PERMISSIONS.includes(row.permission as never),
  )

  it('5 个权限点各有一根 element 行，挂在 admin System catalog 下', () => {
    expect(policyMenus.map((row) => row.permission).sort()).toEqual([...POLICY_PERMISSIONS].sort())
    for (const menu of policyMenus) {
      expect(menu.type).toBe('element')
      expect(menu.realm).toBe('admin')
      expect(menu.status).toBe(true)
      expect(menu.path).toBeNull()
      expect(menu.component).toBeNull()
      const parent = menus.find((row) => row.id === menu.pid)
      expect(parent).toMatchObject({ type: 'catalog', name: 'System', realm: 'admin' })
    }
  })

  it('developer 全授；admin 只授 list/read/simulate；visitor/root 不授', () => {
    const byPermission = new Map(policyMenus.map((row) => [row.permission, row.id]))
    const developer = grantedMenuIds('developer')
    for (const permission of POLICY_PERMISSIONS) {
      expect(developer.has(byPermission.get(permission)!), `developer ${permission}`).toBe(true)
    }

    const admin = grantedMenuIds('admin')
    expect(admin.has(byPermission.get(SystemPermissions.POLICY_CENTER.LIST)!)).toBe(true)
    expect(admin.has(byPermission.get(SystemPermissions.POLICY_CENTER.READ)!)).toBe(true)
    expect(admin.has(byPermission.get(SystemPermissions.POLICY_CENTER.SIMULATE)!)).toBe(true)
    expect(admin.has(byPermission.get(SystemPermissions.POLICY_CENTER.UPDATE)!)).toBe(false)
    expect(admin.has(byPermission.get(SystemPermissions.POLICY_CENTER.ROLLBACK)!)).toBe(false)

    const policyMenuIds = new Set(policyMenus.map((row) => row.id))
    for (const roleName of ['visitor', 'root']) {
      const roleId = roleIdOf(roleName)
      const grants = roleMenus.filter((row) => row.role_id === roleId)
      expect(
        grants.some((row) => policyMenuIds.has(row.menu_id)),
        roleName,
      ).toBe(false)
    }
  })

  it('无重复授权行', () => {
    const keys = roleMenus.map((row) => `${row.role_id}:${row.menu_id}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
})
