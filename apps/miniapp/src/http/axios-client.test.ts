import { describe, expect, it, vi } from 'vitest'
import { axiosRequest } from './axios-client'

/**
 * axios 传输层的**接缝测试**：这里 `vi.mock('axios')` 掉真实 axios（测试不加载它的
 * 适配器链），只验证两件事：
 *   1. 实例配置了 `validateStatus: () => true` —— 非 2xx 不会被 axios 转成 AxiosError；
 *   2. 非 2xx 响应确实被映射为 `HttpResponseLike.statusCode`，错误码判定留给
 *      `http-client.ts` 的纯逻辑层（含字符串信封体解析）。
 */
interface AxiosInstanceConfigLike {
  baseURL?: string
  validateStatus?: (status: number) => boolean
}

const { createMock, createdConfigs, requestMock } = vi.hoisted(() => {
  // `restoreMocks: true` 会在每条用例前清掉 mock 的调用记录，而 `axios.create` 只在
  // `axios-client.ts` 被导入时调用一次。因此把配置在工厂里抄一份，不依赖 mock.calls。
  const createdConfigs: AxiosInstanceConfigLike[] = []
  const requestMock = vi.fn()
  const createMock = vi.fn((config: AxiosInstanceConfigLike) => {
    createdConfigs.push(config)
    return { request: requestMock }
  })

  return { createMock, createdConfigs, requestMock }
})

vi.mock('axios', () => ({
  default: { create: createMock },
}))

describe('axios-client（传输层）', () => {
  it('axios 实例把所有状态码都放行给纯逻辑层', () => {
    expect(createdConfigs).toHaveLength(1)

    const config = createdConfigs[0]

    expect(config?.baseURL).toBe(import.meta.env.VITE_MINIAPP_API_BASE_URL)
    expect(config?.validateStatus?.(200)).toBe(true)
    expect(config?.validateStatus?.(404)).toBe(true)
    expect(config?.validateStatus?.(502)).toBe(true)
  })

  it('非 2xx 响应被包装成 HttpResponseLike.statusCode，而不是抛 AxiosError', async () => {
    requestMock.mockResolvedValue({
      status: 502,
      data: '<html>oops</html>',
      headers: {},
    })

    const response = await axiosRequest({ url: '/system/locale/message/zh_CN', method: 'GET' })

    expect(response.statusCode).toBe(502)
    expect(response.data).toBe('<html>oops</html>')
    expect(response.header).toBeUndefined()
    expect(requestMock).toHaveBeenCalledWith({
      url: '/system/locale/message/zh_CN',
      method: 'GET',
    })
  })

  it('非 2xx 的 JSON 信封体仍会解析，错误码判定留给纯逻辑层', async () => {
    requestMock.mockResolvedValue({
      status: 400,
      data: '{"code":40000,"msg":"bad"}',
      headers: { 'content-type': 'application/json' },
    })

    const response = await axiosRequest({ url: '/x', method: 'POST', data: { a: 1 } })

    expect(response.statusCode).toBe(400)
    expect(response.data).toEqual({ code: 40000, msg: 'bad' })
    expect(response.header).toEqual({ 'content-type': 'application/json' })
  })
})
