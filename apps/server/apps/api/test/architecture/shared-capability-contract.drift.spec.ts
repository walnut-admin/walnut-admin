import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { AppPermissions, isWalnutAdminVisitorReadOnlyPermission } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { scanAuthorizationMatrix } from '../api/auth/authorization-matrix.scan'
import { scanAuthMetadataHandlers } from './auth-metadata.scan'

/**
 * shared 控制器契约（Round6 task-41）：共享能力（阿里 STS、行政区划、vendor keys）是
 * 四端公用模块，不按端复制 controller、不按账号类别分叉。架构断言：shared / keys 不得
 * 改回 admin-only 或挂历史 clientType 白名单，改动直接红。
 * 行为层（40105 / 40012）见 auth-policy / RBAC / API 用例。
 */

const handlers = scanAuthMetadataHandlers()
const matrix = scanAuthorizationMatrix()
const handlerByKey = new Map(handlers.map((handler) => [handler.handler, handler]))
const matrixByKey = new Map(matrix.map((item) => [item.handler, item]))

/** shared 目录（libs/app-domain/src/shared）下应存在的唯一一组 controller handler */
const SHARED_HANDLERS = [
  {
    handler: 'SharedAliController.getSTSToken',
    path: '/shared/ali/sts',
    permission: 'AppPermissions.SHARED.ALI.STS',
  },
  {
    handler: 'SharedAreaController.getChildren',
    path: '/shared/area/children',
    permission: 'AppPermissions.SHARED.AREA.CHILDREN_LIST',
  },
  {
    handler: 'SharedAreaController.feedback',
    path: '/shared/area/feedback',
    permission: 'AppPermissions.SHARED.AREA.FEEDBACK_LIST',
  },
] as const

describe('shared 控制器：同一 controller 四端复用，不按端复制', () => {
  it('shared 端点声明 RequireAccess，且不挂 clientType 白名单', () => {
    for (const { handler } of SHARED_HANDLERS) {
      const scanned = handlerByKey.get(handler)

      expect(scanned, `${handler} 未进入准入元数据扫描`).toBeDefined()
      expect(scanned, `${handler} 应四端可用`).toMatchObject({
        isPublic: false,
        authenticatedOnly: false,
        access: true,
        clientTypes: [],
      })
    }
  })

  it('shared 端点以权限点默认拒绝，且没有按端复制 controller', () => {
    for (const { handler, path, permission } of SHARED_HANDLERS) {
      expect(matrixByKey.get(handler), `${handler} 未进入授权矩阵`).toMatchObject({
        path,
        permission: [permission],
        hasRole: false,
        isPublic: false,
      })
    }

    const sharedHandlers = handlers.filter((handler) =>
      handler.file.includes('libs/app-domain/src/shared/'),
    )

    expect(
      sharedHandlers.map((handler) => handler.handler).sort(),
      'shared 目录下只应有这一组 controller handler；新增能力请在同一 controller 上加端点，不要按端复制',
    ).toEqual(SHARED_HANDLERS.map((item) => item.handler).sort())
    expect([...new Set(sharedHandlers.map((handler) => handler.controller))].sort()).toEqual([
      'SharedAliController',
      'SharedAreaController',
    ])
  })
})

describe('/auth/keys：独立权限点 + 默认拒绝（不再是 root/developer 角色门）', () => {
  it('getSecretKeys 声明 RequireAccess + app:shared:vendor:keys；无角色门、无 clientType 白名单', () => {
    expect(handlerByKey.get('AuthController.getSecretKeys')).toMatchObject({
      isPublic: false,
      authenticatedOnly: false,
      access: true,
      clientTypes: [],
    })
    expect(matrixByKey.get('AuthController.getSecretKeys')).toMatchObject({
      path: '/auth/keys',
      permission: ['AppPermissions.SHARED.VENDOR.KEYS'],
      hasRole: false,
      isPublic: false,
    })
  })

  it('vendor keys 权限不在 visitor 只读白名单（不会经可见菜单派生自动授予）', () => {
    expect(isWalnutAdminVisitorReadOnlyPermission(AppPermissions.SHARED.VENDOR.KEYS)).toBe(false)
  })
})

