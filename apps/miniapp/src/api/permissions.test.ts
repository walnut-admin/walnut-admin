import type { NavigationMenuNode } from '@/navigation/menu-projection'
import { AuthRoutes } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { APP_PAGE_REGISTRY } from '@/app-page-registry'
import { projectMenu } from '@/navigation/menu-projection'
import {
  createPermissionsApi,
  emptyNavigationPayload,
  MAX_MENU_TREE_DEPTH,
  transformAuthPermissionsPayload,
} from './permissions'

/**
 * `GET /auth/permissions` 的真实响应形状（`AuthCorePermissionsDTO`：额外字段
 * permissionRouteTree / keepAliveNames / affixedTabs / internalIframeList 也会出现在
 * wire 上；meta 是 19 字段全量对象）→ 导航投影输入的安全转换。
 */
const REAL_PERMISSIONS_RESPONSE = {
  permissionMenuTree: [
    {
      id: 'b7bfb213-a2ed-4867-8ad9-b98ec4c91b28',
      type: 'catalog',
      path: 'miniapp',
      name: 'MiniApp',
      component: null,
      title: 'miniapp.menu.root',
      icon: 'ant-design:mobile-outlined',
      realm: 'admin',
      meta: {
        order: 1000,
        ternal: 'none',
        url: null,
        show: true,
        cache: true,
        status: true,
        affix: false,
        permission: null,
        menuActiveName: null,
        menuActiveSameTab: false,
        badge: null,
        activeIcon: null,
        position: false,
        leaveTip: false,
        maskUrl: false,
        hijackRefresh: false,
        watermark: null,
        transition: 'fade',
        cacheKeyStrategy: null,
      },
      children: [
        {
          id: '2db8c7de-2c23-436d-82f5-6b5de5a95d68',
          type: 'menu',
          path: 'miniapp/tab/home',
          name: 'MiniAppHome',
          component: 'miniapp/home',
          title: 'miniapp.tab.home',
          icon: 'home',
          realm: 'admin',
          meta: {
            order: 1,
            show: true,
            cache: true,
            status: true,
            permission: null,
            transition: 'fade',
          },
          children: [],
        },
        {
          id: '337d5f3b-2815-48ef-a505-efd92bef790d',
          type: 'menu',
          path: 'miniapp/tab/components',
          name: 'MiniAppComponents',
          component: 'miniapp/components',
          title: 'miniapp.tab.components',
          icon: 'components',
          realm: 'admin',
          meta: { order: 2, show: true, permission: 'system:components:read' },
          children: [],
        },
        {
          id: '477efab3-46e3-4d5b-abb4-b676984825a9',
          type: 'menu',
          path: 'miniapp/tab/profile',
          name: 'MiniAppProfile',
          component: 'miniapp/profile',
          title: 'miniapp.tab.profile',
          icon: 'profile',
          realm: 'admin',
          meta: { order: 3, show: true },
          children: [],
        },
        {
          id: '53cd5484-c918-4a1b-a66c-0fabf46198af',
          type: 'menu',
          path: 'miniapp/page/about',
          name: 'MiniAppAbout',
          component: 'miniapp/about',
          title: 'sys.menu.about',
          icon: 'info',
          realm: 'admin',
          meta: {
            order: 10,
            show: true,
            permission: {
              permissions: ['system:about:read', 'system:about:list'],
              mode: 'or',
            },
          },
          children: [],
        },
      ],
    },
  ],
  permissionRouteTree: [],
  permissionStrings: [
    'system:components:*',
    'system:locale:list',
    'system:about:list',
    'system:locale:list',
  ],
  keepAliveNames: ['MiniAppHome'],
  indexMenuName: 'MiniAppHome',
  affixedTabs: [],
  internalIframeList: [],
}

