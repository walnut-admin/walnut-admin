import type { RouteLocationNormalized } from 'vue-router'
import type { IBeforeEachHandlerDeps } from '@/router/guard/modules/before-each'
import { describe, expect, it, vi } from 'vitest'
import { createBeforeEachHandler } from '@/router/guard/modules/before-each'
import { mainoutRoutes } from '@/router/routes/mainout'
import { buildWhiteListPaths } from '@/router/utils/whitelist'

function makeRoute(overrides: Partial<RouteLocationNormalized> = {}): RouteLocationNormalized {
  return {
    path: '/system/user',
    fullPath: '/system/user',
    meta: {},
    ...overrides,
  } as RouteLocationNormalized
}

function createHarness(overrides: Partial<IBeforeEachHandlerDeps> = {}) {
  const deps: IBeforeEachHandlerDeps = {
    getAccessToken: () => '',
    isPathInWhiteList: () => false,
    getIndexMenuName: () => 'Index',
    getProfileId: () => 'user-1',
    fetchProfile: vi.fn(async () => {}),
    isLockedProfileError: (error) => error instanceof Error && error.message === 'User Locked',
    onInitLockState: vi.fn(async () => {}),
    isLocked: () => false,
    getMenusLength: () => 1,
    runCoreFn1: vi.fn(async () => true),
    hasRoute: () => true,
    addMissingPermissionsRoute: vi.fn(),
    missingPermissionsName: 'AppErrorMissingPermissions',
    authPath: '/auth',
    ...overrides,
  }

  return { deps, handler: createBeforeEachHandler(deps) }
}

describe('cl-14 白名单构造：_auth: true 路由永不进白名单', () => {
  it('mainout 静态白名单只收公开路径，排除 testFrontAuth 等 _auth:true 路由', () => {
    const whitelist = buildWhiteListPaths(mainoutRoutes, ['/redirect', '/500'])

    expect(whitelist).toContain('/auth')
    expect(whitelist).toContain('/privacy-policy')
    expect(whitelist).not.toContain('/test-front-auth')
    expect(whitelist).toContain('/redirect')
    expect(whitelist).toContain('/500')

    for (const route of mainoutRoutes) {
      if (route.meta?._auth === true) {
        expect(whitelist, `${route.path} 是 _auth:true 路由，不能进白名单`).not.toContain(
          route.path,
        )
      }
    }
  })
})

