import type { MiniAppHttpError } from './http-client'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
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

function throughInterceptor(status: number, data: unknown) {
  const interceptor = miniappAxiosConfig.transformers.responseInterceptors
  if (!interceptor) throw new Error('response interceptor not configured')

  return interceptor({ status, data } as Parameters<ResponseInterceptor>[0])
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
