import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios'

import { describe, expect, it, vi } from 'vitest'

import { idAdapter } from './id'

function testConfig(overrides: Record<string, unknown> = {}): InternalAxiosRequestConfig {
  return {
    url: '/api/list',
    method: 'get',
    headers: {},
    ...overrides,
  } as InternalAxiosRequestConfig
}

describe('idAdapter', () => {
  it('assigns a 16-char request id before calling the inner adapter', async () => {
    let seen: string | undefined
    const adapter = vi.fn<AxiosAdapter>(async (config) => {
      seen = config._requestId
      return { data: null, status: 200, statusText: 'OK', headers: {}, config }
    })

    const wrapped = idAdapter(adapter)
    await wrapped(testConfig())

    expect(seen).toBeTypeOf('string')
    expect(seen).toHaveLength(16)
  })

  it('generates a unique id per request', async () => {
    const ids: string[] = []
    const adapter = vi.fn<AxiosAdapter>(async (config) => {
      ids.push(config._requestId!)
      return { data: null, status: 200, statusText: 'OK', headers: {}, config }
    })

    const wrapped = idAdapter(adapter)
    await Promise.all(Array.from({ length: 50 }, () => wrapped(testConfig())))

    expect(new Set(ids).size).toBe(50)
  })

  it('overwrites an id carried by a replayed config', async () => {
    let seen: string | undefined
    const adapter = vi.fn<AxiosAdapter>(async (config) => {
      seen = config._requestId
      return { data: null, status: 200, statusText: 'OK', headers: {}, config }
    })

    const wrapped = idAdapter(adapter)
    await wrapped(testConfig({ _requestId: 'old-request-id' }))

    expect(seen).toBeTruthy()
    expect(seen).not.toBe('old-request-id')
  })

  it('passes the same config object through and returns the inner response', async () => {
    const config = testConfig()
    const expected = { data: { code: 0 }, status: 200, statusText: 'OK', headers: {}, config }
    const adapter = vi.fn<AxiosAdapter>(async () => expected)

    const wrapped = idAdapter(adapter)
    const result = await wrapped(config)

    expect(adapter).toHaveBeenCalledWith(config)
    expect(result).toBe(expected)
  })
})
