import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'

import { AxiosError, CanceledError } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import { Axios } from './instance'

interface TestData {
  code: number
  value?: string
}

function responseOf(config: InternalAxiosRequestConfig, data: TestData): AxiosResponse<TestData> {
  return { data, status: 200, statusText: 'OK', headers: {}, config }
}

function successAdapter() {
  return vi.fn<AxiosAdapter>(async (config) => responseOf(config, { code: 0 }))
}

describe('axios instance', () => {
  it('injects the request transformer and lets it rewrite the config', async () => {
    const adapter = successAdapter()
    const requestInterceptors = vi.fn(async (config: InternalAxiosRequestConfig) => {
      config.headers.set('x-probe', 'yes')
      return config
    })

    const client = new Axios({
      originalConfig: { adapter },
      transformers: {
        requestInterceptors,
        responseInterceptors: async (res) => res.data,
      },
    })

    const result = await client.get<TestData>({ url: '/api/probe' })

    expect(requestInterceptors).toHaveBeenCalledTimes(1)
    expect(adapter).toHaveBeenCalledTimes(1)
    expect(adapter.mock.calls[0]![0].headers.get('x-probe')).toBe('yes')
    expect(result).toEqual({ code: 0 })
  })

  it('injects the response transformer and returns its value', async () => {
    const adapter = successAdapter()
    const responseInterceptors = vi.fn(async (res: AxiosResponse) => res.data)

    const client = new Axios({
      originalConfig: { adapter },
      transformers: { responseInterceptors },
    })

    const result = await client.request<TestData>({ url: '/api/probe' })

    expect(responseInterceptors).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ code: 0 })
  })

  it('sets the method for every convenience method', async () => {
    const adapter = successAdapter()
    const client = new Axios({
      originalConfig: { adapter },
      transformers: { responseInterceptors: async (res) => res.data },
    })

    await client.get({ url: '/api/probe' })
    await client.post({ url: '/api/probe' })
    await client.put({ url: '/api/probe' })
    await client.patch({ url: '/api/probe' })
    await client.delete({ url: '/api/probe' })

    expect(adapter.mock.calls.map(([config]) => config.method)).toEqual([
      'get',
      'post',
      'put',
      'patch',
      'delete',
    ])
  })

  it('lets the convenience method win over a conflicting method field', async () => {
    const adapter = successAdapter()
    const client = new Axios({
      originalConfig: { adapter },
      transformers: { responseInterceptors: async (res) => res.data },
    })

    await client.get({ url: '/api/probe', method: 'POST' })

    expect(adapter.mock.calls[0]![0].method).toBe('get')
  })

  it('propagates adapter errors unchanged when no catch transformer is given', async () => {
    const error = new AxiosError('boom', 'ERR_BAD_RESPONSE')
    const adapter = vi.fn<AxiosAdapter>().mockRejectedValue(error)
    const client = new Axios({
      originalConfig: { adapter },
      transformers: { responseInterceptors: async (res) => res.data },
    })

    await expect(client.request({ url: '/api/probe' })).rejects.toBe(error)
  })

  it('invokes the response catch transformer and propagates its rejection', async () => {
    const error = new AxiosError('boom', 'ERR_BAD_RESPONSE')
    const adapter = vi.fn<AxiosAdapter>().mockRejectedValue(error)
    const responseInterceptorsCatch = vi.fn((err: AxiosError) => Promise.reject(err))

    const client = new Axios({
      originalConfig: { adapter },
      transformers: {
        responseInterceptors: async (res) => res.data,
        responseInterceptorsCatch,
      },
    })

    await expect(client.request({ url: '/api/probe' })).rejects.toBe(error)
    expect(responseInterceptorsCatch).toHaveBeenCalledTimes(1)
    expect(responseInterceptorsCatch).toHaveBeenCalledWith(error)
  })

  it('propagates errors thrown by the response transformer', async () => {
    const adapter = successAdapter()
    const client = new Axios({
      originalConfig: { adapter },
      transformers: {
        responseInterceptors: async () => {
          throw new Error('transform failed')
        },
      },
    })

    await expect(client.request({ url: '/api/probe' })).rejects.toThrow('transform failed')
  })

  it('propagates request transformer errors without calling the adapter', async () => {
    const adapter = successAdapter()
    const responseInterceptorsCatch = vi.fn((err: AxiosError) => Promise.reject(err))
    const client = new Axios({
      originalConfig: { adapter },
      transformers: {
        requestInterceptors: async () => {
          throw new Error('request transform failed')
        },
        responseInterceptorsCatch,
      },
    })

    await expect(client.request({ url: '/api/probe' })).rejects.toThrow('request transform failed')
    expect(adapter).not.toHaveBeenCalled()
    // 当前接线：请求拦截器抛出的错误由响应侧 catch 接住（requestInterceptorsCatch 不参与）
    expect(responseInterceptorsCatch).toHaveBeenCalledTimes(1)
  })

  it('delegates isCancel to axios', () => {
    const adapter = successAdapter()
    const client = new Axios({ originalConfig: { adapter }, transformers: {} })

    expect(client.isCancel(new CanceledError())).toBe(true)
    expect(client.isCancel(new AxiosError('not a cancel'))).toBe(false)
  })

  it('keeps precise generic return types (compile-time probe)', () => {
    // 函数体不会被调用；返回类型与泛型不一致时 types:check 直接失败。
    function typeProbe(client: Axios) {
      const got: Promise<string> = client.get<string>({ url: '/x' })
      const posted: Promise<number> = client.post<number>({ url: '/x' })
      const requested: Promise<{ ok: boolean }> = client.request<{ ok: boolean }>({ url: '/x' })
      const deleted: Promise<void> = client.delete<void>({ url: '/x' })
      return [got, posted, requested, deleted]
    }

    expect(typeProbe).toBeTypeOf('function')
  })
})
