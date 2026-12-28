import type { NavigationMenuNode } from './menu-projection'
import type { MiniAppPageEntry } from '@/app-page-registry'
import { describe, expect, it } from 'vitest'
import { APP_PAGE_REGISTRY } from '@/app-page-registry'
import { projectMenu } from './menu-projection'
import { evaluatePageAccess, resolveAccessFallbackRoute } from './page-access'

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

function defaultProjection() {
  return projectMenu({
    menuTree: [],
    permissionStrings: null,
    registry: APP_PAGE_REGISTRY,
  })
}

describe('evaluatePageAccess（W-01 页面级 allowlist / 权限守卫）', () => {
  it('默认投影：三个 tab 与未入菜单的内部页放行；menuControlled 动态入口页未授予时拒绝', () => {
    const projection = defaultProjection()
    for (const route of [
      'pages/home/index',
      '/pages/components/index',
      'pages/profile/index',
      'pages/password/index',
      'pages/scan/index',
      'pages/mfa/index',
      'pages/login/index',
    ]) {
      expect(evaluatePageAccess({ route, projection }).allowed).toBe(true)
    }
    expect(evaluatePageAccess({ route: 'pages/about/index', projection })).toEqual({
      allowed: false,
      reason: 'HIDDEN_PAGE',
    })
    expect(evaluatePageAccess({ route: 'pages/unknown/index', projection })).toEqual({
      allowed: false,
      reason: 'UNKNOWN_PAGE',
    })
  })

  it('菜单授予被移除（菜单树无该行）：menuControlled 页面拒绝直达；重新授予后放行', () => {
    const removed = projectMenu({
      menuTree: [],
      permissionStrings: [],
      registry: APP_PAGE_REGISTRY,
    })
    expect(evaluatePageAccess({ route: 'pages/about/index', projection: removed })).toEqual({
      allowed: false,
      reason: 'HIDDEN_PAGE',
    })

    const regranted = projectMenu({
      menuTree: [menuNode('miniapp/about', { order: 10 })],
      permissionStrings: [],
      registry: APP_PAGE_REGISTRY,
    })
    expect(evaluatePageAccess({ route: 'pages/about/index', projection: regranted }).allowed).toBe(
      true,
    )
  })

  it('隐藏 tab（show=false）被拒绝；可见 tab 仍放行', () => {
    const projection = projectMenu({
      menuTree: [menuNode('miniapp/components', { meta: { order: 2, show: false } })],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })

    expect(evaluatePageAccess({ route: 'pages/components/index', projection })).toEqual({
      allowed: false,
      reason: 'HIDDEN_TAB',
    })
    expect(evaluatePageAccess({ route: 'pages/home/index', projection }).allowed).toBe(true)
    expect(evaluatePageAccess({ route: 'pages/profile/index', projection }).allowed).toBe(true)
  })

  it('被权限隐藏的 tab 拒绝；授予侧通配可命中具体需求', () => {
    const menuTree = [
      menuNode('miniapp/components', {
        meta: { order: 2, permission: 'system:components:read' },
      }),
    ]

    const denied = projectMenu({
      menuTree,
      permissionStrings: ['system:other:read'],
      registry: APP_PAGE_REGISTRY,
    })
    expect(evaluatePageAccess({ route: 'pages/components/index', projection: denied })).toEqual({
      allowed: false,
      reason: 'HIDDEN_TAB',
    })

    const granted = projectMenu({
      menuTree,
      permissionStrings: ['system:components:*'],
      registry: APP_PAGE_REGISTRY,
    })
    expect(
      evaluatePageAccess({ route: 'pages/components/index', projection: granted }).allowed,
    ).toBe(true)
  })

  it('菜单隐藏页（show=false / 权限 / 隐藏 catalog）拒绝深链；可见入口放行', () => {
    const hiddenByShow = projectMenu({
      menuTree: [menuNode('miniapp/about', { meta: { order: 10, show: false } })],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })
    expect(evaluatePageAccess({ route: 'pages/about/index', projection: hiddenByShow })).toEqual({
      allowed: false,
      reason: 'HIDDEN_PAGE',
    })

    const hiddenCatalog = projectMenu({
      menuTree: [
        {
          type: 'catalog',
          name: 'Hidden',
          meta: { order: 1, show: false },
          children: [menuNode('miniapp/about', { order: 1 })],
        },
      ],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })
    expect(evaluatePageAccess({ route: 'pages/about/index', projection: hiddenCatalog })).toEqual({
      allowed: false,
      reason: 'HIDDEN_PAGE',
    })

    const visible = projectMenu({
      menuTree: [menuNode('miniapp/about', { order: 10 })],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
    })
    expect(evaluatePageAccess({ route: 'pages/about/index', projection: visible }).allowed).toBe(
      true,
    )
  })

  it('root 身份由调用方显式传入：需求 * 仅 root 通过，非 root 即使授予串含 * 也拒绝', () => {
    const registry: MiniAppPageEntry[] = [
      {
        pageKey: 'miniapp/root-only',
        route: 'pages/root-only/index',
        kind: 'page',
        fallbackTitle: 'RootOnly',
        requiresAuth: true,
        permission: '*',
      },
    ]
    const projection = projectMenu({
      menuTree: [],
      permissionStrings: ['*'],
      registry,
    })

    expect(
      evaluatePageAccess({ route: 'pages/root-only/index', projection, registry, isRoot: false }),
    ).toEqual({
      allowed: false,
      reason: 'PERMISSION_DENIED',
    })
    expect(
      evaluatePageAccess({ route: 'pages/root-only/index', projection, registry, isRoot: true })
        .allowed,
    ).toBe(true)
  })

  it('registry 页面级权限走共享 matcher（通配 / AND / OR）', () => {
    const registry: MiniAppPageEntry[] = [
      {
        pageKey: 'miniapp/gated',
        route: 'pages/gated/index',
        kind: 'page',
        fallbackTitle: 'Gated',
        requiresAuth: true,
        permission: { permissions: ['system:gated:read', 'system:gated:list'], mode: 'or' },
      },
      {
        pageKey: 'miniapp/strict',
        route: 'pages/strict/index',
        kind: 'page',
        fallbackTitle: 'Strict',
        requiresAuth: true,
        permission: ['system:s:read', 'system:s:list'],
      },
    ]
    const projection = projectMenu({
      menuTree: [],
      permissionStrings: ['system:gated:*', 'system:s:read'],
      registry,
    })

    expect(evaluatePageAccess({ route: 'pages/gated/index', projection, registry }).allowed).toBe(
      true,
    )
    expect(evaluatePageAccess({ route: 'pages/strict/index', projection, registry })).toEqual({
      allowed: false,
      reason: 'PERMISSION_DENIED',
    })

    // 权限数据未到（null）：不因缺数据拦截。
    const pending = projectMenu({ menuTree: [], permissionStrings: null, registry })
    expect(
      evaluatePageAccess({ route: 'pages/strict/index', projection: pending, registry }).allowed,
    ).toBe(true)
  })
})

