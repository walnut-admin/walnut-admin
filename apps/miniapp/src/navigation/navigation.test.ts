import { AuthRoutes } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAuthSession, setAuthSession, updateAccessToken } from '@/api/auth-token'
import { axiosInstance } from '@/http/axios-client'
import { resetPageTransitionConfig } from '@/transitions/page-transition'
import {
  applyTabBarTexts,
  getNavigationLastError,
  getNavigationProjection,
  initNavigation,
  NAVIGATION_REFRESH_MIN_INTERVAL_MS,
  refreshNavigation,
  refreshNavigationIfStale,
  subscribeNavigationProjection,
} from './navigation'
import { clearNavigationProjectionState } from './projection-store'

const tokenA =
  'header.eyJ1c2VyTmFtZSI6InUiLCJ1c2VySWQiOiIxIiwicm9sZU5hbWVzIjpbImFkbWluIl0sImN1cnJlbnRSb2xlIjoicjEiLCJjdXJyZW50Um9sZU5hbWUiOiJhZG1pbiIsInJvbGVNb2RlIjoiY29tYmluZSIsImF2IjoxfQ.signature'
const tokenB =
  'header.eyJ1c2VyTmFtZSI6InUiLCJ1c2VySWQiOiIxIiwicm9sZU5hbWVzIjpbImFkbWluIl0sImN1cnJlbnRSb2xlIjoicjIiLCJjdXJyZW50Um9sZU5hbWUiOiJhZG1pbiIsInJvbGVNb2RlIjoiY29tYmluZSIsImF2IjoyfQ.signature'
const rootToken =
  'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJ1c2VyTmFtZSI6InJvb3QiLCJ1c2VySWQiOiJyMSIsInJvbGVJZHMiOlsiMSJdLCJyb2xlTmFtZXMiOlsicm9vdCJdLCJjdXJyZW50Um9sZSI6IjEiLCJjdXJyZW50Um9sZU5hbWUiOiJyb290Iiwicm9sZU1vZGUiOiJjb21iaW5hYmxlIiwiYXYiOjEsImlzU3VwZXIiOnRydWV9.signature'

function permissionsPayload(
  options: {
    about?: boolean
    permissionStrings?: string[]
    aboutPermission?: string
    hideComponents?: boolean
  } = {},
) {
  const menuTree = [
    {
      type: 'catalog',
      name: 'MiniApp',
      title: 'miniapp.menu.root',
      meta: { order: 1, show: true },
      children: [
        {
          type: 'menu',
          component: 'miniapp/home',
          name: 'MiniAppHome',
          title: 'miniapp.tab.home',
          icon: 'home',
          meta: { order: 1, show: true },
        },
        {
          type: 'menu',
          component: 'miniapp/components',
          name: 'MiniAppComponents',
          title: 'miniapp.tab.components',
          icon: 'components',
          meta: { order: 2, show: !options.hideComponents },
        },
        {
          type: 'menu',
          component: 'miniapp/profile',
          name: 'MiniAppProfile',
          title: 'miniapp.tab.profile',
          icon: 'profile',
          meta: { order: 3, show: true },
        },
        ...(options.about === false
          ? []
          : [
              {
                type: 'menu',
                component: 'miniapp/about',
                name: 'MiniAppAbout',
                title: 'sys.menu.about',
                icon: 'info',
                meta: {
                  order: 10,
                  show: true,
                  ...(options.aboutPermission ? { permission: options.aboutPermission } : {}),
                },
              },
            ]),
      ],
    },
  ]

  return {
    permissionMenuTree: menuTree,
    permissionStrings: options.permissionStrings ?? ['system:locale:list'],
    indexMenuName: 'MiniAppHome',
  }
}

