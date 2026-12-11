import type { AppTechCachePermissionsService } from '@walnut-server/cache'
import type { SysRoleSharedService } from '../../../role/shared/role.shared.service'
import type { SysMenuRepositoryService } from '../../repo/menu.repo.service'
import { WalnutAdminConstAppPermissionType } from '@walnut-server/const/app/permission'
import { Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'

import { SysMenuSharedService } from '../menu.shared.service'

// P1-8 配套单测：sys_menu 空表边界（修复前两处 `[0].children` 解引用 → TypeError → 50000）。
// 用最小 stub 构造服务，覆盖两条组装出口：
// - getCorePermissions(ALL)：permissionMenuTree[0] 为 undefined 时 indexMenuName 回 ''；
// - getMenuTreeAndTreeWithoutTypeElement：fullTree[0] 为 undefined 时 fullTree 回 []。

function createService(options?: { rootMenus?: unknown[]; menus?: unknown[] }) {
  const menuRepo = {
    findAllMenus: async () => [],
    findAllRootMenus: async () => options?.rootMenus ?? [],
    // P1-1：权限计算按 realm 过滤（默认 user.realm = admin）
    findAllMenusByRealm: async () => [],
    findAllRootMenusByRealm: async () => options?.rootMenus ?? [],
  } as unknown as SysMenuRepositoryService

  const roleShared = {
    getCoreMenus: async () => ({ menus: options?.menus ?? [], roleNames: ['user'] }),
  } as unknown as SysRoleSharedService

  const cachePermissions = {} as unknown as AppTechCachePermissionsService

  return new SysMenuSharedService(menuRepo, roleShared, cachePermissions)
}

const user = {
  userId: '00000000-0000-4000-8000-000000000000',
  userName: 'p1-8-empty-menu',
  roleIds: [],
  roleNames: ['user'],
  currentRole: '00000000-0000-4000-8000-000000000001',
  roleMode: 'switchable',
  currentRoleName: 'user',
  mfaSetup: true,
  mfaVerified: true,
} as unknown as IWalnutAdminAccessTokenPayload

describe('menu shared service：空菜单表受控空形态（P1-8）', () => {
  it('getCorePermissions(ALL)：空表 → 全量空树/空串，indexMenuName 回空串（不抛 TypeError）', async () => {
    const service = createService()

    const res = await service.getCorePermissions(user, WalnutAdminConstAppPermissionType.ALL)

    expect(res.permissionStrings).toEqual([])
    expect(res.permissionMenuTree).toEqual([])
    expect(res.permissionRouteTree).toEqual([])
    expect(res.keepAliveNames).toEqual([])
    expect(res.affixedTabs).toEqual([])
    expect(res.indexMenuName).toBe('')
    expect(res.internalIframeList).toEqual([])
  })

  it('getMenuTreeAndTreeWithoutTypeElement：空表 → fullTree 回 []（不抛 TypeError）', async () => {
    const service = createService()

    const res = await service.getMenuTreeAndTreeWithoutTypeElement()

    expect(res.fullTree).toEqual([])
    expect(res.treeWithoutTypeElement).toEqual([])
    expect(res.menuActiveNamesOptions).toEqual([])
  })
})

/**
 * visitor 产品语义（2026-12-11）：所有可见页面 + 只读权限。
 *
 * 页面可见性：整域 `status=true && show=true` 菜单（visitor 不靠 role_menu）；
 * 权限串：业务角色权限（可写）+ visitor 只读后缀（从可见菜单派生）+ ALI STS。
 * AUTHZ-06 不回退：visitor 全菜单 ≠ 全权限串（写权限只能来自其他角色）。
 */
function createPermissionService(options: {
  roleNames: string[]
  roleMenus?: Array<{ realm: string; permission?: string; meta?: { permission?: string } }>
}) {
  const rootMenu = {
    id: 'all-1',
    pid: null,
    type: 'element',
    realm: 'admin',
    status: true,
    show: true,
    permission: 'system:user:create',
  }
  const visibleMenus = [
    {
      id: 'v-list',
      pid: null,
      type: 'element',
      realm: 'admin',
      status: true,
      show: true,
      permission: 'system:user:list',
    },
    {
      id: 'v-read',
      pid: null,
      type: 'element',
      realm: 'admin',
      status: true,
      show: true,
      permission: 'system:user:read',
    },
    rootMenu,
    {
      id: 'v-delete',
      pid: null,
      type: 'element',
      realm: 'admin',
      status: true,
      show: true,
      permission: 'system:user:delete',
    },
  ]
  const findAllMenus = vi.fn(async () => visibleMenus)
  const findAllRootMenus = vi.fn(async () => [])
  const findAllMenusByRealm = vi.fn(async () => visibleMenus)
  const findAllRootMenusByRealm = vi.fn(async () => [])
  const findVisibleMenusByRealm = vi.fn(async () => visibleMenus)
  const getCoreMenus = vi.fn(async () => ({
    roleNames: options.roleNames,
    menus: options.roleMenus ?? [],
  }))

  const service = new SysMenuSharedService(
    {
      findAllMenus,
      findAllRootMenus,
      findAllMenusByRealm,
      findAllRootMenusByRealm,
      findVisibleMenusByRealm,
    } as never,
    { getCoreMenus } as never,
    {} as never,
  )

  return {
    service,
    findAllMenus,
    findAllRootMenus,
    findAllMenusByRealm,
    findAllRootMenusByRealm,
    findVisibleMenusByRealm,
  }
}

describe('menu shared service：visitor 可见性 + 只读派生（AUTHZ-06 不回归）', () => {
  it('visitor + admin COMBINE ⇒ 全可见菜单 + 业务角色写权限保留 + visitor 只读，不并入可见菜单里的写权限', async () => {
    const mocks = createPermissionService({
      roleNames: [Role.VISITOR, Role.ADMIN],
      roleMenus: [
        {
          realm: 'admin',
          permission: 'system:user:create',
          meta: { permission: 'system:user:create' },
        },
      ],
    })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual(
      expect.arrayContaining(['system:user:create', 'system:user:list', 'app:shared:ali:sts']),
    )
    expect(res.permissionStrings).not.toContain('system:user:delete')
    expect(mocks.findVisibleMenusByRealm).toHaveBeenCalledWith('admin')
    expect(mocks.findAllMenusByRealm).not.toHaveBeenCalled()
  })

  it('visitor-only ⇒ 页面全可见（读可见菜单）+ 只读串 + ALI STS，写权限不出现', async () => {
    const mocks = createPermissionService({ roleNames: [Role.VISITOR] })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual(
      expect.arrayContaining(['system:user:list', 'system:user:read', 'app:shared:ali:sts']),
    )
    expect(res.permissionStrings).not.toContain('system:user:create')
    expect(res.permissionStrings).not.toContain('system:user:delete')
    expect(mocks.findVisibleMenusByRealm).toHaveBeenCalledWith('admin')
  })

  it('switch current=业务角色（roleNames 不含 visitor）⇒ 不派生可见菜单/只读', async () => {
    const mocks = createPermissionService({
      roleNames: [Role.ADMIN],
      roleMenus: [
        {
          realm: 'admin',
          permission: 'system:user:create',
          meta: { permission: 'system:user:create' },
        },
      ],
    })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual(['system:user:create'])
    expect(mocks.findVisibleMenusByRealm).not.toHaveBeenCalled()
  })

  it('root 为首角色 → 仍读全量菜单（root 短路语义不变）', async () => {
    const mocks = createPermissionService({ roleNames: [Role.ROOT] })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toContain('system:user:create')
    expect(mocks.findAllMenusByRealm).toHaveBeenCalledOnce()
    expect(mocks.findVisibleMenusByRealm).not.toHaveBeenCalled()
  })

  it('root 不在首位（P2：includes 判据）→ 仍读全量菜单', async () => {
    const mocks = createPermissionService({ roleNames: [Role.ADMIN, Role.ROOT] })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toContain('system:user:create')
    expect(mocks.findAllMenusByRealm).toHaveBeenCalledOnce()
  })
})
