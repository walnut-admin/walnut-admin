import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'

import { describe, expect, it, vi } from 'vitest'

import {
  cancelAdapter,
  removeAllCancel,
  removeCurrentPageRequests,
  removeLatestRequest,
} from './cancel'

interface TestData {
  code: number
}

function testConfig(overrides: Record<string, unknown> = {}): InternalAxiosRequestConfig {
  return {
    url: '/api/list',
    method: 'get',
    headers: {},
    _cancelOnRouteChange: true,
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

/**
 * 可中止的 fake adapter：监听 config.signal，abort 时用 signal.reason reject。
 * 这是 axios adapter 边界的替身，不 mock cancel 机制本身。
 */
function abortableAdapter() {
  const pending: Array<{
    config: InternalAxiosRequestConfig
    resolve: (value: AxiosResponse<TestData>) => void
    reject: (reason?: unknown) => void
  }> = []

  const adapter = vi.fn<AxiosAdapter>((config) => {
    const d = deferred<AxiosResponse<TestData>>()
    // cancelAdapter 写入的是真实 AbortSignal，但 axios 的 config 类型是更窄的 GenericAbortSignal
    const signal = config.signal as unknown as AbortSignal | undefined

    signal?.addEventListener('abort', () => d.reject(signal.reason))
    pending.push({ config, resolve: d.resolve, reject: d.reject })

    return d.promise
  })

  return { adapter, pending }
}

describe('cancelAdapter / cancel pool', () => {
  it('does not register requests without _cancelOnRouteChange', async () => {
    const { adapter, pending } = abortableAdapter()
    const cancel = cancelAdapter(adapter)

    const request = cancel(testConfig({ _cancelOnRouteChange: false }))
    expect(adapter).toHaveBeenCalledTimes(1)
    expect(pending[0]!.config.signal).toBeUndefined()

    removeAllCancel()
    expect(pending[0]!.config.signal).toBeUndefined()

    pending[0]!.resolve(responseOf(pending[0]!.config, { code: 0 }))
    await expect(request).resolves.toMatchObject({ data: { code: 0 } })
    // 清掉可能从别的用例漏进来的池条目
    removeAllCancel()
  })

  it('removeAllCancel aborts every pending request and clears the pool', async () => {
    const { adapter, pending } = abortableAdapter()
    const cancel = cancelAdapter(adapter)

    const first = cancel(testConfig({ url: '/api/a', _requestId: 'id-a' }))
    const second = cancel(testConfig({ url: '/api/b', _requestId: 'id-b' }))

    removeAllCancel()

    const results = await Promise.allSettled([first, second])
    expect(results.map((r) => (r.status === 'rejected' ? r.reason : r.status))).toEqual([
      'Remove all cancel requests',
      'Remove all cancel requests',
    ])
    expect(pending.map((p) => p.config.signal?.aborted)).toEqual([true, true])

    // 池已清空：再次调用不应报错
    expect(() => removeAllCancel()).not.toThrow()
  })

  it('removeLatestRequest aborts only the most recently registered request', async () => {
    const { adapter, pending } = abortableAdapter()
    const cancel = cancelAdapter(adapter)

    const first = cancel(testConfig({ url: '/api/a', _requestId: 'id-a' }))
    const second = cancel(testConfig({ url: '/api/b', _requestId: 'id-b' }))

    removeLatestRequest()

    await expect(second).rejects.toBe('Remove latest request')
    expect(pending[0]!.config.signal?.aborted).toBe(false)
    expect(pending[1]!.config.signal?.aborted).toBe(true)

    pending[0]!.resolve(responseOf(pending[0]!.config, { code: 0 }))
    await expect(first).resolves.toMatchObject({ data: { code: 0 } })

    expect(() => removeLatestRequest()).not.toThrow()
  })

  it('removeCurrentPageRequests aborts only the matching path', async () => {
    vi.stubGlobal('location', { pathname: '/page-a' })
    const { adapter, pending } = abortableAdapter()
    const cancel = cancelAdapter(adapter)

    const onPageA = cancel(testConfig({ url: '/api/a', _requestId: 'id-a' }))

    vi.stubGlobal('location', { pathname: '/page-b' })
    const onPageB = cancel(testConfig({ url: '/api/b', _requestId: 'id-b' }))

    removeCurrentPageRequests('/page-a')

    await expect(onPageA).rejects.toBe('Remove current page requests')
    expect(pending[0]!.config.signal?.aborted).toBe(true)
    expect(pending[1]!.config.signal?.aborted).toBe(false)

    // 未命中的请求还活着
    pending[1]!.resolve(responseOf(pending[1]!.config, { code: 0 }))
    await expect(onPageB).resolves.toMatchObject({ data: { code: 0 } })

    vi.unstubAllGlobals()
  })

  it('removes the request from the pool in finally on success', async () => {
    const { adapter, pending } = abortableAdapter()
    const cancel = cancelAdapter(adapter)

    const request = cancel(testConfig({ _requestId: 'id-a' }))
    pending[0]!.resolve(responseOf(pending[0]!.config, { code: 0 }))
    await request

    removeAllCancel()

    expect(pending[0]!.config.signal?.aborted).toBe(false)
  })

  it('removes the request from the pool in finally on failure', async () => {
    const { adapter, pending } = abortableAdapter()
    const cancel = cancelAdapter(adapter)

    const request = cancel(testConfig({ _requestId: 'id-a' }))
    pending[0]!.reject(new Error('network down'))
    await expect(request).rejects.toThrow('network down')

    removeAllCancel()

    expect(pending[0]!.config.signal?.aborted).toBe(false)
  })

  it('defaults the path to "/" when location is unavailable', async () => {
    vi.stubGlobal('location', undefined)
    const { adapter, pending } = abortableAdapter()
    const cancel = cancelAdapter(adapter)

    const request = cancel(testConfig({ _requestId: 'id-a' }))

    removeCurrentPageRequests('/')

    await expect(request).rejects.toBe('Remove current page requests')
    expect(pending[0]!.config.signal?.aborted).toBe(true)

    vi.unstubAllGlobals()
  })
})
