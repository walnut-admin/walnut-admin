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
 * AUTHZ-06（2026-12-10）：visitor 不再被特殊化为「全菜单」。
 *
 * 旧实现 `primaryRole === VISITOR → findAllMenus()` 会让 visitor + 业务角色的 COMBINE
 * 账号拿到全站权限串；新判据只有 root 读全量菜单。
 */
function createPermissionService(roleNames: string[]) {
  const allMenu = {
    id: 'all-1',
    pid: null,
    type: 'element',
    permission: 'system:user:create',
  }
  const findAllMenus = vi.fn(async () => [allMenu])
  const findAllRootMenus = vi.fn(async () => [])
  const findAllMenusByRealm = vi.fn(async () => [allMenu])
  const findAllRootMenusByRealm = vi.fn(async () => [])
  const getCoreMenus = vi.fn(async () => ({ roleNames, menus: [] }))

  const service = new SysMenuSharedService(
    {
      findAllMenus,
      findAllRootMenus,
      findAllMenusByRealm,
      findAllRootMenusByRealm,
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
  }
}

describe('menu shared service：AUTHZ-06 visitor 不再全菜单', () => {
  it('visitor 为首角色（COMBINE 多角色）→ 不读全量菜单，权限串为空', async () => {
    const mocks = createPermissionService([Role.VISITOR, Role.ADMIN])

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual([])
    expect(mocks.findAllMenus).not.toHaveBeenCalled()
    expect(mocks.findAllMenusByRealm).not.toHaveBeenCalled()
    expect(mocks.findAllRootMenusByRealm).toHaveBeenCalledOnce()
  })

  it('root 为首角色 → 仍读全量菜单（root 短路语义不变）', async () => {
    const mocks = createPermissionService([Role.ROOT])

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toContain('system:user:create')
    expect(mocks.findAllMenusByRealm).toHaveBeenCalledOnce()
  })

  it('root 不在首位（P2：includes 判据）→ 仍读全量菜单', async () => {
    const mocks = createPermissionService([Role.ADMIN, Role.ROOT])

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toContain('system:user:create')
    expect(mocks.findAllMenusByRealm).toHaveBeenCalledOnce()
  })
})
