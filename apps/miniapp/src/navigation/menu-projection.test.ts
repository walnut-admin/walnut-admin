import type { NavigationMenuNode } from './menu-projection'
import type { MiniAppPageEntry, MiniAppTabPageEntry } from '@/app-page-registry'
import { describe, expect, it } from 'vitest'
import { APP_PAGE_REGISTRY } from '@/app-page-registry'
import { projectMenu, visibleTabs } from './menu-projection'

/** 测试用 tab 页面（图标路径无关紧要，只验证回落）。 */
function tabEntry(pageKey: string, order: number): MiniAppTabPageEntry {
  const name = pageKey.split('/').at(-1) ?? pageKey
  return {
    pageKey,
    route: `pages/${name}/index`,
    kind: 'tab',
    fallbackTitle: name,
    requiresAuth: true,
    titleKey: `miniapp.tab.${name}`,
    tab: {
      order,
      iconPath: `static/tabbar/${name}.png`,
      selectedIconPath: `static/tabbar/${name}-active.png`,
    },
  }
}

function pageEntry(pageKey: string, name = pageKey.split('/').at(-1) ?? 'page'): MiniAppPageEntry {
  return {
    pageKey,
    route: `pages/${name}/index`,
    kind: 'page',
    fallbackTitle: name,
    requiresAuth: true,
    titleKey: `miniapp.page.${name}`,
  }
}

function menuNode(
  component: string,
  overrides: Omit<NavigationMenuNode, 'type' | 'component'> & { order?: number } = {},
): NavigationMenuNode {
  const { order, meta, ...rest } = overrides
  return {
    type: 'menu',
    component,
    name: component,
    title: `menu.${component}`,
    ...rest,
    meta: { order, show: true, ...(meta ?? {}) },
  }
}

