import type { MiniAppHttpError } from './http-client'
import { AuthRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAuthSession, getAccessToken, setAuthSession } from '@/api/auth-token'
import { axiosInstance, httpClient, miniappAxiosConfig } from './axios-client'

/**
 * axios 传输层的**接缝测试**：不 mock `axios` 模块（共享 vitest 预设 `isolate: false`，
 * 文件级 mock 会跨文件泄漏；且 `@walnut/http` 是 workspace 源码包，Node 侧加载时绕不过
 * Vite 的 mock 注册表），而是直接断言两件事：
 *   1. `@walnut/http` 的 `Axios` 构造参数 —— env baseURL + `validateStatus: () => true`，
 *      且 `responseInterceptors` 确实挂的是信封解包；
 *   2. 便捷方法把 url / method / data 原样交给实例（`vi.spyOn(axiosInstance, 'request')`）。
 */

type ResponseInterceptor = NonNullable<
  (typeof miniappAxiosConfig.transformers)['responseInterceptors']
>

function throughInterceptor(status: number, data: unknown, config?: Record<string, unknown>) {
  const interceptor = miniappAxiosConfig.transformers.responseInterceptors
  if (!interceptor) throw new Error('response interceptor not configured')

  return interceptor({ status, data, config } as unknown as Parameters<ResponseInterceptor>[0])
}

describe('axios-client（@walnut/http 实例 + 信封拦截器）', () => {
  it('实例配置带 env baseURL，并放行所有状态码给信封拦截器', () => {
    const { originalConfig } = miniappAxiosConfig

    expect(originalConfig.baseURL).toBe(import.meta.env.VITE_MINIAPP_API_BASE_URL)
    expect(originalConfig.validateStatus?.(200)).toBe(true)
    expect(originalConfig.validateStatus?.(404)).toBe(true)
    expect(originalConfig.validateStatus?.(502)).toBe(true)
  })

  it('非 2xx 响应经信封拦截器变成 MiniAppHttpError', async () => {
    await expect(throughInterceptor(502, '<html>oops</html>')).rejects.toMatchObject({
      name: 'MiniAppHttpError',
      code: 502,
      message: 'HTTP 502',
    } satisfies Partial<MiniAppHttpError>)
  })

  it('非 2xx 的 JSON 信封体仍会解析，错误码取后端业务码', async () => {
    await expect(throughInterceptor(400, '{"code":40000,"msg":"bad"}')).rejects.toMatchObject({
      name: 'MiniAppHttpError',
      code: 40000,
      message: 'bad',
    })
  })

  it('成功信封解包为业务 data，字符串体也解析', async () => {
    await expect(
      throughInterceptor(
        200,
        JSON.stringify({
          code: WalnutAdminConstAppResponseCode.SUCCESS,
          msg: 'ok',
          data: 42,
        }),
      ),
    ).resolves.toBe(42)
  })

  it('便捷方法把 url / method / data 原样交给 @walnut/http 实例', async () => {
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue(undefined)

    await httpClient.get({ url: '/system/locale/message/zh_CN' })
    await httpClient.post({ url: '/x', data: { a: 1 } })
    await httpClient.put({ url: '/y', data: { b: 2 } })
    await httpClient.delete({ url: '/z' })

    expect(requestSpy.mock.calls.map(([config]) => config)).toEqual([
      { url: '/system/locale/message/zh_CN', method: 'GET' },
      { url: '/x', method: 'POST', data: { a: 1 } },
      { url: '/y', method: 'PUT', data: { b: 2 } },
      { url: '/z', method: 'DELETE' },
    ])
  })
})

