import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { AppPermissions, isWalnutAdminVisitorReadOnlyPermission } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { scanAuthorizationMatrix } from '../api/auth/authorization-matrix.scan'
import { scanAuthMetadataHandlers } from './auth-metadata.scan'

/**
 * shared 控制器 realm / clientType 契约（Round6 task-41）。用户裁决：共享能力（阿里 STS、
 * 行政区划、vendor keys）是跨端公用模块，不按端复制 controller；realm 是账号域不是端。
 * 架构断言：shared/keys 不得改回 admin-only 或挂历史 clientType 白名单，改动直接红。
 * 行为层（40122 / 40105 / 40012）见 auth-policy / RBAC / API 用例。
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

describe('shared 控制器：同一 controller 跨 realm 复用，不按端复制', () => {
  it('shared 端点全部声明 [admin, app]，且不挂 clientType 白名单', () => {
    for (const { handler } of SHARED_HANDLERS) {
      const scanned = handlerByKey.get(handler)

      expect(scanned, `${handler} 未进入准入元数据扫描`).toBeDefined()
      expect(scanned, `${handler} 应同时服务 admin / app 账号域`).toMatchObject({
        isPublic: false,
        authenticatedOnly: false,
        realms: ['admin', 'app'],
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

describe('/auth/keys：跨 realm + 独立权限点 + 默认拒绝（不再是 root/developer 角色门）', () => {
  it('getSecretKeys 声明 admin/app 两域 + app:shared:vendor:keys；无角色门、无 clientType 白名单', () => {
    expect(handlerByKey.get('AuthController.getSecretKeys')).toMatchObject({
      isPublic: false,
      authenticatedOnly: false,
      realms: ['admin', 'app'],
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

describe('shared / vendor-keys 权限种子：app-user 默认授予（Round17），其他 app 角色仍默认拒绝', () => {
  const seedDir = join(process.cwd(), 'db/seed')
  const menus = JSON.parse(readFileSync(join(seedDir, 'sys_menu.json'), 'utf8')) as Array<{
    id: string
    pid: string | null
    realm: string
    type: string
    status: boolean
    is_show: boolean
    permission: string | null
  }>
  const roles = JSON.parse(readFileSync(join(seedDir, 'sys_role.json'), 'utf8')) as Array<{
    id: string
    role_name: string
    realm: string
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

  it('app realm 存在同权限的不可见 element 菜单（显式可授予路径），父节点也在 app realm', () => {
    const appMenuIds = new Set(menus.filter((menu) => menu.realm === 'app').map((menu) => menu.id))

    for (const permission of sharedPermissions) {
      const rows = menus.filter((menu) => menu.realm === 'app' && menu.permission === permission)
      expect(rows, `app realm 应有且仅有一根 ${permission} 菜单`).toHaveLength(1)
      expect(rows[0]).toMatchObject({ type: 'element', status: true, is_show: false })
      const parentId = rows[0]?.pid
      expect(parentId, `${permission} 的父菜单必须在 app realm`).not.toBeNull()
      expect(appMenuIds.has(parentId ?? '')).toBe(true)
    }
  })

  it('app-user 默认拿到 4 个 shared 权限；其余 app 角色仍然零默认授权（默认拒绝）', () => {
    const appRoleIds = new Set(roles.filter((role) => role.realm === 'app').map((role) => role.id))
    const appSharedMenuIds = new Set(
      menus
        .filter(
          (menu) =>
            menu.realm === 'app' &&
            menu.permission !== null &&
            sharedPermissions.includes(menu.permission),
        )
        .map((menu) => menu.id),
    )
    const appGrants = roleMenus.filter(
      (row) => appRoleIds.has(row.role_id) && appSharedMenuIds.has(row.menu_id),
    )
    const appUser = roles.find((role) => role.realm === 'app' && role.role_name === 'app-user')
    expect(appUser, 'sys_role.json 缺少 app realm 的 app-user 角色').toBeDefined()

    const grantedMenuIds = new Set(
      appGrants.filter((row) => row.role_id === appUser!.id).map((row) => row.menu_id),
    )
    expect(grantedMenuIds.size, 'app-user 应默认持有全部 4 个 shared 权限点').toBe(4)
    expect(
      [...grantedMenuIds]
        .map((menuId) => menus.find((menu) => menu.id === menuId)?.permission)
        .sort(),
      'app-user 的 shared 授权应精确覆盖 area children/feedback + vendor keys + STS',
    ).toEqual([...sharedPermissions].sort())

    // app-user 是唯一默认持有 shared 权限的 app 角色；新建 / 其他 app 角色仍从零开始（40105）。
    // 注意：STS 对 app realm 会自动收窄到 u/<userId>/（见 ali.policy.ts / ali.service.ts），
    // 并不是把 bucket 级凭证直接交给应用端。
    const otherAppRoleGrants = appGrants.filter((row) => row.role_id !== appUser!.id)
    expect(
      otherAppRoleGrants,
      'app-user 以外的 app 角色不应默认持有 shared 权限；授予必须显式配置',
    ).toEqual([])
  })

  it('app-user 的 4 个授权菜单都在 app realm，且不含跨 realm 的 admin 菜单', () => {
    const appUser = roles.find((role) => role.realm === 'app' && role.role_name === 'app-user')!
    const appUserMenuIds = new Set(
      roleMenus.filter((row) => row.role_id === appUser.id).map((row) => row.menu_id),
    )
    const sharedMenuIds = new Set(
      menus
        .filter(
          (menu) =>
            menu.realm === 'app' &&
            menu.permission !== null &&
            sharedPermissions.includes(menu.permission),
        )
        .map((menu) => menu.id),
    )

    for (const menuId of sharedMenuIds) {
      expect(appUserMenuIds.has(menuId), `app-user 缺少 shared 授权 ${menuId}`).toBe(true)
    }
    expect(
      menus.filter((menu) => sharedMenuIds.has(menu.id)).every((menu) => menu.realm === 'app'),
    ).toBe(true)
  })

  it('admin realm：developer 持有 vendor-keys 权限（现有 developer 访问保持）；admin 角色不持有（仍拒绝）', () => {
    const menu = menus.find(
      (item) => item.realm === 'admin' && item.permission === AppPermissions.SHARED.VENDOR.KEYS,
    )
    const developer = roles.find((role) => role.realm === 'admin' && role.role_name === 'developer')
    const admin = roles.find((role) => role.realm === 'admin' && role.role_name === 'admin')

    expect(menu, 'admin realm 缺少 vendor-keys 菜单行').toBeDefined()
    expect(menu).toMatchObject({ type: 'element', status: true, is_show: true })
    expect(developer).toBeDefined()
    expect(admin).toBeDefined()

    const hasGrant = (roleId: string) =>
      roleMenus.some((row) => row.role_id === roleId && row.menu_id === menu!.id)
    expect(hasGrant(developer!.id), 'developer 应保留 /auth/keys 访问').toBe(true)
    expect(hasGrant(admin!.id), 'admin 角色（非 root/developer）不应被授予 vendor keys').toBe(false)
  })
})
