import type { CapTokenSolver } from './cap'
import { AuthRoutes } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import {
  createRecordingFetch,
  failure,
  headerOf,
  jsonResponse,
  success,
} from './__tests__/test-utils'
import { createFetchHttpClient } from './fetch-client'

const BASE_URL = 'https://api.example/w/v1'

function solverStub(): {
  solver: CapTokenSolver
  solve: ReturnType<typeof vi.fn>
} {
  let token: string | null = null
  const solve = vi.fn(async () => {
    token = 'new:token'
    return token
  })
  return {
    solver: {
      getToken: () => token,
      solve,
      invalidate: (used?: string | null) => {
        if (used === undefined || token === used) token = null
      },
    },
    solve,
  }
}

function createUnsignedClient(
  handler: Parameters<typeof createRecordingFetch>[0],
  capSolver?: CapTokenSolver,
) {
  const store = createSessionStore(createMemoryStorage())
  store.setDeviceId(`d1_${'b'.repeat(32)}`)
  const recording = createRecordingFetch(handler)
  const client = createFetchHttpClient({
    baseURL: BASE_URL,
    sessionStore: store,
    fetch: recording.fetch,
    language: () => 'zh_CN',
    ...(capSolver === undefined ? {} : { capSolver }),
  })
  return { client, calls: recording.calls, store }
}

describe('fetch-client：统一 OPAQUE 登录（unsigned + CAP 重试）', () => {
  it('登录 start / finish 不签名、不带 Authorization，CAP 40116 时求解并重放', async () => {
    const { solver, solve } = solverStub()
    let startCalls = 0
    const { client, calls } = createUnsignedClient(({ url }) => {
      if (url.endsWith(AuthRoutes.OPAQUE_LOGIN_START)) {
        startCalls += 1
        return startCalls === 1
          ? jsonResponse(failure(40116, 'cap required'), 401)
          : jsonResponse(success({ start: 'server-start', identifier: 'canonical' }))
      }
      if (url.endsWith(AuthRoutes.OPAQUE_LOGIN_FINISH)) {
        return jsonResponse(
          success({
            accessToken: 'token',
            refreshToken: 'rt',
            sessionKey: 'sk',
            clientType: 'mobile-app',
          }),
        )
      }
      return jsonResponse(success(null))
    }, solver)

    await expect(
      client.post({
        url: AuthRoutes.OPAQUE_LOGIN_START,
        data: { identifier: 'admin', identifierType: 'userName', start: 'start-request' },
      }),
    ).resolves.toEqual({ start: 'server-start', identifier: 'canonical' })

    expect(solve).toHaveBeenCalledOnce()
    expect(startCalls).toBe(2)
    expect(headerOf(calls[0]!, 'x-client-type')).toBe('mobile-app')
    expect(headerOf(calls[0]!, 'Authorization')).toBeUndefined()
    expect(headerOf(calls[0]!, 'X-Sign')).toBeUndefined()
    expect(headerOf(calls[1]!, 'X-Cap-Token')).toBe('new:token')
    expect(headerOf(calls[1]!, 'X-Sign')).toBeUndefined()

    await expect(
      client.post({
        url: AuthRoutes.OPAQUE_LOGIN_FINISH,
        data: { userName: 'canonical', finish: 'finish-request' },
      }),
    ).resolves.toMatchObject({ refreshToken: 'rt' })
    expect(headerOf(calls[2]!, 'X-Sign')).toBeUndefined()
  })

  it('能力探测 / 口令强度检查也走 unsigned（登录前无 AT / signKey）', async () => {
    const { client, calls } = createUnsignedClient(() => jsonResponse(success({ ok: true })))

    await client.get({ url: AuthRoutes.CAPABILITIES })
    await client.post({
      url: AuthRoutes.PASSWORD_STRENGTH_CHECK,
      data: { prefix: '5BAA6' },
    })

    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(headerOf(call, 'X-Sign')).toBeUndefined()
      expect(headerOf(call, 'Authorization')).toBeUndefined()
      expect(headerOf(call, 'x-client-type')).toBe('mobile-app')
    }
  })
})
