import { afterEach, describe, expect, it } from 'vitest'
import { clearKeepAlive, readKeepAlive, writeKeepAlive } from '@/composables/keep-alive'
import {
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
