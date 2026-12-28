import type { AppTechCachePermissionsService } from '@walnut-server/cache'
import type { SysRoleSharedService } from '../../../role/shared/role.shared.service'
import type { SysMenuRepositoryService } from '../../repo/menu.repo.service'
import { WalnutAdminConstAppPermissionType } from '@walnut-server/const/app/permission'
import { describe, expect, it, vi } from 'vitest'

import { SysMenuSharedService } from '../menu.shared.service'

// 配套单测：sys_menu 空表边界与全局 RBAC 菜单出口（显式角色属性，不按角色名 / 账号维度短路）。
// getCorePermissions(ALL) 空树时 indexMenuName 回 ''；getMenuTreeAndTreeWithoutTypeElement
// 空表时 fullTree 回 []；super 全量菜单；只读角色 → 可见菜单 + 只读后缀；普通角色 → 自身菜单。

function createService(options?: {
  rootMenus?: unknown[]
  fullMenus?: unknown[]
  visibleMenus?: unknown[]
  roles?: Array<{ isSuper?: boolean; isReadOnly?: boolean; menus?: unknown[] }>
}) {
  const menuRepo = {
    findAllMenus: vi.fn(async () => options?.fullMenus ?? []),
    findAllRootMenus: vi.fn(async () => options?.rootMenus ?? []),
    findVisibleMenus: vi.fn(async () => options?.visibleMenus ?? []),
  } as unknown as SysMenuRepositoryService

  const roleShared = {
    getCoreMenus: vi.fn(async () => ({ roles: options?.roles ?? [] })),
  } as unknown as SysRoleSharedService

  const cachePermissions = {} as unknown as AppTechCachePermissionsService

  return {
    service: new SysMenuSharedService(menuRepo, roleShared, cachePermissions),
    menuRepo: menuRepo as unknown as {
      findAllMenus: ReturnType<typeof vi.fn>
      findAllRootMenus: ReturnType<typeof vi.fn>
      findVisibleMenus: ReturnType<typeof vi.fn>
    },
  }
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

function menuRow(id: string, permission: string) {
  return {
    id,
    pid: null,
    type: 'element',
    status: true,
    show: true,
    permission,
    meta: { permission },
  }
}

function roleMenu(permission: string) {
  return {
    id: `role-menu-${permission}`,
    pid: null,
    type: 'element',
    status: true,
    show: false,
    permission,
    meta: { permission },
  }
}

describe('menu shared service：空菜单表受控空形态（P1-8）', () => {
  it('getCorePermissions(ALL)：空表 → 全量空树/空串，indexMenuName 回空串（不抛 TypeError）', async () => {
    const { service } = createService()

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
    const { service } = createService()

    const res = await service.getMenuTreeAndTreeWithoutTypeElement()

    expect(res.fullTree).toEqual([])
    expect(res.treeWithoutTypeElement).toEqual([])
    expect(res.menuActiveNamesOptions).toEqual([])
  })
})

describe('menu shared service：显式角色属性（super / 只读 / 普通）', () => {
  const visibleMenus = [
    menuRow('v-list', 'system:user:list'),
    menuRow('v-read', 'system:user:read'),
    menuRow('v-create', 'system:user:create'),
    menuRow('v-delete', 'system:user:delete'),
    menuRow('v-sts', 'app:shared:ali:sts'),
  ]

  it('super 角色 → 全量全局菜单（findAllMenus）；不依赖角色名', async () => {
    const mocks = createService({
      roles: [{ isSuper: true, menus: [] }],
      fullMenus: visibleMenus,
    })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual(
      expect.arrayContaining([
        'system:user:list',
        'system:user:read',
        'system:user:create',
        'system:user:delete',
        'app:shared:ali:sts',
      ]),
    )
    expect(mocks.menuRepo.findAllMenus).toHaveBeenCalledOnce()
    expect(mocks.menuRepo.findVisibleMenus).not.toHaveBeenCalled()
  })

  it('普通角色 → 只取自身菜单权限（不读全局可见菜单 / 全量）', async () => {
    const mocks = createService({
      roles: [{ isSuper: false, isReadOnly: false, menus: [roleMenu('system:user:create')] }],
      visibleMenus,
    })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual(['system:user:create'])
    expect(mocks.menuRepo.findVisibleMenus).not.toHaveBeenCalled()
    expect(mocks.menuRepo.findAllMenus).not.toHaveBeenCalled()
  })

  it('只读角色 → 全局可见菜单 + 只读后缀（不含可见菜单里的写权限 / 自定义角色写授权）', async () => {
    const mocks = createService({
      roles: [
        {
          isSuper: false,
          isReadOnly: true,
          menus: [roleMenu('system:user:create'), roleMenu('system:user:list')],
        },
      ],
      visibleMenus,
    })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual(
      expect.arrayContaining(['system:user:list', 'system:user:read', 'app:shared:ali:sts']),
    )
    expect(res.permissionStrings).not.toContain('system:user:create')
    expect(res.permissionStrings).not.toContain('system:user:delete')
    expect(mocks.menuRepo.findVisibleMenus).toHaveBeenCalledOnce()
  })

  it('只读角色不自动获得 ALI STS：未在可见菜单里出现 STS 权限 → 不派发', async () => {
    const mocks = createService({
      roles: [{ isSuper: false, isReadOnly: true, menus: [] }],
      visibleMenus: [menuRow('v-list', 'system:user:list')],
    })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual(['system:user:list'])
    expect(res.permissionStrings).not.toContain('app:shared:ali:sts')
  })

  it('只读 + 可写角色并存：写角色保留自身权限，只读角色只贡献可见菜单只读后缀', async () => {
    const mocks = createService({
      roles: [
        { isSuper: false, isReadOnly: false, menus: [roleMenu('system:user:create')] },
        { isSuper: false, isReadOnly: true, menus: [roleMenu('system:user:delete')] },
      ],
      visibleMenus,
    })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual(
      expect.arrayContaining([
        'system:user:create',
        'system:user:list',
        'system:user:read',
        'app:shared:ali:sts',
      ]),
    )
    expect(res.permissionStrings).not.toContain('system:user:delete')
  })

  it('无角色（默认拒绝）→ 空权限串；不读全局可见 / 全量菜单', async () => {
    const mocks = createService({ roles: [], visibleMenus, fullMenus: visibleMenus })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual([])
    expect(mocks.menuRepo.findVisibleMenus).not.toHaveBeenCalled()
    expect(mocks.menuRepo.findAllMenus).not.toHaveBeenCalled()
  })

  it('角色名 root 但 isSuper=false → 不触发全量菜单（不按名字短路）', async () => {
    const mocks = createService({
      roles: [{ isSuper: false, isReadOnly: false, menus: [roleMenu('system:user:read')] }],
      fullMenus: visibleMenus,
    })

    const res = await mocks.service.getCorePermissions(
      user,
      WalnutAdminConstAppPermissionType.STRINGS,
    )

    expect(res.permissionStrings).toEqual(['system:user:read'])
    expect(mocks.menuRepo.findAllMenus).not.toHaveBeenCalled()
  })
})