describe('迟到的 401 不清掉新会话（退出后快速重登 / signout 响应晚到）', () => {
  // Node 里没有 wx：setAuthSession 的空值写入会失败，store 用内存态兜底，
  // 正好让这些用例能控制「当前 token」而不需要 mock 微信全局。
  // 上一个 describe 的 `request` spy 会残留（isolate: false）：每个用例先恢复，
  // 否则「未调用 request」的断言会被前一个用例的调用记录污染。
  beforeEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
  })

  const expiredEnvelope = JSON.stringify({
    code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    msg: 'expired',
  })
  const accessTokenExpiredEnvelope = JSON.stringify({
    code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    msg: 'access token expired',
  })

  it('40102 携带旧 AT ⇒ 保留当前（更新的）会话', async () => {
    setAuthSession({ accessToken: 'new-token', sessionKey: '', userName: 'fresh' })

    await expect(
      throughInterceptor(401, expiredEnvelope, {
        headers: { Authorization: 'Bearer old-token' },
      }),
    ).rejects.toMatchObject({ name: 'MiniAppHttpError' })

    expect(getAccessToken()).toBe('new-token')
  })

  it('40102 携带当前 AT ⇒ 清会话（正常过期路径）', async () => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })

    await expect(
      throughInterceptor(401, expiredEnvelope, {
        headers: { Authorization: 'Bearer current-token' },
      }),
    ).rejects.toMatchObject({ name: 'MiniAppHttpError' })

    expect(getAccessToken()).toBe('')
  })

  it('无 Authorization 的迟到 401（本地登出后的 best-effort signout）⇒ 不清新会话', async () => {
    setAuthSession({ accessToken: 'new-token', sessionKey: '', userName: 'fresh' })

    await expect(
      throughInterceptor(
        401,
        JSON.stringify({
          code: WalnutAdminConstAppResponseCode.UNAUTHORIZED,
          msg: 'unauthorized',
        }),
        { headers: {} },
      ),
    ).rejects.toMatchObject({ name: 'MiniAppHttpError' })

    expect(getAccessToken()).toBe('new-token')
  })

  it('40101 携带旧 AT ⇒ 不刷新（迟到响应不能拿旧 AT 冲掉新会话）', async () => {
    setAuthSession({ accessToken: 'new-token', sessionKey: '', userName: 'fresh' })
    const postSpy = vi.spyOn(axiosInstance, 'post')
    const requestSpy = vi.spyOn(axiosInstance, 'request')

    await expect(
      throughInterceptor(401, accessTokenExpiredEnvelope, {
        url: '/x',
        headers: { Authorization: 'Bearer old-token' },
      }),
    ).rejects.toMatchObject({ name: 'MiniAppHttpError' })

    expect(postSpy).not.toHaveBeenCalled()
    expect(requestSpy).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('new-token')
  })

  it('40101 携带当前 AT ⇒ 刷新一次并用新 AT 重放请求', async () => {
    setAuthSession({ accessToken: 'expired-token', sessionKey: '', userName: 'me' })
    const postSpy = vi
      .spyOn(axiosInstance, 'post')
      .mockResolvedValue({ accessToken: 'refreshed-token' })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('replayed')

    await expect(
      throughInterceptor(401, accessTokenExpiredEnvelope, {
        url: '/x',
        headers: { Authorization: 'Bearer expired-token' },
      }),
    ).resolves.toBe('replayed')

    expect(postSpy).toHaveBeenCalledWith({ url: AuthRoutes.REFRESH })
    expect(requestSpy).toHaveBeenCalledWith(
      expect.objectContaining({ url: '/x', __authRetried: true }),
    )
    expect(getAccessToken()).toBe('refreshed-token')
  })

  it('刷新失败且 AT 未变 ⇒ 清会话（下一次进入被守卫拦到登录页）', async () => {
    setAuthSession({ accessToken: 'expired-token', sessionKey: '', userName: 'me' })
    vi.spyOn(axiosInstance, 'post').mockRejectedValue(new Error('refresh failed'))

    await expect(
      throughInterceptor(401, accessTokenExpiredEnvelope, {
        url: '/x',
        headers: { Authorization: 'Bearer expired-token' },
      }),
    ).rejects.toThrow('refresh failed')

    expect(getAccessToken()).toBe('')
  })
})
