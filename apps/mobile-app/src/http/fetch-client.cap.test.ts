import type { CapTokenSolver } from './cap'
import { AuthRoutes, SecurityRoutes } from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  authSuccess,
  createRecordingFetch,
  createTestStore,
  failure,
  headerOf,
  jsonResponse,
  success,
} from './__tests__/test-utils'
import { createCapSolver } from './cap'
import { createFetchHttpClient } from './fetch-client'

const BASE_URL = 'https://api.example/w/v1'
const OTP_SEND = AuthRoutes.OTP_SEND

type GlobalWithCap = typeof globalThis & {
  Cap?: unknown
  CAP_CUSTOM_WASM_URL?: string
}

function globals(): GlobalWithCap {
  return globalThis as GlobalWithCap
}

function solverStub(options: { token?: string | null } = {}): {
  solver: CapTokenSolver
  getToken: () => string | null
  setToken: (token: string | null) => void
  solve: ReturnType<typeof vi.fn>
  invalidate: ReturnType<typeof vi.fn>
} {
  let token: string | null = options.token ?? null
  const solve = vi.fn(async () => {
    token = 'new:token'
    return token
  })
  const invalidate = vi.fn((used?: string | null) => {
    if (used === undefined || token === used) {
      token = null
    }
  })
  return {
    solver: { getToken: () => token, solve, invalidate },
    getToken: () => token,
    setToken: (next) => {
      token = next
    },
    solve,
    invalidate,
  }
}

afterEach(() => {
  delete globals().Cap
  delete globals().CAP_CUSTOM_WASM_URL
  vi.restoreAllMocks()
})