describe('transformAuthPermissionsPayload（远端响应安全转换）', () => {
  it('消费真实 AuthCorePermissionsDTO 形状：保留投影字段并去重权限串', () => {
    const payload = transformAuthPermissionsPayload(REAL_PERMISSIONS_RESPONSE)

    expect(payload.indexMenuName).toBe('MiniAppHome')
    expect(payload.permissionStrings).toEqual([
      'system:components:*',
      'system:locale:list',
      'system:about:list',
    ])
    expect(payload.permissionMenuTree).toHaveLength(1)
    const catalog = payload.permissionMenuTree[0]
    expect(catalog?.name).toBe('MiniApp')
    expect(catalog?.meta?.order).toBe(1000)
    expect(catalog?.meta?.show).toBe(true)
    expect(catalog?.children?.map((child) => child.component)).toEqual([
      'miniapp/home',
      'miniapp/components',
      'miniapp/profile',
      'miniapp/about',
    ])
    const about = catalog?.children?.[3]
    expect(about?.meta?.permission).toEqual({
      permissions: ['system:about:read', 'system:about:list'],
      mode: 'or',
    })
  })

  it('真实响应可直接投影：通配 tab 可见、OR 权限入口可见', () => {
    const payload = transformAuthPermissionsPayload(REAL_PERMISSIONS_RESPONSE)
    const projection = projectMenu({
      menuTree: payload.permissionMenuTree,
      permissionStrings: payload.permissionStrings,
      indexMenuName: payload.indexMenuName,
      registry: APP_PAGE_REGISTRY,
    })

    expect(projection.tabs.every((tab) => tab.visible)).toBe(true)
    expect(projection.entries.map((entry) => entry.pageKey)).toEqual(['miniapp/about'])
    expect(projection.indexRoute).toBe('pages/home/index')
    expect(projection.blockedPageKeys).toEqual([])
  })

  it('权限串为空数组 ⇒ 带权限的 tab / 入口被隐藏并记录 blockedPageKeys', () => {
    const payload = transformAuthPermissionsPayload({
      ...REAL_PERMISSIONS_RESPONSE,
      permissionStrings: [],
    })
    const projection = projectMenu({
      menuTree: payload.permissionMenuTree,
      permissionStrings: payload.permissionStrings,
      registry: APP_PAGE_REGISTRY,
    })

    expect(projection.tabs.find((tab) => tab.pageKey === 'miniapp/components')?.visible).toBe(false)
    expect(projection.entries).toEqual([])
    expect(projection.blockedPageKeys).toEqual(['miniapp/about'])
  })

  it('畸形顶层 / 缺字段 / 非数组一律回落空载荷，不抛异常', () => {
    expect(transformAuthPermissionsPayload(null)).toEqual(emptyNavigationPayload())
    expect(transformAuthPermissionsPayload([])).toEqual(emptyNavigationPayload())
    expect(transformAuthPermissionsPayload('oops')).toEqual(emptyNavigationPayload())
    expect(transformAuthPermissionsPayload({ permissionMenuTree: 'bad' })).toEqual({
      permissionMenuTree: [],
      permissionStrings: null,
      indexMenuName: null,
    })
    expect(
      transformAuthPermissionsPayload({ permissionStrings: ['ok', 1, '', null, 'ok'] })
        .permissionStrings,
    ).toEqual(['ok'])
  })

  it('节点 / meta 字段按类型收敛：坏值置 null、坏权限需求 fail-closed、非对象节点丢弃', () => {
    const payload = transformAuthPermissionsPayload({
      permissionMenuTree: [
        null,
        'not-node',
        {
          type: 'menu',
          component: 'miniapp/about',
          meta: {
            order: Number.NaN,
            show: 'yes',
            permission: 123,
            badge: 5,
            watermark: { text: 'x', nested: { drop: true } },
          },
          children: [{ type: 'menu', component: 'miniapp/about', meta: { show: false } }, 42],
        },
      ],
      permissionStrings: ['system:about:read'],
    })

    const [node] = payload.permissionMenuTree
    expect(payload.permissionMenuTree).toHaveLength(1)
    expect(node?.type).toBe('menu')
    expect(node?.meta?.order).toBeNull()
    expect(node?.meta?.show).toBeNull()
    expect(node?.meta?.permission).toBeNull()
    expect(node?.meta?.badge).toBeNull()
    expect(node?.meta?.watermark).toEqual({ text: 'x' })
    expect(node?.children).toHaveLength(1)
    expect(node?.children?.[0]?.meta?.show).toBe(false)
  })

  it('显式权限需求形状：字符串数组保留、非法对象 fail-closed 为空数组', () => {
    const payload = transformAuthPermissionsPayload({
      permissionMenuTree: [
        {
          type: 'menu',
          component: 'miniapp/about',
          meta: { permission: ['a', 1, 'b'] },
        },
        {
          type: 'menu',
          component: 'miniapp/about',
          meta: { permission: { permissions: 'x', mode: 'weird' } },
        },
        {
          type: 'menu',
          component: 'miniapp/about',
          meta: { permission: { permissions: 123 } },
        },
      ],
    })

    expect(payload.permissionMenuTree[0]?.meta?.permission).toEqual(['a', 'b'])
    expect(payload.permissionMenuTree[1]?.meta?.permission).toEqual({
      permissions: 'x',
      mode: 'and',
    })
    expect(payload.permissionMenuTree[2]?.meta?.permission).toEqual({
      permissions: [],
      mode: 'and',
    })
  })

  it('菜单树递归深度封顶，超深子树被截断', () => {
    let node: Record<string, unknown> = {
      type: 'menu',
      component: 'miniapp/about',
      meta: { show: true },
      children: [],
    }
    for (let depth = 0; depth < MAX_MENU_TREE_DEPTH + 5; depth += 1) {
      node = { type: 'catalog', children: [node] }
    }

    const payload = transformAuthPermissionsPayload({ permissionMenuTree: [node] })
    let cursor: NavigationMenuNode | undefined = payload.permissionMenuTree[0]
    let levels = 0
    while (cursor?.children?.length) {
      levels += 1
      cursor = cursor.children[0]
    }

    expect(levels).toBeLessThanOrEqual(MAX_MENU_TREE_DEPTH)
  })
})

describe('createPermissionsApi（真实客户端接缝）', () => {
  it('调用 GET /auth/permissions 并转换响应', async () => {
    const get = vi.fn().mockResolvedValue(REAL_PERMISSIONS_RESPONSE)
    const api = createPermissionsApi({ get })

    const payload = await api.getPermissions()

    expect(get).toHaveBeenCalledWith({ url: AuthRoutes.PERMISSIONS })
    expect(payload.permissionStrings).toEqual([
      'system:components:*',
      'system:locale:list',
      'system:about:list',
    ])
  })

  it('请求错误原样抛给调用方（由导航层统一回落）', async () => {
    const error = new Error('network down')
    const api = createPermissionsApi({ get: vi.fn().mockRejectedValue(error) })

    await expect(api.getPermissions()).rejects.toBe(error)
  })
})
