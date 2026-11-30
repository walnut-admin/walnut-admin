import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'

import { describe, expect, it, vi } from 'vitest'

import { createThrottleAdapter } from './throttle'

interface TestData {
  code: number
  value?: string
}

function testConfig(overrides: Record<string, unknown> = {}): InternalAxiosRequestConfig {
  return {
    url: '/api/list',
    method: 'get',
    headers: {},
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

function successAdapter(value?: string) {
  return vi.fn<AxiosAdapter>(async (config) => responseOf(config, { code: 0, value }))
}

describe('createThrottleAdapter', () => {
  it('reuses the in-flight promise for concurrent GET requests inside the window', async () => {
    const pending = deferred<AxiosResponse<TestData>>()
    const adapter = vi.fn<AxiosAdapter>(() => pending.promise)
    const throttle = createThrottleAdapter(60, () => true)(adapter)

    const first = throttle(testConfig({ _throttle: 500 }))
    const second = throttle(testConfig({ _throttle: 500 }))

    expect(adapter).toHaveBeenCalledTimes(1)

    pending.resolve(responseOf(testConfig(), { code: 0 }))
    const [a, b] = await Promise.all([first, second])

    expect(a).toBe(b)
    expect(adapter).toHaveBeenCalledTimes(1)
  })

  it('reuses a resolved response inside the window', async () => {
    vi.useFakeTimers()
    try {
      const adapter = successAdapter()
      const throttle = createThrottleAdapter(60, () => true)(adapter)
      const config = testConfig({ _throttle: 100 })

      const first = await throttle(config)

      vi.advanceTimersByTime(100)
      const second = await throttle(config)

      expect(adapter).toHaveBeenCalledTimes(1)
      expect(second).toBe(first)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets a new request through after the window expires', async () => {
    vi.useFakeTimers()
    try {
      const adapter = successAdapter()
      const throttle = createThrottleAdapter(60, () => true)(adapter)
      const config = testConfig({ _throttle: 100 })

      await throttle(config)
      vi.advanceTimersByTime(101)
      await throttle(config)

      expect(adapter).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not throttle non-GET requests', async () => {
    const adapter = successAdapter()
    const throttle = createThrottleAdapter(60, () => true)(adapter)
    const config = testConfig({ method: 'post', _throttle: 500 })

    await throttle(config)
    await throttle(config)

    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('does not throttle when _throttle is absent', async () => {
    const adapter = successAdapter()
    const throttle = createThrottleAdapter(60, () => true)(adapter)

    await throttle(testConfig())
    await throttle(testConfig())

    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('does not throttle when _throttle is 0 (the replay switch)', async () => {
    const adapter = successAdapter()
    const throttle = createThrottleAdapter(60, () => true)(adapter)
    const config = testConfig({ _throttle: 0 })

    await throttle(config)
    await throttle(config)

    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('uses the sorted params as part of the throttle key', async () => {
    vi.useFakeTimers()
    try {
      const adapter = successAdapter()
      const throttle = createThrottleAdapter(60, () => true)(adapter)

      await throttle(testConfig({ _throttle: 500, params: { b: 2, a: 1 } }))
      await throttle(testConfig({ _throttle: 500, params: { a: 1, b: 2 } }))

      expect(adapter).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not record a business-failure response (injected predicate is false)', async () => {
    const adapter = successAdapter('bad')
    adapter.mockImplementation(async (config) => responseOf(config, { code: 40101 }))
    const isBusinessSuccess = vi.fn((data: unknown) => (data as TestData).code === 0)
    const throttle = createThrottleAdapter(60, isBusinessSuccess)(adapter)
    const config = testConfig({ _throttle: 500 })

    await throttle(config)
    await throttle(config)

    expect(adapter).toHaveBeenCalledTimes(2)
    expect(isBusinessSuccess).toHaveBeenCalledTimes(2)
  })

  it('records a business-success response (injected predicate is true)', async () => {
    vi.useFakeTimers()
    try {
      const adapter = successAdapter()
      const isBusinessSuccess = vi.fn((data: unknown) => (data as TestData).code === 0)
      const throttle = createThrottleAdapter(60, isBusinessSuccess)(adapter)
      const config = testConfig({ _throttle: 500 })

      await throttle(config)
      await throttle(config)

      expect(adapter).toHaveBeenCalledTimes(1)
      expect(isBusinessSuccess).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not record after the adapter rejects, and allows a retry', async () => {
    const adapter = vi
      .fn<AxiosAdapter>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(responseOf(testConfig(), { code: 0 }))
    const throttle = createThrottleAdapter(60, () => true)(adapter)
    const config = testConfig({ _throttle: 500 })

    await expect(throttle(config)).rejects.toThrow('boom')
    await expect(throttle(config)).resolves.toMatchObject({ data: { code: 0 } })
    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('extends the window from the response time on success', async () => {
    vi.useFakeTimers()
    try {
      const pending = deferred<AxiosResponse<TestData>>()
      const adapter = vi.fn<AxiosAdapter>(() => pending.promise)
      const throttle = createThrottleAdapter(60, () => true)(adapter)
      const config = testConfig({ _throttle: 100 })

      const first = throttle(config)
      vi.advanceTimersByTime(80)
      pending.resolve(responseOf(testConfig(), { code: 0 }))
      await first

      // 记录时间戳在响应到达时刷新：t=80 起再算 100ms
      vi.advanceTimersByTime(100)
      await throttle(config)
      expect(adapter).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(1)
      await throttle(config)
      expect(adapter).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a stale in-flight business failure cannot evict a newer record', async () => {
    vi.useFakeTimers()
    try {
      const oldPending = deferred<AxiosResponse<TestData>>()
      const newPending = deferred<AxiosResponse<TestData>>()
      const adapter = vi
        .fn<AxiosAdapter>()
        .mockImplementationOnce(() => oldPending.promise)
        .mockImplementationOnce(() => newPending.promise)
      const throttle = createThrottleAdapter(60, (data) => (data as TestData).code === 0)(adapter)
      const config = testConfig({ _throttle: 100 })

      const oldRequest = throttle(config)
      vi.advanceTimersByTime(101)
      const newRequest = throttle(config)

      expect(adapter).toHaveBeenCalledTimes(2)

      newPending.resolve(responseOf(config, { code: 0, value: 'new' }))
      await newRequest

      // 旧请求晚到的业务失败不能删掉新请求的记录
      oldPending.resolve(responseOf(config, { code: 40101 }))
      await oldRequest

      const after = await throttle(config)
      expect(adapter).toHaveBeenCalledTimes(2)
      expect(after.data.value).toBe('new')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a stale in-flight success cannot overwrite a newer record', async () => {
    vi.useFakeTimers()
    try {
      const oldPending = deferred<AxiosResponse<TestData>>()
      const newPending = deferred<AxiosResponse<TestData>>()
      const adapter = vi
        .fn<AxiosAdapter>()
        .mockImplementationOnce(() => oldPending.promise)
        .mockImplementationOnce(() => newPending.promise)
      const throttle = createThrottleAdapter(60, () => true)(adapter)
      const config = testConfig({ _throttle: 100 })

      const oldRequest = throttle(config)
      vi.advanceTimersByTime(101)
      const newRequest = throttle(config)

      newPending.resolve(responseOf(config, { code: 0, value: 'new' }))
      await newRequest

      oldPending.resolve(responseOf(config, { code: 0, value: 'old' }))
      await oldRequest

      const after = await throttle(config)
      expect(adapter).toHaveBeenCalledTimes(2)
      expect(after.data.value).toBe('new')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a stale in-flight rejection cannot evict a newer record', async () => {
    vi.useFakeTimers()
    try {
      const oldPending = deferred<AxiosResponse<TestData>>()
      const newPending = deferred<AxiosResponse<TestData>>()
      const adapter = vi
        .fn<AxiosAdapter>()
        .mockImplementationOnce(() => oldPending.promise)
        .mockImplementationOnce(() => newPending.promise)
      const throttle = createThrottleAdapter(60, () => true)(adapter)
      const config = testConfig({ _throttle: 100 })

      const oldRequest = throttle(config)
      vi.advanceTimersByTime(101)
      const newRequest = throttle(config)

      newPending.resolve(responseOf(config, { code: 0, value: 'new' }))
      await newRequest

      oldPending.reject(new Error('stale boom'))
      await expect(oldRequest).rejects.toThrow('stale boom')

      const after = await throttle(config)
      expect(adapter).toHaveBeenCalledTimes(2)
      expect(after.data.value).toBe('new')
    } finally {
      vi.useRealTimers()
    }
  })
})
