import type { CapRawRequest } from './cap'
import { SecurityRoutes } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { CapSolveError, configureCapRawRequest, createCapClient } from './cap'

const CHALLENGE = {
  challenge: { c: 2, s: 8, d: 2 },
  token: 'server-token',
  expires: 1,
}

function createRawRequest(
  handler: (url: string, data?: unknown) => { status: number; data: unknown },
): { request: CapRawRequest; calls: Array<{ url: string; data?: unknown }> } {
  const calls: Array<{ url: string; data?: unknown }> = []
  return {
    calls,
    request: vi.fn(async (config) => {
      calls.push({ url: config.url, data: config.data })
      return handler(config.url, config.data)
    }),
  }
}

describe('createCapClient（标准 CAP challenge/solve/redeem）', () => {
  it('challenge → wasm solver → redeem，token 只存内存', async () => {
    const solvePow = vi.fn(async () => [11, 22])
    const { request, calls } = createRawRequest((url) =>
      url === SecurityRoutes.CAP_CHALLENGE
        ? { status: 200, data: CHALLENGE }
        : { status: 200, data: { success: true, token: 'signed:vertoken', expires: 1 } },
    )
    const client = createCapClient({ rawRequest: request, solvePow })
    expect(client.getToken()).toBeNull()

    await expect(client.solve()).resolves.toBe('signed:vertoken')
    expect(client.getToken()).toBe('signed:vertoken')
    expect(solvePow).toHaveBeenCalledWith(CHALLENGE.challenge, 'server-token')
    expect(calls).toEqual([
      { url: SecurityRoutes.CAP_CHALLENGE, data: undefined },
      {
        url: SecurityRoutes.CAP_REDEEM,
        data: { token: 'server-token', solutions: [11, 22] },
      },
    ])
  })

  it('并发 solve 单飞：只打一次 challenge / redeem', async () => {
    let release!: (value: number[]) => void
    const gate = new Promise<number[]>((resolve) => {
      release = resolve
    })
    const solvePow = vi.fn(() => gate)
    const { request } = createRawRequest((url) =>
      url === SecurityRoutes.CAP_CHALLENGE
        ? { status: 200, data: CHALLENGE }
        : { status: 200, data: { success: true, token: 'single:flight' } },
    )
    const client = createCapClient({ rawRequest: request, solvePow })

    const first = client.solve()
    const second = client.solve()
    release([1, 2])
    await expect(Promise.all([first, second])).resolves.toEqual(['single:flight', 'single:flight'])
    expect(solvePow).toHaveBeenCalledTimes(1)
  })

  it('invalidate 只清匹配的旧 token，不误清并发换到的新 token', async () => {
    const { request } = createRawRequest((url) =>
      url === SecurityRoutes.CAP_CHALLENGE
        ? { status: 200, data: CHALLENGE }
        : { status: 200, data: { success: true, token: 'new:token' } },
    )
    const client = createCapClient({ rawRequest: request, solvePow: async () => [1, 2] })
    await client.solve()

    client.invalidate('other:token')
    expect(client.getToken()).toBe('new:token')
    client.invalidate('new:token')
    expect(client.getToken()).toBeNull()
  })

  it('失败（HTTP / 畸形 / redeem 拒绝 / solver 抛错）不写 token 且允许下次重试', async () => {
    let stage = 0
    const { request } = createRawRequest((url) => {
      if (url === SecurityRoutes.CAP_REDEEM) {
        return { status: 200, data: { success: false, message: 'nope' } }
      }
      return stage === 0 ? { status: 500, data: null } : { status: 200, data: CHALLENGE }
    })
    const client = createCapClient({ rawRequest: request, solvePow: async () => [1, 2] })

    await expect(client.solve()).rejects.toMatchObject({ code: 'CAP_UNAVAILABLE' })
    expect(client.getToken()).toBeNull()

    stage = 1
    await expect(client.solve()).rejects.toMatchObject({ code: 'CAP_REJECTED' })
    expect(client.getToken()).toBeNull()

    const malformed = createCapClient({
      rawRequest: async () => ({ status: 200, data: { challenge: null, token: 'x' } }),
      solvePow: async () => [1],
    })
    await expect(malformed.solve()).rejects.toMatchObject({ code: 'CAP_MALFORMED' })

    const solverFails = createCapClient({
      rawRequest: async () => ({ status: 200, data: CHALLENGE }),
      solvePow: async () => {
        throw new Error('wasm broken')
      },
    })
    await expect(solverFails.solve()).rejects.toMatchObject({
      code: 'CAP_UNAVAILABLE',
      message: 'wasm broken',
    })
    expect(new CapSolveError('CAP_MALFORMED', 'x')).toBeInstanceOf(Error)
  })

  it('configureCapRawRequest 注入默认 raw 通道（axios-client 接线点）', async () => {
    const raw = vi.fn(async (config) =>
      config.url === SecurityRoutes.CAP_CHALLENGE
        ? { status: 200, data: CHALLENGE }
        : { status: 200, data: { success: true, token: 'wired:token' } },
    )
    configureCapRawRequest(raw as CapRawRequest)
    const client = createCapClient({ solvePow: async () => [1, 2] })
    await expect(client.solve()).resolves.toBe('wired:token')
    expect(raw).toHaveBeenCalledTimes(2)
  })
})
