import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'

import { describe, expect, it, vi } from 'vitest'

import { createCacheAdapter } from './cache'

interface TestData {
  code: number
  value?: string
}

function testConfig(overrides: Record<string, unknown> = {}): InternalAxiosRequestConfig {
  return {
    url: '/api/list',
    method: 'get',
    headers: {},
    _cache: true,
    ...overrides,
  } as InternalAxiosRequestConfig
}

function responseOf(config: InternalAxiosRequestConfig, data: TestData): AxiosResponse<TestData> {
  return { data, status: 200, statusText: 'OK', headers: {}, config }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })

  return { promise, resolve, reject }
}

function successAdapter(data: () => TestData = () => ({ code: 0 })) {
  return vi.fn<AxiosAdapter>(async (config) => responseOf(config, data()))
}

describe('createCacheAdapter', () => {
  it('does not cache non-GET requests even when _cache is set', async () => {
    const adapter = successAdapter()
    const cache = createCacheAdapter(60, () => true)(adapter)
    const config = testConfig({ method: 'post', _cache: true })

    await cache(config)
    await cache(config)

    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('does not cache GET requests without _cache', async () => {
    const adapter = successAdapter()
    const cache = createCacheAdapter(60, () => true)(adapter)
    const config = testConfig({ _cache: false })

    await cache(config)
    await cache(config)

    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('reuses the in-flight promise for concurrent GET requests with _cache', async () => {
    const pending = deferred<AxiosResponse<TestData>>()
    const adapter = vi.fn<AxiosAdapter>(() => pending.promise)
    const cache = createCacheAdapter(60, () => true)(adapter)

    const first = cache(testConfig())
    const second = cache(testConfig())

    expect(adapter).toHaveBeenCalledTimes(1)

    pending.resolve(responseOf(testConfig(), { code: 0 }))
    const [a, b] = await Promise.all([first, second])

    expect(a).toBe(b)
    expect(a.data).toEqual({ code: 0 })
    expect(adapter).toHaveBeenCalledTimes(1)
  })

  it('serves a resolved response from cache', async () => {
    const adapter = successAdapter()
    const cache = createCacheAdapter(60, () => true)(adapter)

    const first = await cache(testConfig())
    const second = await cache(testConfig())

    expect(adapter).toHaveBeenCalledTimes(1)
    expect(second).toBe(first)
  })

  it('uses the sorted params as part of the cache key', async () => {
    const adapter = successAdapter()
    const cache = createCacheAdapter(60, () => true)(adapter)

    await cache(testConfig({ params: { b: 2, a: 1 } }))
    await cache(testConfig({ params: { a: 1, b: 2 } }))

    expect(adapter).toHaveBeenCalledTimes(1)
  })

  it('does not collide different params', async () => {
    const adapter = successAdapter()
    const cache = createCacheAdapter(60, () => true)(adapter)

    await cache(testConfig({ params: { page: 1 } }))
    await cache(testConfig({ params: { page: 2 } }))

    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('does not cache a business-failure response (injected predicate is false)', async () => {
    const adapter = successAdapter(() => ({ code: 40000 }))
    const isBusinessSuccess = vi.fn((data: unknown) => (data as TestData).code === 0)
    const cache = createCacheAdapter(60, isBusinessSuccess)(adapter)

    const first = await cache(testConfig())
    const second = await cache(testConfig())

    expect(first.data).toEqual({ code: 40000 })
    expect(second).not.toBe(first)
    expect(adapter).toHaveBeenCalledTimes(2)
    expect(isBusinessSuccess).toHaveBeenCalledTimes(2)
  })

  it('keeps a business-success response in cache (injected predicate is true)', async () => {
    const adapter = successAdapter()
    const isBusinessSuccess = vi.fn((data: unknown) => (data as TestData).code === 0)
    const cache = createCacheAdapter(60, isBusinessSuccess)(adapter)

    const first = await cache(testConfig())
    const second = await cache(testConfig())

    expect(second).toBe(first)
    expect(adapter).toHaveBeenCalledTimes(1)
    expect(isBusinessSuccess).toHaveBeenCalledTimes(1)
  })

  it('does not cache after the adapter rejects, and allows a retry', async () => {
    const adapter = vi
      .fn<AxiosAdapter>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(responseOf(testConfig(), { code: 0 }))
    const cache = createCacheAdapter(60, () => true)(adapter)

    await expect(cache(testConfig())).rejects.toThrow('boom')
    await expect(cache(testConfig())).resolves.toMatchObject({ data: { code: 0 } })
    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('_cache_force_update bypasses an existing entry and replaces it', async () => {
    const adapter = vi
      .fn<AxiosAdapter>()
      .mockResolvedValueOnce(responseOf(testConfig(), { code: 0, value: 'first' }))
      .mockResolvedValueOnce(responseOf(testConfig(), { code: 0, value: 'second' }))
    const cache = createCacheAdapter(60, () => true)(adapter)

    await cache(testConfig())
    await cache(testConfig({ _cache_force_update: true }))
    const third = await cache(testConfig())

    expect(adapter).toHaveBeenCalledTimes(2)
    expect(third.data.value).toBe('second')
  })

  it('_cache_force_update replaces an in-flight placeholder', async () => {
    const oldPending = deferred<AxiosResponse<TestData>>()
    const forcedPending = deferred<AxiosResponse<TestData>>()
    const adapter = vi
      .fn<AxiosAdapter>()
      .mockImplementationOnce(() => oldPending.promise)
      .mockImplementationOnce(() => forcedPending.promise)
    const cache = createCacheAdapter(60, () => true)(adapter)

    const oldRequest = cache(testConfig())
    const forcedRequest = cache(testConfig({ _cache_force_update: true }))

    expect(adapter).toHaveBeenCalledTimes(2)

    forcedPending.resolve(responseOf(testConfig(), { code: 0, value: 'forced' }))
    await forcedRequest

    const after = await cache(testConfig())
    expect(adapter).toHaveBeenCalledTimes(2)
    expect(after.data.value).toBe('forced')

    oldPending.resolve(responseOf(testConfig(), { code: 0, value: 'old' }))
    await oldRequest
  })

  it('a stale in-flight business failure cannot evict a newer forced entry', async () => {
    const oldPending = deferred<AxiosResponse<TestData>>()
    const forcedPending = deferred<AxiosResponse<TestData>>()
    const adapter = vi
      .fn<AxiosAdapter>()
      .mockImplementationOnce(() => oldPending.promise)
      .mockImplementationOnce(() => forcedPending.promise)
    const cache = createCacheAdapter(60, (data) => (data as TestData).code === 0)(adapter)

    const oldRequest = cache(testConfig())
    const forcedRequest = cache(testConfig({ _cache_force_update: true }))

    forcedPending.resolve(responseOf(testConfig(), { code: 0, value: 'forced' }))
    await forcedRequest

    // 旧请求晚到：业务失败 → 旧实现会无条件 delete(index)，把 forced 的占位删掉
    oldPending.resolve(responseOf(testConfig(), { code: 40605 }))
    await oldRequest

    const after = await cache(testConfig())

    expect(adapter).toHaveBeenCalledTimes(2)
    expect(after.data.value).toBe('forced')
  })

  it('a stale in-flight rejection cannot evict a newer forced entry', async () => {
    const oldPending = deferred<AxiosResponse<TestData>>()
    const forcedPending = deferred<AxiosResponse<TestData>>()
    const adapter = vi
      .fn<AxiosAdapter>()
      .mockImplementationOnce(() => oldPending.promise)
      .mockImplementationOnce(() => forcedPending.promise)
    const cache = createCacheAdapter(60, () => true)(adapter)

    const oldRequest = cache(testConfig())
    const forcedRequest = cache(testConfig({ _cache_force_update: true }))

    forcedPending.resolve(responseOf(testConfig(), { code: 0, value: 'forced' }))
    await forcedRequest

    oldPending.reject(new Error('stale boom'))
    await expect(oldRequest).rejects.toThrow('stale boom')

    const after = await cache(testConfig())

    expect(adapter).toHaveBeenCalledTimes(2)
    expect(after.data.value).toBe('forced')
  })

  it('expires the entry after the TTL', async () => {
    // lru-cache 的 perf 在模块求值时捕获 performance 对象，vi.useFakeTimers 换不掉它；
    // 这里用真实定时器 + 短 TTL（判据是「等过 TTL 后必须重新请求」）。
    const adapter = successAdapter()
    const cache = createCacheAdapter(0.05, () => true)(adapter)

    await cache(testConfig())
    await new Promise((resolve) => setTimeout(resolve, 80))
    await cache(testConfig())

    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('does not refresh the TTL on a cache hit', async () => {
    const adapter = successAdapter()
    const cache = createCacheAdapter(0.5, () => true)(adapter)

    await cache(testConfig())

    await new Promise((resolve) => setTimeout(resolve, 200))
    await cache(testConfig())
    expect(adapter).toHaveBeenCalledTimes(1)

    // 命中不续期：从插入起算 500ms 后仍然过期
    await new Promise((resolve) => setTimeout(resolve, 400))
    await cache(testConfig())
    expect(adapter).toHaveBeenCalledTimes(2)
  })
})
