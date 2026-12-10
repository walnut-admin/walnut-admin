import type { AxiosRequestConfig } from 'axios'

import { describe, expect, it, vi } from 'vitest'

import { composeAdapters } from './adapters/index'
import { Axios } from './instance'
import { replayWithoutDedup } from './replay'

interface TestData {
  code: number
  value?: string
}

describe('replayWithoutDedup', () => {
  it('forwards the config with _cache_force_update and _throttle disabled', async () => {
    const request = vi.fn(async () => 'ok')
    const client = { request } as unknown as Axios
    const config: AxiosRequestConfig = {
      url: '/api/list',
      method: 'get',
      params: { page: 1 },
      _cache: true,
      _throttle: 500,
    }

    const result = await replayWithoutDedup(client, config)

    expect(result).toBe('ok')
    expect(request).toHaveBeenCalledWith({
      url: '/api/list',
      method: 'get',
      params: { page: 1 },
      _cache: true,
      _cache_force_update: true,
      _throttle: 0,
    })
  })

  it('does not mutate the caller config', async () => {
    const request = vi.fn(async () => undefined)
    const client = { request } as unknown as Axios
    const config: AxiosRequestConfig = { url: '/api/list', _throttle: 500 }

    await replayWithoutDedup(client, config)

    expect(config._cache_force_update).toBeUndefined()
    expect(config._throttle).toBe(500)
  })

  it('overrides pre-existing replay switches instead of stacking them', async () => {
    const request = vi.fn(async () => undefined)
    const client = { request } as unknown as Axios

    await replayWithoutDedup(client, {
      url: '/api/list',
      _cache_force_update: false,
      _throttle: 1000,
    })

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ _cache_force_update: true, _throttle: 0 }),
    )
  })

  it('keeps every other config field (headers, mechanism flags, body)', async () => {
    const request = vi.fn(async () => undefined)
    const client = { request } as unknown as Axios

    await replayWithoutDedup(client, {
      url: '/api/list',
      method: 'post',
      data: { id: 1 },
      headers: { authorization: 'Bearer token' },
      _encrypted: false,
      _cancelOnRouteChange: true,
    })

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'post',
        data: { id: 1 },
        headers: { authorization: 'Bearer token' },
        _encrypted: false,
        _cancelOnRouteChange: true,
      }),
    )
  })

  describe('full adapter chain', () => {
    function createClient() {
      return new Axios({
        originalConfig: {
          baseURL: 'http://walnut.test',
          adapter: composeAdapters({
            cacheTTLSeconds: 60,
            // fetch adapter 交出的 data 是未过 transformResponse 的字符串（与 admin 的真实判据一致）
            isBusinessSuccess: (data) => {
              const parsed = (typeof data === 'string' ? JSON.parse(data) : data) as TestData
              return parsed.code === 0
            },
          }),
        },
        transformers: {
          responseInterceptors: async (res) => res.data,
        },
      })
    }

    function stubFetch() {
      let counter = 0
      const fetchMock = vi.fn(async (input: Request | URL | string) => {
        counter += 1
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const value = `v${counter}:${url}`

        return new Response(JSON.stringify({ code: 0, value }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      })

      vi.stubGlobal('fetch', fetchMock)
      return fetchMock
    }

    it('bypasses both cache and throttle and overwrites the cached response', async () => {
      const fetchMock = stubFetch()
      const client = createClient()
      const config: AxiosRequestConfig = {
        url: '/api/replay',
        method: 'get',
        _cache: true,
        _throttle: 1000,
      }

      const first = await client.get<TestData>(config)
      expect(first.value).toContain('v1')

      // 普通重复请求命中缓存
      await client.get<TestData>(config)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      const replayed = await replayWithoutDedup<TestData>(client, config)
      expect(replayed.value).toContain('v2')
      expect(fetchMock).toHaveBeenCalledTimes(2)

      // 重放结果已覆写缓存占位
      const after = await client.get<TestData>(config)
      expect(after.value).toContain('v2')
      expect(fetchMock).toHaveBeenCalledTimes(2)

      vi.unstubAllGlobals()
    })

    it('proves force-update alone is not enough: throttle still replays the old promise', async () => {
      const fetchMock = stubFetch()
      const client = createClient()
      const config: AxiosRequestConfig = {
        url: '/api/replay',
        method: 'get',
        _cache: true,
        _throttle: 1000,
      }

      const first = await client.get<TestData>(config)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // 只设 _cache_force_update：cache 让路，但 throttle 还在窗口内，仍复用旧 promise
      const forceOnly = await client.get<TestData>({ ...config, _cache_force_update: true })

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(forceOnly).toEqual(first)

      vi.unstubAllGlobals()
    })
  })
})