beforeEach(() => {
  clearNavigationProjectionState()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  clearNavigationProjectionState()
  clearAuthSession()
  resetPageTransitionConfig()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('navigation 运行期（真实 /auth/permissions 加载 + 会话刷新）', () => {
  it('未登录：不请求 /auth/permissions，回落 registry 默认 tab + 空入口', async () => {
    const requestSpy = vi.spyOn(axiosInstance, 'request')

    const projection = await initNavigation()

    expect(requestSpy).not.toHaveBeenCalled()
    expect(projection.tabs.map((tab) => tab.pageKey)).toEqual([
      'miniapp/home',
      'miniapp/components',
      'miniapp/profile',
    ])
    expect(projection.tabs.every((tab) => tab.visible)).toBe(true)
    expect(projection.entries).toEqual([])
    expect(projection.permissionStrings).toBeNull()
  })

  it('已登录：拉取 GET /auth/permissions 并投影二级入口', async () => {
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue(permissionsPayload())

    const projection = await initNavigation()

    expect(requestSpy).toHaveBeenCalledWith({ url: AuthRoutes.PERMISSIONS, method: 'GET' })
    expect(projection.entries.map((entry) => entry.pageKey)).toEqual(['miniapp/about'])
    expect(projection.permissionStrings).toEqual(['system:locale:list'])
    expect(projection.indexRoute).toBe('pages/home/index')
  })

  it('登录后自动重拉：setAuthSession 事件触发刷新并通知页面订阅者', async () => {
    await initNavigation()
    const events: string[][] = []
    const unsubscribe = subscribeNavigationProjection((projection) => {
      events.push(projection.entries.map((entry) => entry.pageKey))
    })

    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue(permissionsPayload())
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })

    try {
      await vi.waitFor(() => {
        expect(
          requestSpy.mock.calls.map(([config]) => (config as { url?: string }).url ?? ''),
        ).toContain(AuthRoutes.PERMISSIONS)
        expect(getNavigationProjection().entries.map((entry) => entry.pageKey)).toEqual([
          'miniapp/about',
        ])
      })
    } finally {
      unsubscribe()
    }

    expect(events).toContainEqual(['miniapp/about'])
  })

  it('刷新 AT（含角色 / av 变化）后自动重拉并应用新权限投影', async () => {
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    const requestSpy = vi
      .spyOn(axiosInstance, 'request')
      .mockResolvedValueOnce(permissionsPayload())
      .mockResolvedValueOnce(
        permissionsPayload({ about: false, permissionStrings: ['system:new:read'] }),
      )

    await initNavigation()
    expect(getNavigationProjection().entries).toHaveLength(1)

    updateAccessToken(tokenB)

    await vi.waitFor(() => {
      expect(requestSpy).toHaveBeenCalledTimes(2)
      expect(getNavigationProjection().entries).toEqual([])
      expect(getNavigationProjection().permissionStrings).toEqual(['system:new:read'])
    })
  })

  it('登出事件：立即重置为 registry 默认投影，不再发请求', async () => {
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue(permissionsPayload())
    await initNavigation()
    expect(getNavigationProjection().entries).toHaveLength(1)
    const callsBefore = requestSpy.mock.calls.length

    clearAuthSession()

    expect(getNavigationProjection().entries).toEqual([])
    expect(getNavigationProjection().permissionStrings).toBeNull()
    expect(requestSpy.mock.calls.length).toBe(callsBefore)
  })

  it('接口失败：首次加载回落 registry 默认并暴露 lastError', async () => {
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    vi.spyOn(axiosInstance, 'request').mockRejectedValue(new Error('network down'))

    const projection = await initNavigation()

    expect(projection.tabs).toHaveLength(3)
    expect(projection.entries).toEqual([])
    expect(projection.permissionStrings).toBeNull()
    expect(getNavigationLastError()).toBe('network down')
    expect(console.warn).toHaveBeenCalled()
  })

  it('已有投影时刷新失败：保留旧投影不被 registry 默认覆盖，并暴露 lastError；下次成功清空', async () => {
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    const requestSpy = vi
      .spyOn(axiosInstance, 'request')
      .mockResolvedValueOnce(permissionsPayload())
      .mockRejectedValueOnce(new Error('refresh failed'))
      .mockResolvedValueOnce(
        permissionsPayload({ about: false, permissionStrings: ['system:new:read'] }),
      )

    await initNavigation()
    expect(getNavigationProjection().entries.map((entry) => entry.pageKey)).toEqual([
      'miniapp/about',
    ])
    expect(getNavigationProjection().permissionStrings).toEqual(['system:locale:list'])

    await refreshNavigation()

    expect(requestSpy).toHaveBeenCalledTimes(2)
    expect(getNavigationProjection().entries.map((entry) => entry.pageKey)).toEqual([
      'miniapp/about',
    ])
    expect(getNavigationProjection().permissionStrings).toEqual(['system:locale:list'])
    expect(getNavigationLastError()).toBe('refresh failed')

    await refreshNavigation()

    expect(requestSpy).toHaveBeenCalledTimes(3)
    expect(getNavigationProjection().entries).toEqual([])
    expect(getNavigationProjection().permissionStrings).toEqual(['system:new:read'])
    expect(getNavigationLastError()).toBeUndefined()
  })

  it('超级角色按 AT payload.isSuper 推导 isRoot：* 需求入口可见；非 super 被隐藏并写入 blockedPageKeys', async () => {
    const rootOnlyPayload = permissionsPayload({ aboutPermission: '*', permissionStrings: [] })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue(rootOnlyPayload)

    setAuthSession({ accessToken: rootToken, sessionKey: '', userName: 'root' })
    const rootProjection = await initNavigation()
    expect(rootProjection.entries.map((entry) => entry.pageKey)).toEqual(['miniapp/about'])
    expect(rootProjection.blockedPageKeys).toEqual([])

    clearNavigationProjectionState()
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })

    const adminProjection = await initNavigation()
    expect(adminProjection.entries).toEqual([])
    expect(adminProjection.blockedPageKeys).toEqual(['miniapp/about'])
    expect(requestSpy).toHaveBeenCalledTimes(2)

    // AT 刷新后变成 root（角色签名变化走 role-change）⇒ 重拉并应用新的 isRoot。
    updateAccessToken(rootToken)
    await vi.waitFor(() => {
      expect(requestSpy).toHaveBeenCalledTimes(3)
      expect(getNavigationProjection().entries.map((entry) => entry.pageKey)).toEqual([
        'miniapp/about',
      ])
    })
  })

  it('refresh 事件按最小间隔节流；role-change / av 变化立即重拉；前台过期后重拉', async () => {
    let now = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue(permissionsPayload())

    await initNavigation()
    expect(requestSpy).toHaveBeenCalledTimes(1)

    // 同角色签名的 AT 续期（refresh 事件）在最小间隔内不重拉。
    updateAccessToken(tokenA)
    await Promise.resolve()
    await Promise.resolve()
    expect(requestSpy).toHaveBeenCalledTimes(1)

    now = 1_000 + NAVIGATION_REFRESH_MIN_INTERVAL_MS - 1
    await refreshNavigationIfStale()
    expect(requestSpy).toHaveBeenCalledTimes(1)

    // 超过最小间隔（含回前台调用）才重新拉取。
    now = 1_000 + NAVIGATION_REFRESH_MIN_INTERVAL_MS
    await refreshNavigationIfStale()
    expect(requestSpy).toHaveBeenCalledTimes(2)

    // 角色 / av 变化走 role-change，立即重拉（不等待间隔）。
    updateAccessToken(tokenB)
    await vi.waitFor(() => {
      expect(requestSpy).toHaveBeenCalledTimes(3)
    })
  })

  it('投影变化使当前页不可访问：立即 reLaunch 到可访问回落页，并防重复 reLaunch', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(5_000)
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    const requestSpy = vi
      .spyOn(axiosInstance, 'request')
      .mockResolvedValueOnce(permissionsPayload())
      .mockResolvedValue(permissionsPayload({ hideComponents: true }))

    await initNavigation()

    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/components/index' }])
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    await refreshNavigation()

    expect(requestSpy).toHaveBeenCalledTimes(2)
    expect(reLaunch).toHaveBeenCalledTimes(1)
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/home/index' })

    // 页面栈尚未更新时再次投影变化不能重复 reLaunch（循环保护）。
    nowSpy.mockReturnValue(5_100)
    await refreshNavigation()
    expect(reLaunch).toHaveBeenCalledTimes(1)
  })

  it('原生 tabBar 降级（CUSTOM_TAB_BAR=false）：异步投影到达后按投影刷新文案 / 图标', async () => {
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    vi.spyOn(axiosInstance, 'request').mockResolvedValue(permissionsPayload())
    const setTabBarItem = vi.fn()
    vi.stubGlobal('wx', { setTabBarItem })

    await initNavigation()

    // custom 模式（默认开关为 true）不会走原生 API。
    applyTabBarTexts()
    expect(setTabBarItem).not.toHaveBeenCalled()

    applyTabBarTexts({ customTabBar: false })
    expect(setTabBarItem).toHaveBeenCalledTimes(3)
    expect(setTabBarItem).toHaveBeenNthCalledWith(1, {
      index: 0,
      text: '首页',
      iconPath: 'static/tabbar/home.png',
      selectedIconPath: 'static/tabbar/home-active.png',
    })
    expect(setTabBarItem).toHaveBeenNthCalledWith(2, {
      index: 1,
      text: '组件',
      iconPath: 'static/tabbar/components.png',
      selectedIconPath: 'static/tabbar/components-active.png',
    })
  })

  it('畸形响应：安全回落默认投影，不崩溃', async () => {
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    vi.spyOn(axiosInstance, 'request').mockResolvedValue(null)

    const projection = await initNavigation()

    expect(projection.tabs).toHaveLength(3)
    expect(projection.entries).toEqual([])
  })

  it('并发 refresh 单飞：同一 AT 只发一次请求', async () => {
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue(permissionsPayload())

    const [first, second] = await Promise.all([refreshNavigation(), refreshNavigation()])

    expect(requestSpy).toHaveBeenCalledTimes(1)
    expect(first).toBe(second)
  })

  it('登出后迟到的 /auth/permissions 响应不会覆盖默认投影', async () => {
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    let resolveRequest: (value: unknown) => void = () => {}
    const pending = new Promise((resolve) => {
      resolveRequest = resolve
    })
    vi.spyOn(axiosInstance, 'request').mockReturnValue(pending as never)

    const initPromise = initNavigation()
    clearAuthSession()
    resolveRequest(permissionsPayload())
    await initPromise

    expect(getNavigationProjection().entries).toEqual([])
    expect(getNavigationProjection().permissionStrings).toBeNull()
  })

  it('登出后迟到的加载失败不覆盖默认投影也不写 lastError', async () => {
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    let rejectRequest: (reason: unknown) => void = () => {}
    const pending = new Promise((_resolve, reject) => {
      rejectRequest = reject
    })
    vi.spyOn(axiosInstance, 'request').mockReturnValue(pending as never)

    const initPromise = initNavigation()
    clearAuthSession()
    rejectRequest(new Error('late failure'))
    await initPromise

    expect(getNavigationProjection().entries).toEqual([])
    expect(getNavigationProjection().permissionStrings).toBeNull()
    expect(getNavigationLastError()).toBeUndefined()
  })

  it('同会话 AT 续期（refresh 事件）不丢弃在途 /auth/permissions 响应', async () => {
    const refreshedToken = tokenA.replace('.signature', '.refreshed')
    setAuthSession({ accessToken: tokenA, sessionKey: '', userName: 'u' })
    let resolveRequest: (value: unknown) => void = () => {}
    const pending = new Promise((resolve) => {
      resolveRequest = resolve
    })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockReturnValue(pending as never)

    const initPromise = initNavigation()
    updateAccessToken(refreshedToken)
    await Promise.resolve()
    await Promise.resolve()
    resolveRequest(permissionsPayload())
    const projection = await initPromise

    expect(requestSpy).toHaveBeenCalledTimes(1)
    expect(projection.entries.map((entry) => entry.pageKey)).toEqual(['miniapp/about'])
  })
})