describe('projectMenu（方案 C 纯函数）', () => {
  it('空菜单树：registry 默认 tab 全可见，无入口 / 无告警，默认首页是第一个 tab', () => {
    const result = projectMenu({
      menuTree: [],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })

    expect(result.tabs.map((tab) => tab.pageKey)).toEqual([
      'miniapp/home',
      'miniapp/components',
      'miniapp/profile',
    ])
    expect(result.tabs.every((tab) => tab.visible)).toBe(true)
    expect(visibleTabs(result)).toHaveLength(3)
    expect(result.entries).toEqual([])
    expect(result.warnings).toEqual([])
    expect(result.indexRoute).toBe('pages/home/index')
  })

  it('菜单覆盖顺序 / 文案 / 徽标；未知图标回落 registry 图标并告警', () => {
    const result = projectMenu({
      menuTree: [
        menuNode('miniapp/profile', { order: 0, meta: { badge: '3' } }),
        menuNode('miniapp/components', { order: 2 }),
        menuNode('miniapp/home', { order: 5, title: 'custom.home', icon: 'unknown-icon' }),
      ],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })

    expect(result.tabs.map((tab) => tab.pageKey)).toEqual([
      'miniapp/profile',
      'miniapp/components',
      'miniapp/home',
    ])
    const home = result.tabs.find((tab) => tab.pageKey === 'miniapp/home')
    expect(home?.titleKey).toBe('custom.home')
    expect(home?.icon.normal).toBe('static/tabbar/home.png')
    const profile = result.tabs.find((tab) => tab.pageKey === 'miniapp/profile')
    expect(profile?.badge).toBe('3')
    expect(result.warnings.map((warning) => warning.code)).toContain('UNKNOWN_ICON')
  })

  it('show=false 隐藏单个 tab；可见 tab 仍 ≥2 时不触发 fallback', () => {
    const result = projectMenu({
      menuTree: [menuNode('miniapp/components', { meta: { show: false } })],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })

    expect(result.tabs).toHaveLength(3)
    expect(visibleTabs(result).map((tab) => tab.pageKey)).toEqual([
      'miniapp/home',
      'miniapp/profile',
    ])
    expect(result.warnings).toEqual([])
  })

  it('可见 tab 少于 2 个 ⇒ 整组回落 registry 默认并告警（服务端误配不打空底栏）', () => {
    const result = projectMenu({
      menuTree: [
        menuNode('miniapp/components', { meta: { show: false } }),
        menuNode('miniapp/profile', { meta: { show: false } }),
      ],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })

    expect(visibleTabs(result)).toHaveLength(3)
    expect(result.tabs.every((tab) => tab.visible)).toBe(true)
    expect(result.warnings.map((warning) => warning.code)).toContain('TAB_FALLBACK')
  })

  it('未知 pageKey / 缺 component 丢弃并告警（同 component 去重）；element 不参与导航', () => {
    const result = projectMenu({
      menuTree: [
        { type: 'element', meta: { permission: 'system:locale:list' } },
        menuNode('miniapp/unknown', { name: 'UnknownOne' }),
        menuNode('miniapp/unknown', { name: 'UnknownTwo' }),
        { type: 'menu', name: 'NoComponent', meta: { order: 1, show: true } },
        menuNode('miniapp/about', { order: 10 }),
      ],
      permissionStrings: ['system:locale:list'],
      registry: APP_PAGE_REGISTRY,
    })

    expect(result.entries.map((entry) => entry.pageKey)).toEqual(['miniapp/about'])
    const unknownWarnings = result.warnings.filter((warning) => warning.code === 'UNKNOWN_PAGE')
    expect(unknownWarnings).toHaveLength(1)
    expect(unknownWarnings[0]?.component).toBe('miniapp/unknown')
    expect(result.warnings.map((warning) => warning.code)).toContain('MISSING_COMPONENT')
  })

  it('hidden 页永不渲染入口（即使菜单行存在）', () => {
    const result = projectMenu({
      menuTree: [menuNode('miniapp/login', { order: 1 })],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })

    expect(result.entries).toEqual([])
    expect(result.warnings).toEqual([])
  })

  it('入口权限：null ⇒ 数据未到只做 show；[] ⇒ 有 permission 即隐藏；有串 ⇒ includes', () => {
    const menuTree = [
      menuNode('miniapp/about', { order: 10, meta: { permission: 'system:about:read' } }),
    ]

    expect(
      projectMenu({ menuTree, permissionStrings: null, registry: APP_PAGE_REGISTRY }).entries,
    ).toHaveLength(1)
    expect(
      projectMenu({ menuTree, permissionStrings: [], registry: APP_PAGE_REGISTRY }).entries,
    ).toHaveLength(0)
    expect(
      projectMenu({
        menuTree,
        permissionStrings: ['system:about:read'],
        registry: APP_PAGE_REGISTRY,
      }).entries,
    ).toHaveLength(1)
  })

  it('tab 行的 permission 不满足也会隐藏 tab（可见性由菜单权限叠加）', () => {
    const result = projectMenu({
      menuTree: [
        menuNode('miniapp/components', { meta: { permission: 'system:components:read' } }),
      ],
      permissionStrings: [],
      registry: APP_PAGE_REGISTRY,
    })

    expect(result.tabs.find((tab) => tab.pageKey === 'miniapp/components')?.visible).toBe(false)
    // 只剩 2 个可见，不触发 fallback。
    expect(visibleTabs(result)).toHaveLength(2)
  })

  it('catalog 的 show=false 连子项一起隐藏（与 admin 侧栏子菜单语义一致）', () => {
    const result = projectMenu({
      menuTree: [
        {
          type: 'catalog',
          name: 'HiddenGroup',
          meta: { show: false },
          children: [menuNode('miniapp/about', { order: 1 })],
        },
      ],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })

    expect(result.entries).toEqual([])
    expect(result.warnings).toEqual([])
  })

  it('二级入口按 catalog 分组顺序 / 组内 order 排序；无组入口排最前', () => {
    const registry: MiniAppPageEntry[] = [
      tabEntry('miniapp/home', 1),
      tabEntry('miniapp/components', 2),
      tabEntry('miniapp/profile', 3),
      pageEntry('miniapp/about'),
      pageEntry('miniapp/settings'),
      pageEntry('miniapp/loose'),
    ]
    const result = projectMenu({
      menuTree: [
        {
          type: 'catalog',
          name: 'GroupB',
          title: 'group.b',
          meta: { order: 30, show: true },
          children: [menuNode('miniapp/settings', { order: 1, meta: { order: 1 } })],
        },
        {
          type: 'catalog',
          name: 'GroupA',
          title: 'group.a',
          meta: { order: 10, show: true },
          children: [menuNode('miniapp/about', { order: 10, meta: { order: 10 } })],
        },
        menuNode('miniapp/loose', { order: 99 }),
      ],
      permissionStrings: null,
      registry,
    })

    expect(result.entries.map((entry) => entry.pageKey)).toEqual([
      'miniapp/loose',
      'miniapp/about',
      'miniapp/settings',
    ])
    expect(result.entries[1]?.groupFallbackTitle).toBe('GroupA')
    expect(result.entries[2]?.groupFallbackTitle).toBe('GroupB')
  })

  it('超过 5 个 tab 截断并告警（registry 不变量本应拦住，纯函数仍兜底）', () => {
    const registry: MiniAppPageEntry[] = Array.from({ length: 6 }, (_, index) =>
      tabEntry(`miniapp/tab-${index + 1}`, index + 1),
    )
    const result = projectMenu({ menuTree: [], permissionStrings: null, registry })

    expect(result.tabs).toHaveLength(5)
    expect(result.warnings.map((warning) => warning.code)).toContain('TAB_TRUNCATED')
  })

  it('indexMenuName 命中菜单行 name ⇒ 该 tab 为默认首页；否则回落第一个可见 tab', () => {
    const menuTree = [menuNode('miniapp/components', { name: 'MiniAppComponents', order: 2 })]
    const matched = projectMenu({
      menuTree,
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
      indexMenuName: 'MiniAppComponents',
    })
    expect(matched.indexRoute).toBe('pages/components/index')

    const fallback = projectMenu({
      menuTree,
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })
    expect(fallback.indexRoute).toBe('pages/home/index')
  })

  it('权限判定走共享 matcher：授予侧通配 / 反向不匹配 / 需求串 * 仅 root', () => {
    const wildcard = [
      menuNode('miniapp/about', { order: 10, meta: { permission: 'system:about:read' } }),
    ]

    expect(
      projectMenu({
        menuTree: wildcard,
        permissionStrings: ['system:about:*'],
        registry: APP_PAGE_REGISTRY,
      }).entries,
    ).toHaveLength(1)

    // 反向不匹配：需求串带通配不会被具体授予串命中。
    expect(
      projectMenu({
        menuTree: [
          menuNode('miniapp/about', { order: 10, meta: { permission: 'system:about:*' } }),
        ],
        permissionStrings: ['system:about:read'],
        registry: APP_PAGE_REGISTRY,
      }).entries,
    ).toHaveLength(0)

    const rootOnly = [menuNode('miniapp/about', { order: 10, meta: { permission: '*' } })]
    expect(
      projectMenu({
        menuTree: rootOnly,
        permissionStrings: ['*'],
        registry: APP_PAGE_REGISTRY,
      }).entries,
    ).toHaveLength(0)
    expect(
      projectMenu({
        menuTree: rootOnly,
        permissionStrings: [],
        registry: APP_PAGE_REGISTRY,
        isRoot: true,
      }).entries,
    ).toHaveLength(1)
  })

  it('权限需求支持 AND（数组缺省）/ OR（显式 mode）', () => {
    const andTree = [
      menuNode('miniapp/about', {
        order: 10,
        meta: { permission: ['system:about:read', 'system:about:list'] },
      }),
    ]
    expect(
      projectMenu({
        menuTree: andTree,
        permissionStrings: ['system:about:read'],
        registry: APP_PAGE_REGISTRY,
      }).entries,
    ).toHaveLength(0)
    expect(
      projectMenu({
        menuTree: andTree,
        permissionStrings: ['system:about:read', 'system:about:list'],
        registry: APP_PAGE_REGISTRY,
      }).entries,
    ).toHaveLength(1)

    const orTree = [
      menuNode('miniapp/about', {
        order: 10,
        meta: {
          permission: { permissions: ['system:about:read', 'system:about:list'], mode: 'or' },
        },
      }),
    ]
    expect(
      projectMenu({
        menuTree: orTree,
        permissionStrings: ['system:about:list'],
        registry: APP_PAGE_REGISTRY,
      }).entries,
    ).toHaveLength(1)
  })

  it('被 show / 权限 / 隐藏 catalog 隐藏的菜单页写入 blockedPageKeys（深链守卫用）', () => {
    const hiddenByShow = projectMenu({
      menuTree: [menuNode('miniapp/about', { order: 10, meta: { show: false } })],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })
    expect(hiddenByShow.entries).toEqual([])
    expect(hiddenByShow.blockedPageKeys).toEqual(['miniapp/about'])

    const hiddenByPermission = projectMenu({
      menuTree: [
        menuNode('miniapp/about', {
          order: 10,
          meta: { permission: 'system:about:read' },
        }),
      ],
      permissionStrings: [],
      registry: APP_PAGE_REGISTRY,
    })
    expect(hiddenByPermission.blockedPageKeys).toEqual(['miniapp/about'])

    const hiddenCatalog = projectMenu({
      menuTree: [
        {
          type: 'catalog',
          name: 'HiddenGroup',
          meta: { order: 1, show: false },
          children: [menuNode('miniapp/about', { order: 1 })],
        },
      ],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })
    expect(hiddenCatalog.entries).toEqual([])
    expect(hiddenCatalog.blockedPageKeys).toEqual(['miniapp/about'])

    // 同一 pageKey 有可见行时以可见为准（blocked 只保留最终不可达页）。
    const mixed = projectMenu({
      menuTree: [
        menuNode('miniapp/about', { order: 10, meta: { show: false } }),
        menuNode('miniapp/about', { order: 11, meta: { show: true } }),
      ],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })
    expect(mixed.entries.map((entry) => entry.pageKey)).toEqual(['miniapp/about'])
    expect(mixed.blockedPageKeys).toEqual([])
  })
})
