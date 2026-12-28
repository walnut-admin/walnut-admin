import type { MiniAppPageEntry } from '@/app-page-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearAuthSession, setAuthSession, updateAccessToken } from '@/api/auth-token'
import { APP_PAGE_REGISTRY, findPageByKey, findPageByRoute } from '@/app-page-registry'
import { clearKeepAlive, readKeepAlive, writeKeepAlive } from '@/composables/keep-alive'
import { projectMenu } from '@/navigation/menu-projection'
import { clearNavigationProjectionState, storeProjection } from '@/navigation/projection-store'
import {
  guardProtectedPageOnShow,
  HOME_ROUTE,
  isLoginRoute,
  LOGIN_ROUTE,
  normalizeRoute,
  reLaunchToLogin,
  shouldLeaveLogin,
  shouldRedirectToLogin,
} from './guard'

afterEach(() => {
  clearKeepAlive()
})

describe('登录路由守卫（纯逻辑）', () => {
  it('归一化前导 / 尾随斜杠', () => {
    expect(normalizeRoute('pages/home/index')).toBe(HOME_ROUTE)
    expect(normalizeRoute('/pages/home/index/')).toBe(HOME_ROUTE)
    expect(normalizeRoute('//pages/login/index//')).toBe(LOGIN_ROUTE)
  })

  it('无 token 且不在登录页 ⇒ 跳登录', () => {
    expect(shouldRedirectToLogin({ accessToken: '', route: HOME_ROUTE })).toBe(true)
    expect(shouldRedirectToLogin({ accessToken: '', route: 'pages/components/index' })).toBe(true)
  })

  it('无 token 但已在登录页 ⇒ 不重复跳转（防循环）', () => {
    expect(shouldRedirectToLogin({ accessToken: '', route: LOGIN_ROUTE })).toBe(false)
  })

  it('有 token ⇒ 不拦截', () => {
    expect(shouldRedirectToLogin({ accessToken: 'jwt', route: HOME_ROUTE })).toBe(false)
  })

  it('route 为空（页面栈未就绪）且无 token ⇒ 仍拦截到登录页', () => {
    expect(shouldRedirectToLogin({ accessToken: '', route: '' })).toBe(true)
  })

  it('无 token 打开 requiresAuth:false 的公开页（协议 / 隐私政策）不跳登录', () => {
    const legal = findPageByKey('miniapp/legal')
    expect(legal?.requiresAuth).toBe(false)
    expect(shouldRedirectToLogin({ accessToken: '', route: '/pages/legal/index' })).toBe(false)
    expect(shouldRedirectToLogin({ accessToken: '', route: 'pages/legal/index' })).toBe(false)
    // query 形态（web-view 页由登录页带 kind 打开）同样放行
    expect(
      shouldRedirectToLogin({ accessToken: '', route: '/pages/legal/index?kind=privacyPolicy' }),
    ).toBe(false)
  })

  it('无 token 打开未登记页面 / 受保护页仍拦截到登录页', () => {
    expect(shouldRedirectToLogin({ accessToken: '', route: '/pages/unknown/index' })).toBe(true)
    expect(shouldRedirectToLogin({ accessToken: '', route: '/pages/scan/index' })).toBe(true)
    expect(shouldRedirectToLogin({ accessToken: '', route: '/pages/about/index' })).toBe(true)
  })

  it('无 token 打开 40606/40607 设备页不弹回登录（避免设备页 ↔ 登录页循环）', () => {
    for (const route of ['/pages/device-blocked/index', '/pages/device-locked/index']) {
      const page = findPageByRoute(route)
      expect(page?.requiresAuth, route).toBe(false)
      expect(shouldRedirectToLogin({ accessToken: '', route }), route).toBe(false)
      expect(shouldRedirectToLogin({ accessToken: 'jwt', route }), route).toBe(false)
    }
  })

  it('已登录却在登录页 ⇒ 离开登录页', () => {
    expect(shouldLeaveLogin({ accessToken: 'jwt', route: LOGIN_ROUTE })).toBe(true)
    expect(shouldLeaveLogin({ accessToken: 'jwt', route: HOME_ROUTE })).toBe(false)
    expect(shouldLeaveLogin({ accessToken: '', route: LOGIN_ROUTE })).toBe(false)
  })

  it('isLoginRoute 识别前缀差异', () => {
    expect(isLoginRoute('/pages/login/index')).toBe(true)
    expect(isLoginRoute('pages/login/index')).toBe(true)
    expect(isLoginRoute(HOME_ROUTE)).toBe(false)
  })
})