describe('shared / vendor-keys 权限种子：公共注册默认角色 app-user 默认授予，其他角色仍默认拒绝', () => {
  const seedDir = join(process.cwd(), 'db/seed')
  const menus = JSON.parse(readFileSync(join(seedDir, 'sys_menu.json'), 'utf8')) as Array<{
    id: string
    pid: string | null
    type: string
    status: boolean
    is_show: boolean
    permission: string | null
  }>
  const roles = JSON.parse(readFileSync(join(seedDir, 'sys_role.json'), 'utf8')) as Array<{
    id: string
    role_name: string
    is_read_only: boolean
  }>
  const roleMenus = JSON.parse(readFileSync(join(seedDir, 'sys_role_menu.json'), 'utf8')) as Array<{
    role_id: string
    menu_id: string
  }>

  const sharedPermissions: readonly string[] = [
    AppPermissions.SHARED.ALI.STS,
    AppPermissions.SHARED.AREA.CHILDREN_LIST,
    AppPermissions.SHARED.AREA.FEEDBACK_LIST,
    AppPermissions.SHARED.VENDOR.KEYS,
  ]

  it('4 个 shared 权限各有且仅有一根 element 菜单（全局唯一，显式可授予）', () => {
    for (const permission of sharedPermissions) {
      const rows = menus.filter((menu) => menu.permission === permission)
      expect(rows, `应有一根且仅有一根 ${permission} 菜单`).toHaveLength(1)
      expect(rows[0]).toMatchObject({ type: 'element', status: true, is_show: true })
      const parentId = rows[0]?.pid
      expect(parentId, `${permission} 的父菜单必须存在`).not.toBeNull()
      expect(menus.some((menu) => menu.id === parentId)).toBe(true)
    }
  })

  it('app-user（公共注册默认角色）默认拿到 4 个 shared 权限；普通非只读角色默认零授权', () => {
    const sharedMenuIds = new Set(
      menus
        .filter((menu) => menu.permission !== null && sharedPermissions.includes(menu.permission))
        .map((menu) => menu.id),
    )
    const appUser = roles.find((role) => role.role_name === 'app-user')
    expect(appUser, 'sys_role.json 缺少 app-user 角色').toBeDefined()

    const grantedMenuIds = new Set(
      roleMenus
        .filter((row) => row.role_id === appUser!.id && sharedMenuIds.has(row.menu_id))
        .map((row) => row.menu_id),
    )
    expect(grantedMenuIds.size, 'app-user 应默认持有全部 4 个 shared 权限点').toBe(4)
    expect(
      [...grantedMenuIds]
        .map((menuId) => menus.find((menu) => menu.id === menuId)?.permission)
        .sort(),
      'app-user 的 shared 授权应精确覆盖 area children/feedback + vendor keys + STS',
    ).toEqual([...sharedPermissions].sort())

    // 新角色默认从零开始（默认拒绝）：visitor / test-* 角色不持有 shared 权限；
    // admin / developer 的例外授权来自既有 seed（显式配置），不得扩散到其它角色。
    const privileged = new Set(['app-user', 'developer', 'admin'])
    const otherRoleGrants = roleMenus.filter((row) => {
      const role = roles.find((item) => item.id === row.role_id)
      return role !== undefined && !privileged.has(role.role_name) && sharedMenuIds.has(row.menu_id)
    })
    expect(
      otherRoleGrants,
      '非 app-user / developer / admin 角色不应默认持有 shared 权限；授予必须显式配置',
    ).toEqual([])
  })

  it('visitor 是只读角色且不持有 shared 权限；root 不写 junction（is_super 短路）', () => {
    const visitor = roles.find((role) => role.role_name === 'visitor')
    expect(visitor?.is_read_only).toBe(true)
    const sharedMenuIds = new Set(
      menus
        .filter((menu) => menu.permission !== null && sharedPermissions.includes(menu.permission))
        .map((menu) => menu.id),
    )
    for (const roleName of ['visitor', 'root'] as const) {
      const role = roles.find((item) => item.role_name === roleName)
      const grants = roleMenus.filter(
        (row) => row.role_id === role?.id && sharedMenuIds.has(row.menu_id),
      )
      expect(grants, `${roleName} 不应持有 shared 权限`).toEqual([])
    }
  })

  it('developer 持有全部 4 个 shared 权限；admin 持有 area + STS 但不持有 vendor keys', () => {
    const byPermission = new Map(
      menus
        .filter((item) => item.permission !== null && sharedPermissions.includes(item.permission))
        .map((item) => [item.permission, item.id]),
    )
    const hasGrant = (roleName: string, permission: string): boolean => {
      const role = roles.find((item) => item.role_name === roleName)
      return roleMenus.some(
        (row) => row.role_id === role?.id && row.menu_id === byPermission.get(permission),
      )
    }

    for (const permission of sharedPermissions) {
      expect(hasGrant('developer', permission), `developer ${permission}`).toBe(true)
    }
    for (const permission of [
      AppPermissions.SHARED.ALI.STS,
      AppPermissions.SHARED.AREA.CHILDREN_LIST,
      AppPermissions.SHARED.AREA.FEEDBACK_LIST,
    ]) {
      expect(hasGrant('admin', permission), `admin ${permission}`).toBe(true)
    }
    expect(
      hasGrant('admin', AppPermissions.SHARED.VENDOR.KEYS),
      'admin 角色（非 root/developer）不应被授予 vendor keys',
    ).toBe(false)
  })
})