describe('resolveAccessFallbackRoute', () => {
  it('优先 indexRoute，其次可见 tab，且不会回落到隐藏 tab', () => {
    const projection = projectMenu({
      menuTree: [
        menuNode('miniapp/home', { name: 'MiniAppHome', meta: { order: 1, show: false } }),
        menuNode('miniapp/components', { name: 'MiniAppComponents', meta: { order: 2 } }),
        menuNode('miniapp/profile', { name: 'MiniAppProfile', meta: { order: 3 } }),
      ],
      permissionStrings: null,
      registry: APP_PAGE_REGISTRY,
      indexMenuName: 'MiniAppHome',
    })

    // home 被隐藏但可见 tab 仍有 2 个（components/profile），默认首页应是 components。
    expect(projection.indexRoute).toBe('pages/components/index')
    expect(resolveAccessFallbackRoute(projection)).toBe('pages/components/index')
  })

  it('全部候选都不可访问时返回空串（守卫据此不跳转，避免死循环）', () => {
    const registry: MiniAppPageEntry[] = [
      {
        pageKey: 'miniapp/only',
        route: 'pages/only/index',
        kind: 'tab',
        fallbackTitle: 'Only',
        requiresAuth: true,
        permission: 'never:granted',
        tab: {
          order: 1,
          iconPath: 'a.png',
          selectedIconPath: 'b.png',
        },
      },
      {
        pageKey: 'miniapp/second',
        route: 'pages/second/index',
        kind: 'tab',
        fallbackTitle: 'Second',
        requiresAuth: true,
        permission: 'never:granted',
        tab: {
          order: 2,
          iconPath: 'a.png',
          selectedIconPath: 'b.png',
        },
      },
    ]
    // 强制绕过 TAB_FALLBACK 不变量（构造一个所有 tab 都不可见的投影）以验证 fallback 无候选。
    const projection = projectMenu({ menuTree: [], permissionStrings: [], registry })
    const allBlocked = {
      ...projection,
      tabs: projection.tabs.map((tab) => ({ ...tab, visible: false })),
      indexRoute: 'pages/only/index',
    }

    expect(resolveAccessFallbackRoute(allBlocked, registry)).toBe('')
  })
})