describe('退出登录后的路由守卫', () => {
  // 用户报过的 bug：退出后仍能从 tab 回到首页看到主体内容。页面级 onShow 守卫把
  // 「当前路由」交给 shouldRedirectToLogin 判定，这里逐页钉住清 token 后的结果。
  const protectedRoutes = [HOME_ROUTE, '/pages/components/index', '/pages/profile/index']

  it('清 token 后三个主包页面都要回登录页', () => {
    for (const route of protectedRoutes) {
      expect(shouldRedirectToLogin({ accessToken: '', route })).toBe(true)
      expect(shouldRedirectToLogin({ accessToken: '', route: normalizeRoute(route) })).toBe(true)
    }
  })

  it('退出后已停在登录页 ⇒ 不重复跳转（防循环）', () => {
    expect(shouldRedirectToLogin({ accessToken: '', route: LOGIN_ROUTE })).toBe(false)
    expect(shouldLeaveLogin({ accessToken: '', route: LOGIN_ROUTE })).toBe(false)
  })

  it('登录成功后回首页 / 组件 / 我的都放行', () => {
    for (const route of protectedRoutes) {
      expect(shouldRedirectToLogin({ accessToken: 'jwt', route })).toBe(false)
    }
    expect(shouldLeaveLogin({ accessToken: 'jwt', route: LOGIN_ROUTE })).toBe(true)
    expect(shouldLeaveLogin({ accessToken: 'jwt', route: HOME_ROUTE })).toBe(false)
  })

  it('reLaunchToLogin 同时清 keep-alive（外部清 token 后的重新登录不串缓存）', () => {
    writeKeepAlive('profile:auth-session', { userName: 'previous-user' })

    // Node 里没有 wx；reLaunch 本身被 catch，断言的是缓存边界。
    reLaunchToLogin()

    expect(readKeepAlive('profile:auth-session')).toBeUndefined()
  })
})