describe('fetch-client CAP：X-Cap-Token header / 401 重试 / 单飞', () => {
  it('有 token 时每笔请求带 X-Cap-Token；无 token 不带；credentials 仍 omit', async () => {
    const { store } = createTestStore({ realm: 'app' })
    const { solver, setToken } = solverStub({ token: 'cap:one' })
    const recording = createRecordingFetch(() => jsonResponse(success(true)))
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: recording.fetch,
      language: () => 'zh_CN',
      capSolver: solver,
    })

    await client.post({ url: OTP_SEND, data: { type: 'sms', identifier: '13800138000' } })
    expect(headerOf(recording.calls[0]!, 'X-Cap-Token')).toBe('cap:one')
    expect(recording.calls[0]!.init.credentials).toBe('omit')

    setToken(null)
    await client.post({ url: OTP_SEND, data: { type: 'sms', identifier: '13800138000' } })
    expect(headerOf(recording.calls[1]!, 'X-Cap-Token')).toBeUndefined()
  })

  it.each([40111, 40116, 40117])(
    '%s：求解一次 CAP 并带新 token 重试成功（每请求最多一次）',
    async (code) => {
      const { store } = createTestStore({ realm: 'app' })
      const { solver, solve } = solverStub()
      let calls = 0
      const recording = createRecordingFetch(() => {
        calls += 1
        return calls === 1
          ? jsonResponse(failure(code, 'cap required'), 401)
          : jsonResponse(success(true))
      })
      const client = createFetchHttpClient({
        baseURL: BASE_URL,
        sessionStore: store,
        fetch: recording.fetch,
        language: () => 'zh_CN',
        capSolver: solver,
      })

      await expect(
        client.post({ url: OTP_SEND, data: { type: 'sms', identifier: '13800138000' } }),
      ).resolves.toBe(true)

      expect(solve).toHaveBeenCalledOnce()
      expect(calls).toBe(2)
      expect(headerOf(recording.calls[0]!, 'X-Cap-Token')).toBeUndefined()
      expect(headerOf(recording.calls[1]!, 'X-Cap-Token')).toBe('new:token')
    },
  )

  it('重试后仍返回 CAP 错误 → 停止（不无限循环）且保留会话', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const { solver, solve } = solverStub({ token: 'old:token' })
    const recording = createRecordingFetch(() => jsonResponse(failure(40117, 'cap stale'), 401))
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: recording.fetch,
      language: () => 'zh_CN',
      capSolver: solver,
    })

    await expect(client.post({ url: OTP_SEND, data: {} })).rejects.toMatchObject({ code: 40117 })
    expect(solve).toHaveBeenCalledOnce()
    expect(recording.calls).toHaveLength(2)
    expect(store.getSession()).not.toBeNull()
  })

  it('求解失败：抛出原始 CAP 错误码，不清会话', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const solver: CapTokenSolver = {
      getToken: () => 'old:token',
      solve: vi.fn(async () => {
        throw new Error('wasm blocked')
      }),
      invalidate: vi.fn(),
    }
    const recording = createRecordingFetch(() => jsonResponse(failure(40116, 'cap needed'), 401))
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: recording.fetch,
      language: () => 'zh_CN',
      capSolver: solver,
    })

    await expect(client.post({ url: OTP_SEND, data: {} })).rejects.toMatchObject({ code: 40116 })
    expect(recording.calls).toHaveLength(1)
    expect(store.getSession()).not.toBeNull()
  })

  it('刷新人机失败（40117）不清会话（CAP 不是会话终态）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const cleared = vi.fn()
    const recording = createRecordingFetch(({ url }) =>
      url.endsWith('/auth/refresh')
        ? jsonResponse(failure(40117, 'cap other'), 401)
        : jsonResponse(success(authSuccess('unused'))),
    )
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: recording.fetch,
      language: () => 'zh_CN',
      onSessionCleared: cleared,
    })

    await expect(client.refresh()).rejects.toMatchObject({ code: 40117 })
    expect(store.getSession()).not.toBeNull()
    expect(cleared).not.toHaveBeenCalled()
  })

  it('cAP challenge / redeem 自身跳过 header 与 CAP 重试（避免递归）', async () => {
    const { store } = createTestStore({ realm: 'app' })
    const { solver, solve } = solverStub({ token: 'cap:one' })
    const recording = createRecordingFetch(() => jsonResponse(failure(40117, 'nope'), 401))
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: recording.fetch,
      language: () => 'zh_CN',
      capSolver: solver,
    })

    await expect(
      client.post({ url: SecurityRoutes.CAP_CHALLENGE, data: {} }),
    ).rejects.toMatchObject({ code: 40117 })

    expect(recording.calls).toHaveLength(1)
    expect(headerOf(recording.calls[0]!, 'X-Cap-Token')).toBeUndefined()
    expect(solve).not.toHaveBeenCalled()
  })

  it('并发请求同时 40117：solver 单飞只求解一次，全部用新 token 重试成功', async () => {
    const { store } = createTestStore({ realm: 'app' })
    let solveCount = 0
    let release!: (token: string) => void
    const solveGate = new Promise<string>((resolve) => {
      release = resolve
    })

    class FakeCap {
      token: string | null = null

      async solve() {
        solveCount += 1
        const token = await solveGate
        this.token = token
        return { success: true, token }
      }
    }
    globals().Cap = FakeCap

    const solver = createCapSolver({ baseURL: BASE_URL, origin: 'https://localhost' })
    let initialCalls = 0
    const recording = createRecordingFetch((call) => {
      const capHeader = headerOf(call, 'X-Cap-Token')
      if (capHeader === 'solved:token') {
        return jsonResponse(success(true))
      }
      initialCalls += 1
      return jsonResponse(failure(40117, 'cap needed'), 401)
    })
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: recording.fetch,
      language: () => 'zh_CN',
      capSolver: solver,
    })

    const first = client.post({ url: OTP_SEND, data: {} })
    const second = client.post({ url: OTP_SEND, data: {} })

    // 等两个请求都拿到 40117 并挂到同一个 solve promise 上
    await vi.waitFor(() => {
      expect(initialCalls).toBe(2)
      expect(solveCount).toBe(1)
    })

    release('solved:token')
    await expect(Promise.all([first, second])).resolves.toEqual([true, true])

    const retried = recording.calls.filter(
      (call) => headerOf(call, 'X-Cap-Token') === 'solved:token',
    )
    expect(retried).toHaveLength(2)
    expect(solveCount).toBe(1)
  })
})
