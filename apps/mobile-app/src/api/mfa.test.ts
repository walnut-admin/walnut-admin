import type { MobileHttpClient } from '@/http/fetch-client'
import { describe, expect, it, vi } from 'vitest'
import { accessTokenFor } from '@/http/__tests__/test-utils'
import { createSessionStore, getSessionRealm } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { createMfaApi, hasTotpChannel } from './mfa'

const IDENTITY = { clientType: 'mobile-app' } as const

function fakeClient() {
  const get = vi.fn()
  const post = vi.fn()
  return {
    get,
    post,
    client: { get, post } as unknown as Pick<MobileHttpClient, 'get' | 'post'>,
  }
}

describe('hasTotpChannel', () => {
  it('只看已启用的 totp', () => {
    expect(hasTotpChannel([{ type: 'totp', enabled: true }])).toBe(true)
    expect(hasTotpChannel([{ type: 'totp', enabled: false }])).toBe(false)
    expect(hasTotpChannel([{ type: 'webauthn', enabled: true }])).toBe(false)
    expect(hasTotpChannel([])).toBe(false)
  })
})

describe('mfa API（admin / app 双域会话）', () => {
  it('getStatus 对非数组响应回落 []', async () => {
    const { client, get } = fakeClient()
    get.mockResolvedValue({ nope: true })
    const api = createMfaApi({
      client,
      store: createSessionStore(createMemoryStorage()),
      identity: IDENTITY,
    })

    await expect(api.getStatus()).resolves.toEqual([])
  })

  it('verifyTotp 提交 { code, trusted } 并更新会话（realm 不写死）', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'admin' }),
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      userName: 'admin',
    })
    const nextAt = accessTokenFor({
      clientType: 'mobile-app',
      realm: 'admin',
      userName: 'admin',
    })
    const { client, post } = fakeClient()
    post.mockResolvedValue({
      accessToken: nextAt,
      refreshToken: 'rt-2',
      clientType: 'mobile-app',
    })

    const api = createMfaApi({ client, store, identity: IDENTITY })
    const session = await api.verifyTotp(' 123456 ', true)

    expect(post).toHaveBeenCalledWith({
      url: '/system/user/mfa/totp/verify',
      data: { code: '123456', trusted: true },
    })
    expect(session.accessToken).toBe(nextAt)
    expect(store.getSession()?.refreshToken).toBe('rt-2')
    expect(getSessionRealm(store.getSession())).toBe('admin')
    // sessionKey 不在轮换响应里：必须保留登录时的值。
    expect(store.getSession()?.sessionKey).toBe('sk-1')
  })
})
