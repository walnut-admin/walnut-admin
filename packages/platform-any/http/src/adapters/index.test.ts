import { describe, expect, it, vi } from 'vitest'

import { Axios } from '../instance'
import { removeAllCancel } from './cancel'
import { composeAdapters } from './index'

interface TestData {
  code: number
  value?: string
}

function createClient(options?: Parameters<typeof composeAdapters>[0]) {
  return new Axios({
    originalConfig: {
      baseURL: 'http://walnut.test',
      adapter: composeAdapters(options),
    },
    transformers: {
      responseInterceptors: async (res) => res.data,
    },
  })
}

function stubFetch(body: () => TestData = () => ({ code: 0 })) {
  let counter = 0
  const fetchMock = vi.fn(async () => {
    counter += 1
    return new Response(JSON.stringify({ ...body(), value: `v${counter}` }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })

  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function businessSuccess(data: unknown) {
  const parsed = (typeof data === 'string' ? JSON.parse(data) : data) as TestData
  return parsed.code === 0
}

describe('composeAdapters', () => {
  it('passes plain requests straight through to the transport', async () => {
    const fetchMock = stubFetch()
    const client = createClient()

    await client.get({ url: '/api/a' })
    await client.get({ url: '/api/a' })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    vi.unstubAllGlobals()
  })

  it('defaults isBusinessSuccess to true, so a failure body is cached too', async () => {
    const fetchMock = stubFetch(() => ({ code: 50000 }))
    const client = createClient()

    await client.get({ url: '/api/a', _cache: true })
    await client.get({ url: '/api/a', _cache: true })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('injects the business predicate into cache: failure bodies are evicted', async () => {
    const fetchMock = stubFetch(() => ({ code: 50000 }))
    const client = createClient({ isBusinessSuccess: businessSuccess })

    await client.get({ url: '/api/a', _cache: true })
    await client.get({ url: '/api/a', _cache: true })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    vi.unstubAllGlobals()
  })

  it('injects the business predicate into cache: success bodies are kept', async () => {
    const fetchMock = stubFetch()
    const client = createClient({ isBusinessSuccess: businessSuccess })

    await client.get({ url: '/api/a', _cache: true })
    await client.get({ url: '/api/a', _cache: true })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('applies cache only to GET + _cache requests', async () => {
    const fetchMock = stubFetch()
    const client = createClient({ isBusinessSuccess: businessSuccess })

    await client.post({ url: '/api/a', _cache: true })
    await client.post({ url: '/api/a', _cache: true })
    await client.get({ url: '/api/a' })
    await client.get({ url: '/api/a' })

    expect(fetchMock).toHaveBeenCalledTimes(4)
    vi.unstubAllGlobals()
  })

  it('applies throttle only to GET + _throttle requests', async () => {
    const fetchMock = stubFetch()
    const client = createClient({ isBusinessSuccess: businessSuccess })

    await client.get({ url: '/api/a', _throttle: 1000 })
    await client.get({ url: '/api/a', _throttle: 1000 })
    await client.post({ url: '/api/b', _throttle: 1000 })
    await client.post({ url: '/api/b', _throttle: 1000 })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    vi.unstubAllGlobals()
  })

  it('runs cache before throttle (a cache hit short-circuits the throttle layer)', async () => {
    const fetchMock = stubFetch()
    const client = createClient({ isBusinessSuccess: businessSuccess })
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const config = { url: '/api/a', _cache: true, _throttle: 1000 }

    await client.get(config)
    await client.get(config)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledWith('Axios Cache', expect.stringContaining('HIT CACHE'))
    vi.unstubAllGlobals()
  })

  it('_cache_force_update does not bypass the inner throttle layer by itself', async () => {
    const fetchMock = stubFetch()
    const client = createClient({ isBusinessSuccess: businessSuccess })
    const config = { url: '/api/a', _cache: true, _throttle: 1000 }

    await client.get(config)
    await client.get({ ...config, _cache_force_update: true })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('routes cancellation through the id + cancel adapters', async () => {
    let capturedSignal: AbortSignal | undefined
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          // axios 1.21 的 fetch adapter 会把 signal 放进 new Request(url, { signal })，
          // 而不是第二个参数（第二个参数只透传 fetchOptions）。
          capturedSignal = _input instanceof Request ? _input.signal : (init?.signal ?? undefined)
          capturedSignal?.addEventListener('abort', () => reject(capturedSignal?.reason))
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const client = createClient({ isBusinessSuccess: businessSuccess })
    const request = client.get({ url: '/api/slow', _cancelOnRouteChange: true })

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    removeAllCancel()

    // 先收掉请求的 rejection，避免断言失败时留下 unhandled rejection
    await expect(request).rejects.toBeDefined()

    expect(capturedSignal?.aborted).toBe(true)
    expect(capturedSignal?.reason).toBeInstanceOf(Error)
    expect((capturedSignal?.reason as Error).message).toBe('Remove all cancel requests')

    vi.unstubAllGlobals()
  })
})