describe('页面级访问守卫（隐藏 tab / 菜单隐藏页，W-01）', () => {
  afterEach(() => {
    clearNavigationProjectionState()
    clearAuthSession()
    vi.unstubAllGlobals()
  })

  it('隐藏 tab 即使有 token 也 reLaunch 到可见默认页', () => {
    setAuthSession({ accessToken: 'jwt', sessionKey: '', userName: 'me' })
    storeProjection(
      projectMenu({
        menuTree: [
          {
            type: 'menu',
            component: 'miniapp/components',
            name: 'MiniAppComponents',
            meta: { order: 2, show: false },
          },
        ],
        permissionStrings: null,
        registry: APP_PAGE_REGISTRY,
      }),
    )
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/components/index' }])
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    expect(guardProtectedPageOnShow()).toBe(false)
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/home/index' })
  })

  it('菜单隐藏页深链直达被拒并回落默认首页', () => {
    setAuthSession({ accessToken: 'jwt', sessionKey: '', userName: 'me' })
    storeProjection(
      projectMenu({
        menuTree: [
          {
            type: 'menu',
            component: 'miniapp/about',
            name: 'MiniAppAbout',
            meta: { order: 10, show: false },
          },
        ],
        permissionStrings: null,
        registry: APP_PAGE_REGISTRY,
      }),
    )
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/about/index' }])
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    expect(guardProtectedPageOnShow()).toBe(false)
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/home/index' })
  })

  it('可见页面放行，不触发额外跳转', () => {
    setAuthSession({ accessToken: 'jwt', sessionKey: '', userName: 'me' })
    storeProjection(
      projectMenu({
        menuTree: [],
        permissionStrings: null,
        registry: APP_PAGE_REGISTRY,
      }),
    )
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/home/index' }])
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    expect(guardProtectedPageOnShow()).toBe(true)
    expect(reLaunch).not.toHaveBeenCalled()
  })

  it('无 token 仍优先回登录页（不看权限投影）', () => {
    storeProjection(
      projectMenu({
        menuTree: [],
        permissionStrings: null,
        registry: APP_PAGE_REGISTRY,
      }),
    )
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/home/index' }])
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    expect(guardProtectedPageOnShow()).toBe(false)
    expect(reLaunch).toHaveBeenCalledWith({ url: LOGIN_ROUTE })
  })

  it('同一目标短时间重复触发只 reLaunch 一次（防 reLaunch 循环）；窗口过后可再尝试', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(5_000)
    setAuthSession({ accessToken: 'jwt', sessionKey: '', userName: 'me' })
    storeProjection(
      projectMenu({
        menuTree: [
          {
            type: 'menu',
            component: 'miniapp/components',
            name: 'MiniAppComponents',
            meta: { order: 2, show: false },
          },
        ],
        permissionStrings: null,
        registry: APP_PAGE_REGISTRY,
      }),
    )
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/components/index' }])
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    expect(guardProtectedPageOnShow()).toBe(false)
    expect(guardProtectedPageOnShow()).toBe(false)
    expect(reLaunch).toHaveBeenCalledTimes(1)

    nowSpy.mockReturnValue(10_000)
    expect(guardProtectedPageOnShow()).toBe(false)
    expect(reLaunch).toHaveBeenCalledTimes(2)
  })

  it('超级角色按 AT payload.isSuper 推导 isRoot：* 需求页面放行；刷新为非 super 后被拒并回落', () => {
    const rootToken =
      'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJ1c2VyTmFtZSI6InJvb3QiLCJ1c2VySWQiOiJyMSIsInJvbGVJZHMiOlsiMSJdLCJyb2xlTmFtZXMiOlsicm9vdCJdLCJjdXJyZW50Um9sZSI6IjEiLCJjdXJyZW50Um9sZU5hbWUiOiJyb290Iiwicm9sZU1vZGUiOiJjb21iaW5hYmxlIiwiYXYiOjEsImlzU3VwZXIiOnRydWV9.signature'
    const adminToken =
      'header.eyJ1c2VyTmFtZSI6InUiLCJ1c2VySWQiOiJ1MSIsInJvbGVJZHMiOlsiMiJdLCJyb2xlTmFtZXMiOlsiYWRtaW4iXSwiY3VycmVudFJvbGUiOiIyIiwiY3VycmVudFJvbGVOYW1lIjoiYWRtaW4iLCJyb2xlTW9kZSI6ImNvbWJpbmFibGUiLCJyZWFsbSI6ImFkbWluIiwiYXYiOjF9.signature'
    const registry: MiniAppPageEntry[] = [
      ...APP_PAGE_REGISTRY,
      {
        pageKey: 'miniapp/root-only',
        route: 'pages/root-only/index',
        kind: 'page',
        fallbackTitle: 'RootOnly',
        requiresAuth: true,
        permission: '*',
      },
    ]
    storeProjection(
      projectMenu({
        menuTree: [],
        permissionStrings: [],
        registry,
      }),
    )
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/root-only/index' }])
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    setAuthSession({ accessToken: rootToken, sessionKey: '', userName: 'root' })

    expect(guardProtectedPageOnShow({ registry })).toBe(true)
    expect(reLaunch).not.toHaveBeenCalled()

    updateAccessToken(adminToken)
    expect(guardProtectedPageOnShow({ registry })).toBe(false)
    expect(reLaunch).toHaveBeenCalledWith({ url: HOME_ROUTE })
  })

  it('登出后 isRoot / 权限投影不再放行受保护页（先回登录页）', () => {
    setAuthSession({ accessToken: 'jwt', sessionKey: '', userName: 'me' })
    storeProjection(
      projectMenu({
        menuTree: [],
        permissionStrings: null,
        registry: APP_PAGE_REGISTRY,
      }),
    )
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/home/index' }])
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    clearAuthSession()
    expect(guardProtectedPageOnShow()).toBe(false)
    expect(reLaunch).toHaveBeenCalledWith({ url: LOGIN_ROUTE })
  })
})