describe('beforeEach 守卫：白名单不能绕过 _auth: true', () => {
  it('白名单里混入 _auth:true 路径且无 token → 仍回登录页', async () => {
    const { deps, handler } = createHarness({ isPathInWhiteList: () => true })

    const result = await handler(makeRoute({ path: '/test-front-auth', meta: { _auth: true } }))

    expect(result).toEqual({ path: '/auth', replace: true })
    expect(deps.fetchProfile).not.toHaveBeenCalled()
  })

  it('_auth:true 路由有 token → 继续正常流程（允许进入）', async () => {
    const { handler } = createHarness({ getAccessToken: () => 'at' })

    const result = await handler(makeRoute({ path: '/test-front-auth', meta: { _auth: true } }))

    expect(result).toBeUndefined()
  })

  it('公开 _auth:false 路由（白名单）无 token → 直接放行', async () => {
    const { handler } = createHarness({ isPathInWhiteList: () => true })

    const result = await handler(makeRoute({ path: '/auth', meta: { _auth: false } }))

    expect(result).toBe(true)
  })

  it('登录页带 token → 回首页菜单', async () => {
    const { handler } = createHarness({
      getAccessToken: () => 'at',
      isPathInWhiteList: () => true,
    })

    const result = await handler(makeRoute({ path: '/auth', meta: { _auth: false } }))

    expect(result).toEqual({ name: 'Index' })
  })

  it('非白名单的 _auth:false 路由无需 token 直接放行', async () => {
    const { handler } = createHarness()

    const result = await handler(makeRoute({ path: '/public', meta: { _auth: false } }))

    expect(result).toBe(true)
  })

  it('认证流程页（_authFlow）有 token → 跳过 profile/menu 请求直接放行', async () => {
    const { deps, handler } = createHarness({
      getAccessToken: () => 'at',
      getProfileId: () => undefined,
    })

    const result = await handler(
      makeRoute({ path: '/lock', meta: { _auth: true, _authFlow: true } }),
    )

    expect(result).toBe(true)
    expect(deps.fetchProfile).not.toHaveBeenCalled()
    expect(deps.runCoreFn1).not.toHaveBeenCalled()
  })

  it('认证流程页无 token → 仍回登录页', async () => {
    const { handler } = createHarness()

    const result = await handler(
      makeRoute({ path: '/lock', meta: { _auth: true, _authFlow: true } }),
    )

    expect(result).toEqual({ path: '/auth', replace: true })
  })

  it('普通受保护路由无 token → 回登录页', async () => {
    const { handler } = createHarness()

    const result = await handler(makeRoute())

    expect(result).toEqual({ path: '/auth', replace: true })
  })

  it('profile 未加载 → 拉 profile 后重试当前地址', async () => {
    const { deps, handler } = createHarness({
      getAccessToken: () => 'at',
      getProfileId: () => undefined,
    })

    const result = await handler(makeRoute({ fullPath: '/system/user?page=1' }))

    expect(deps.fetchProfile).toHaveBeenCalledTimes(1)
    expect(result).toBe('/system/user?page=1')
  })

  it('profile 被 Lock guard 拦住 → 补读锁状态并重试', async () => {
    const { deps, handler } = createHarness({
      getAccessToken: () => 'at',
      getProfileId: () => undefined,
      fetchProfile: vi.fn(async () => {
        throw new Error('User Locked')
      }),
    })

    const result = await handler(makeRoute({ fullPath: '/lock' }))

    expect(deps.onInitLockState).toHaveBeenCalledTimes(1)
    expect(result).toBe('/lock')
  })

  it('菜单为空且无权限 → 注册并跳转无权限页', async () => {
    const { deps, handler } = createHarness({
      getAccessToken: () => 'at',
      getMenusLength: () => 0,
      runCoreFn1: vi.fn(async () => false),
      hasRoute: () => false,
      addMissingPermissionsRoute: vi.fn(),
    })

    const result = await handler(makeRoute())

    expect(deps.addMissingPermissionsRoute).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ name: 'AppErrorMissingPermissions', replace: true })
  })

  it('锁定态用户直接放行，不重复构建动态路由', async () => {
    const { deps, handler } = createHarness({
      getAccessToken: () => 'at',
      getProfileId: () => 'user-1',
      isLocked: () => true,
      getMenusLength: () => 0,
    })

    const result = await handler(makeRoute())

    expect(result).toBe(true)
    expect(deps.fetchProfile).not.toHaveBeenCalled()
    expect(deps.runCoreFn1).not.toHaveBeenCalled()
  })

  it('已认证且菜单已就绪的普通路径：正常放行，不重复请求 profile / permissions', async () => {
    const { deps, handler } = createHarness({
      getAccessToken: () => 'at',
      getProfileId: () => 'user-1',
      isLocked: () => false,
      getMenusLength: () => 3,
    })

    const result = await handler(makeRoute())

    expect(result).toBeUndefined()
    expect(deps.fetchProfile).not.toHaveBeenCalled()
    expect(deps.runCoreFn1).not.toHaveBeenCalled()
    expect(deps.addMissingPermissionsRoute).not.toHaveBeenCalled()
  })

  it('菜单为空但权限构建成功 → 重试当前地址以按新路由解析', async () => {
    const { deps, handler } = createHarness({
      getAccessToken: () => 'at',
      getProfileId: () => 'user-1',
      getMenusLength: () => 0,
      runCoreFn1: vi.fn(async () => true),
    })

    const result = await handler(makeRoute({ fullPath: '/system/user?page=2' }))

    expect(result).toBe('/system/user?page=2')
    expect(deps.runCoreFn1).toHaveBeenCalledTimes(1)
    expect(deps.addMissingPermissionsRoute).not.toHaveBeenCalled()
  })

  it('菜单为空且无权限但无权限页已注册 → 复用已有路由不重复注册', async () => {
    const { deps, handler } = createHarness({
      getAccessToken: () => 'at',
      getMenusLength: () => 0,
      runCoreFn1: vi.fn(async () => false),
      hasRoute: (name) => name === 'AppErrorMissingPermissions',
      addMissingPermissionsRoute: vi.fn(),
    })

    const result = await handler(makeRoute())

    expect(deps.addMissingPermissionsRoute).not.toHaveBeenCalled()
    expect(result).toEqual({ name: 'AppErrorMissingPermissions', replace: true })
  })

  it('登录页带 token 但首页菜单名缺失 → 不返回非法 name: undefined，直接放行', async () => {
    const { handler } = createHarness({
      getAccessToken: () => 'at',
      isPathInWhiteList: () => true,
      getIndexMenuName: () => undefined,
    })

    const result = await handler(makeRoute({ path: '/auth', meta: { _auth: false } }))

    expect(result).toBe(true)
  })
})
