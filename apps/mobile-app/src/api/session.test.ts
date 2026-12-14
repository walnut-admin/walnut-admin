import type { MobileHttpClient } from '@/http/fetch-client'
import type { StoredAuthSession } from '@/session/session'
import { describe, expect, it, vi } from 'vitest'
import { accessTokenFor, TEST_NOW } from '@/http/__tests__/test-utils'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { createSessionApi } from './session'

const IDENTITY = { clientType: 'mobile-app' } as const

function sessionAt(options: {
  expired: boolean
  realm?: 'admin' | 'app'
  refreshToken?: string
}): StoredAuthSession {
  const expSeconds = options.expired
    ? Math.floor(TEST_NOW / 1000) - 10
    : Math.floor(TEST_NOW / 1000) + 3600

  return {
    accessToken: accessTokenFor({
      clientType: 'mobile-app',
      realm: options.realm ?? 'admin',
      userName: 'tester',
      expSeconds,
    }),
    refreshToken: options.refreshToken ?? 'rt-1',
    sessionKey: 'sk-1',
    userName: 'tester',
  }
}

function createFlushStore() {
  const flush = vi.fn(async () => undefined)
  return { store: createSessionStore({ ...createMemoryStorage(), flush }), flush }
}

function fakeClient() {
  const refresh = vi.fn(async () => undefined)
  const signout = vi.fn(async () => undefined)
  return {
    refresh,
    signout,
    client: { refresh, signout } as unknown as Pick<MobileHttpClient, 'refresh' | 'signout'>,
  }
}

describe('sessionApi.restore', () => {
  it('无会话 → anonymous', async () => {
    const { client, refresh } = fakeClient()
    const api = createSessionApi({
      client,
      store: createSessionStore(createMemoryStorage()),
      identity: IDENTITY,
      now: () => TEST_NOW,
    })

    await expect(api.restore()).resolves.toBe('anonymous')
    expect(refresh).not.toHaveBeenCalled()
  })

  it.each(['admin', 'app'] as const)(
    '%s realm 的 AT 仍在窗口内 → restored，不刷新',
    async (realm) => {
      const store = createSessionStore(createMemoryStorage())
      store.setSession(sessionAt({ expired: false, realm }))
      const { client, refresh } = fakeClient()

      const api = createSessionApi({ client, store, identity: IDENTITY, now: () => TEST_NOW })

      await expect(api.restore()).resolves.toBe('restored')
      expect(refresh).not.toHaveBeenCalled()
    },
  )

  it.each(['admin', 'app'] as const)('%s realm 的过期 AT → 用 RT 刷新一次', async (realm) => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession(sessionAt({ expired: true, realm }))
    const { client, refresh } = fakeClient()

    const api = createSessionApi({ client, store, identity: IDENTITY, now: () => TEST_NOW })

    await expect(api.restore()).resolves.toBe('restored')
    expect(refresh).toHaveBeenCalledWith({ clearOnFailure: false })
  })

  it('刷新失败但网络问题保留会话 → restored，不清态', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession(sessionAt({ expired: true }))
    const { client, refresh } = fakeClient()
    refresh.mockRejectedValue(new Error('offline'))

    const api = createSessionApi({ client, store, identity: IDENTITY, now: () => TEST_NOW })

    await expect(api.restore()).resolves.toBe('restored')
    expect(store.getSession()).not.toBeNull()
  })

  it('另一 clientType 的 AT → expired 并清态（realm 不参与）', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }),
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      userName: 'legacy-admin',
    })
    const { client } = fakeClient()

    const api = createSessionApi({ client, store, identity: IDENTITY, now: () => TEST_NOW })

    await expect(api.restore()).resolves.toBe('expired')
    expect(store.getSession()).toBeNull()
  })

  it('串端 AT 清态后 await flush', async () => {
    const { store, flush } = createFlushStore()
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'miniapp', realm: 'app' }),
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      userName: 'app-user',
    })
    const { client } = fakeClient()

    const api = createSessionApi({ client, store, identity: IDENTITY, now: () => TEST_NOW })

    await expect(api.restore()).resolves.toBe('expired')
    expect(store.getSession()).toBeNull()
    expect(flush).toHaveBeenCalled()
  })

  it('没有 RT 的过期会话 → expired', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({ ...sessionAt({ expired: true }), refreshToken: '' })
    const { client, refresh } = fakeClient()

    const api = createSessionApi({ client, store, identity: IDENTITY, now: () => TEST_NOW })

    await expect(api.restore()).resolves.toBe('expired')
    expect(refresh).not.toHaveBeenCalled()
    expect(store.getSession()).toBeNull()
  })
})

describe('sessionApi.signout', () => {
  it('委托客户端后本地清态', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession(sessionAt({ expired: false }))
    const { client, signout } = fakeClient()
    signout.mockImplementation(async () => {
      store.clearAuthSession()
    })

    const api = createSessionApi({ client, store, identity: IDENTITY, now: () => TEST_NOW })
    await api.signout()

    expect(signout).toHaveBeenCalledTimes(1)
    expect(store.getSession()).toBeNull()
  })
})
