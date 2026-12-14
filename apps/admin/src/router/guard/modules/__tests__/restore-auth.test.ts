import type { RouteLocationNormalized } from 'vue-router'
import type { IRestoreAuthDeps } from '@/router/guard/modules/restore-auth'
import { describe, expect, it, vi } from 'vitest'
import { createRestoreAuthHandler } from '@/router/guard/modules/restore-auth'

function createDeps(overrides: Partial<IRestoreAuthDeps> = {}) {
  const state = {
    accessToken: '',
    marker: false,
    sessionKey: '',
  }

  const deps: IRestoreAuthDeps = {
    getAccessToken: () => state.accessToken,
    hasSessionMarker: () => state.marker,
    getSessionKey: () => state.sessionKey,
    isWhiteListed: () => false,
    requestSessionKey: vi.fn(async () => null),
    applySessionKey: vi.fn((key: string) => {
      state.sessionKey = key
    }),
    refreshAccessToken: vi.fn(async () => {
      state.accessToken = 'restored-at'
      return state.accessToken
    }),
    clearSessionMarker: vi.fn(() => {
      state.marker = false
    }),
    loginLocation: { path: '/auth', replace: true },
    ...overrides,
  }

  return { state, deps }
}

const route = { path: '/system/user' } as RouteLocationNormalized

describe('restore-auth 守卫（一次性恢复）', () => {
  it('内存已有 AT 时直接放行，不发刷新', async () => {
    const { state, deps } = createDeps()
    state.accessToken = 'in-memory'

    const handler = createRestoreAuthHandler(deps)

    await expect(handler(route)).resolves.toBe(true)
    expect(deps.refreshAccessToken).not.toHaveBeenCalled()
  })

  it('白名单路径放行（例如登录页）', async () => {
    const { deps } = createDeps({ isWhiteListed: () => true })
    const handler = createRestoreAuthHandler(deps)

    await expect(handler(route)).resolves.toBe(true)
    expect(deps.requestSessionKey).not.toHaveBeenCalled()
  })

  it('无 HAS_SESSION 且无 sessionKey 时按未登录放行（交给 beforeEach 重定向）', async () => {
    const { deps } = createDeps()
    const handler = createRestoreAuthHandler(deps)

    await expect(handler(route)).resolves.toBe(true)
    expect(deps.refreshAccessToken).not.toHaveBeenCalled()
  })

  it('sessionStorage 有 sessionKey：直接刷新 AT，不请求其它标签页', async () => {
    const { state, deps } = createDeps()
    state.marker = true
    state.sessionKey = 'tab-session-key'

    const handler = createRestoreAuthHandler(deps)

    await expect(handler(route)).resolves.toBe(true)
    expect(deps.requestSessionKey).not.toHaveBeenCalled()
    expect(deps.refreshAccessToken).toHaveBeenCalledTimes(1)
    expect(state.accessToken).toBe('restored-at')
  })

  it('新标签页缺 sessionKey：向同源标签页请求成功后刷新', async () => {
    const { state, deps } = createDeps({
      requestSessionKey: vi.fn(async () => 'peer-session-key'),
    })
    state.marker = true

    const handler = createRestoreAuthHandler(deps)

    await expect(handler(route)).resolves.toBe(true)
    expect(deps.applySessionKey).toHaveBeenCalledWith('peer-session-key')
    expect(deps.refreshAccessToken).toHaveBeenCalledTimes(1)
  })

  it('新标签页缺 sessionKey 且无标签页响应：清 HAS_SESSION 并回登录页，不发刷新', async () => {
    const { state, deps } = createDeps()
    state.marker = true

    const handler = createRestoreAuthHandler(deps)

    await expect(handler(route)).resolves.toEqual({ path: '/auth', replace: true })
    expect(deps.clearSessionMarker).toHaveBeenCalledTimes(1)
    expect(deps.refreshAccessToken).not.toHaveBeenCalled()
  })

  it('刷新失败时回登录页（不进入有 AT 无 sessionKey 的半可用态）', async () => {
    const { state, deps } = createDeps({
      refreshAccessToken: vi.fn(async () => {
        throw new Error('refresh failed')
      }),
    })
    state.marker = true
    state.sessionKey = 'tab-session-key'

    const handler = createRestoreAuthHandler(deps)

    await expect(handler(route)).resolves.toEqual({ path: '/auth', replace: true })
    expect(deps.clearSessionMarker).toHaveBeenCalledTimes(1)
  })

  it('并发导航共享同一个 restore promise，只刷新一次', async () => {
    const { state, deps } = createDeps({
      refreshAccessToken: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        state.accessToken = 'restored-at'
        return state.accessToken
      }),
    })
    state.marker = true
    state.sessionKey = 'tab-session-key'

    const handler = createRestoreAuthHandler(deps)

    const [first, second] = await Promise.all([
      handler(route),
      handler({ path: '/other' } as RouteLocationNormalized),
    ])

    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(deps.refreshAccessToken).toHaveBeenCalledTimes(1)
  })
})
