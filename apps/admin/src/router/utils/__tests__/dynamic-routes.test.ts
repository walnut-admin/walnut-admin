import type { RouteRecordRaw } from 'vue-router'
import { describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createDynamicRouteManager } from '@/router/utils/dynamic-routes'

function createTestRouter() {
  const rootRoute: RouteRecordRaw = {
    name: 'Layout',
    path: '/',
    component: { template: '<div />' },
    children: [],
  }
  const mainRoute: RouteRecordRaw = {
    name: 'Mainout',
    path: '/',
    component: { template: '<div />' },
    children: [
      {
        name: 'Auth',
        path: '/auth',
        component: { template: '<div />' },
        meta: { _auth: false },
      },
    ],
  }
  const fallback404: RouteRecordRaw = {
    name: 'App404',
    path: '/:path(.*)*',
    component: { template: '<div />' },
  }
  const fallback500: RouteRecordRaw = {
    name: 'App500',
    path: '/500',
    component: { template: '<div />' },
  }

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [rootRoute, mainRoute, fallback404, fallback500],
  })

  const manager = createDynamicRouteManager(router, {
    rootName: 'Layout',
    rootRoute,
    fallbackRoutes: [fallback404, fallback500],
    externalLinkRouteName: 'ExternalLink',
  })

  return { router, manager, mainRoute }
}

function pageRoute(name: string, path: string): RouteRecordRaw {
  return { name, path, component: { template: '<div />' } }
}

describe('动态路由管理器（CL-04）', () => {
  it('挂载权限路由后记录名称，旧路径可解析到页面', () => {
    const { router, manager } = createTestRouter()

    manager.addLayoutRoutes([pageRoute('OldPage', '/old')])

    expect(router.hasRoute('OldPage')).toBe(true)
    expect(router.resolve('/old').name).toBe('OldPage')
    expect(manager.getAddedRouteNames()).toEqual(['OldPage'])
  })

  it('teardown 移除动态路由，旧路径回落到 404，根 redirect 清空', async () => {
    const { router, manager } = createTestRouter()
    manager.addLayoutRoutes([pageRoute('OldPage', '/old')])
    router.addRoute('Mainout', pageRoute('ExternalLink', '/external-link'))

    const rootRecord = router.getRoutes().find((route) => route.name === 'Layout')
    rootRecord!.redirect = { name: 'OldPage' }

    // 根 redirect 指向动态路由时，访问根路径会落到旧页面
    await router.push('/')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('OldPage')
    expect(router.currentRoute.value.path).toBe('/old')

    manager.teardown()

    expect(router.hasRoute('OldPage')).toBe(false)
    expect(router.hasRoute('ExternalLink')).toBe(false)
    expect(router.resolve('/old').name).toBe('App404')
    expect(router.resolve('/external-link').name).toBe('App404')
    expect(router.resolve('/auth').name).toBe('Auth')
    expect(rootRecord!.redirect).toBeUndefined()
    expect(router.resolve('/').name).not.toBe('OldPage')
    expect(manager.getAddedRouteNames()).toEqual([])
  })

  it('角色/权限变更重建：旧路由被替换，新路由生效且旧路径 404', () => {
    const { router, manager } = createTestRouter()

    manager.rebuild([pageRoute('RolePageA', '/role-a')])
    expect(router.resolve('/role-a').name).toBe('RolePageA')
    expect(manager.getAddedRouteNames()).toEqual(['RolePageA'])

    manager.rebuild([pageRoute('RolePageB', '/role-b')])

    expect(router.hasRoute('RolePageA')).toBe(false)
    expect(router.hasRoute('RolePageB')).toBe(true)
    expect(router.resolve('/role-a').name).toBe('App404')
    expect(router.resolve('/role-b').name).toBe('RolePageB')
    expect(manager.getAddedRouteNames()).toEqual(['RolePageB'])
  })

  it('重复挂载同名路由不会重复登记/覆盖', () => {
    const { router, manager } = createTestRouter()

    manager.addLayoutRoutes([pageRoute('Same', '/same')])
    manager.addLayoutRoutes([pageRoute('Same', '/same')])

    expect(router.hasRoute('Same')).toBe(true)
    expect(manager.getAddedRouteNames()).toEqual(['Same'])
  })

  it('匿名动态路由按 path 获得确定性兜底名，teardown 后旧路径回 404（REV-SEC-03）', () => {
    const { router, manager } = createTestRouter()
    const unnamed: RouteRecordRaw = { path: '/unnamed', component: { template: '<div />' } }

    manager.addLayoutRoutes([unnamed])

    expect(unnamed.name).toBeUndefined()
    expect(manager.getAddedRouteNames()).toEqual(['__walnut_dynamic__unnamed'])
    expect(router.hasRoute('__walnut_dynamic__unnamed')).toBe(true)
    expect(router.resolve('/unnamed').name).toBe('__walnut_dynamic__unnamed')

    manager.teardown()

    expect(router.hasRoute('__walnut_dynamic__unnamed')).toBe(false)
    expect(router.resolve('/unnamed').name).toBe('App404')
    expect(manager.getAddedRouteNames()).toEqual([])
  })

  it('匿名路由兜底名与既有命名路由冲突时自动避让，且 teardown 不误删既有路由', () => {
    const { router, manager } = createTestRouter()
    router.addRoute({
      name: '__walnut_dynamic__unnamed',
      path: '/existing',
      component: { template: '<div />' },
    })

    manager.addLayoutRoutes([
      { path: '/unnamed', component: { template: '<div />' } },
      { path: '/unnamed', component: { template: '<div />' } },
    ])

    expect(manager.getAddedRouteNames()).toEqual([
      '__walnut_dynamic__unnamed_2',
      '__walnut_dynamic__unnamed_3',
    ])
    expect(router.resolve('/existing').name).toBe('__walnut_dynamic__unnamed')

    manager.teardown()

    expect(router.hasRoute('__walnut_dynamic__unnamed')).toBe(true)
    expect(router.resolve('/existing').name).toBe('__walnut_dynamic__unnamed')
    expect(router.hasRoute('__walnut_dynamic__unnamed_2')).toBe(false)
    expect(router.resolve('/unnamed').name).toBe('App404')
  })
})
