import type { DeviceApi } from './device'
import type { MobileHttpClient } from '@/http/fetch-client'
import { describe, expect, it, vi } from 'vitest'
import { accessTokenFor } from '@/http/__tests__/test-utils'
import { FetchHttpError } from '@/http/fetch-client'
import { createSessionStore, getSessionRealm } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { createOtpApi, isLoginIdentifierValid, MobileOtpError, toMobileOtpError } from './otp'

const IDENTITY = { clientType: 'mobile-app' } as const
const DEVICE_ID = `d1_${'c'.repeat(32)}`

function createDevice(): DeviceApi {
  return { ensureRegistered: vi.fn(async () => DEVICE_ID) }
}

function createPostMock(handler: (url: string, data?: unknown) => unknown): {
  post: ReturnType<typeof vi.fn>
  client: Pick<MobileHttpClient, 'post'>
} {
  const post = vi.fn(async (config: { url: string; data?: unknown }) =>
    handler(config.url, config.data),
  )
  return { post, client: { post } as unknown as Pick<MobileHttpClient, 'post'> }
}

function createStore() {
  return createSessionStore(createMemoryStorage())
}

function createFlushStore() {
  const flush = vi.fn(async () => undefined)
  return { store: createSessionStore({ ...createMemoryStorage(), flush }), flush }
}

describe('otp send', () => {
  it('先登记设备，再按规范化后的标识发送', async () => {
    const store = createStore()
    const device = createDevice()
    const { client, post } = createPostMock(() => true)
    const api = createOtpApi({ client, store, identity: IDENTITY, device })

    await expect(api.send({ type: 'email', identifier: '  Admin@Example.COM ' })).resolves.toBe(
      true,
    )

    expect(device.ensureRegistered).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith({
      url: '/auth/otp/send',
      data: { type: 'email', identifier: 'admin@example.com' },
    })
  })

  it('手机号 +86 归一到本地 11 位', async () => {
    const { client, post } = createPostMock(() => true)
    const api = createOtpApi({
      client,
      store: createStore(),
      identity: IDENTITY,
      device: createDevice(),
    })

    await api.send({ type: 'sms', identifier: '+86 138-0013-8000' })

    expect(post).toHaveBeenCalledWith({
      url: '/auth/otp/send',
      data: { type: 'sms', identifier: '13800138000' },
    })
  })

  it('非法标识不发请求', async () => {
    const { client, post } = createPostMock(() => true)
    const api = createOtpApi({
      client,
      store: createStore(),
      identity: IDENTITY,
      device: createDevice(),
    })

    await expect(api.send({ type: 'email', identifier: 'not-an-email' })).rejects.toMatchObject({
      code: 'INVALID_IDENTIFIER',
    })
    expect(post).not.toHaveBeenCalled()
  })
})

describe('otp login', () => {
  it.each(['admin', 'app'] as const)(
    'verify 固定 clientType=mobile-app，%s realm 的 AT 都按账号接受',
    async (realm) => {
      const store = createStore()
      const accessToken = accessTokenFor({
        clientType: 'mobile-app',
        realm,
        userName: realm === 'admin' ? '管理员' : '普通用户',
      })
      const { client, post } = createPostMock(() => ({
        accessToken,
        refreshToken: 'rt-1',
        sessionKey: 'sk-1',
        clientType: 'mobile-app',
      }))
      const api = createOtpApi({ client, store, identity: IDENTITY, device: createDevice() })

      const session = await api.login({
        type: 'sms',
        identifier: '13800138000',
        verifyCode: ' 123456 ',
      })

      expect(post).toHaveBeenCalledWith({
        url: '/auth/otp/verify',
        data: {
          type: 'sms',
          identifier: '13800138000',
          verifyCode: '123456',
          clientType: 'mobile-app',
        },
      })
      expect(session).toMatchObject({
        accessToken,
        refreshToken: 'rt-1',
        sessionKey: 'sk-1',
        userName: realm === 'admin' ? '管理员' : '普通用户',
      })
      expect(getSessionRealm(session)).toBe(realm)
      expect(store.getSession()).toEqual(session)
    },
  )

  it('服务端回了 admin-mobile 的 AT → CLIENT_MISMATCH 且不留会话', async () => {
    const store = createStore()
    const { client } = createPostMock(() => ({
      accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }),
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      clientType: 'mobile-app',
    }))
    const api = createOtpApi({ client, store, identity: IDENTITY, device: createDevice() })

    await expect(
      api.login({ type: 'sms', identifier: '13800138000', verifyCode: '123456' }),
    ).rejects.toMatchObject({ code: 'CLIENT_MISMATCH' })
    expect(store.getSession()).toBeNull()
  })

  it('缺 refreshToken / sessionKey → 不落半截会话', async () => {
    const store = createStore()
    const accessToken = accessTokenFor({ clientType: 'mobile-app', realm: 'admin' })
    const { client } = createPostMock(() => ({
      accessToken,
      sessionKey: 'sk-1',
      clientType: 'mobile-app',
    }))
    const api = createOtpApi({ client, store, identity: IDENTITY, device: createDevice() })

    await expect(
      api.login({ type: 'sms', identifier: '13800138000', verifyCode: '123456' }),
    ).rejects.toBeInstanceOf(MobileOtpError)
    expect(store.getSession()).toBeNull()
  })

  it('登录成功写入后 await flush（安全存储落盘后才返回）', async () => {
    const { store, flush } = createFlushStore()
    const accessToken = accessTokenFor({ clientType: 'mobile-app', realm: 'admin' })
    const { client } = createPostMock(() => ({
      accessToken,
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      clientType: 'mobile-app',
    }))
    const api = createOtpApi({ client, store, identity: IDENTITY, device: createDevice() })

    await api.login({ type: 'sms', identifier: '13800138000', verifyCode: '123456' })

    expect(flush).toHaveBeenCalled()
  })

  it('登录响应残缺：清态后 await flush，不留下半截会话', async () => {
    const { store, flush } = createFlushStore()
    const accessToken = accessTokenFor({ clientType: 'mobile-app', realm: 'admin' })
    const { client } = createPostMock(() => ({
      accessToken,
      sessionKey: 'sk-1',
      clientType: 'mobile-app',
    }))
    const api = createOtpApi({ client, store, identity: IDENTITY, device: createDevice() })

    await expect(
      api.login({ type: 'sms', identifier: '13800138000', verifyCode: '123456' }),
    ).rejects.toBeInstanceOf(MobileOtpError)
    expect(store.getSession()).toBeNull()
    expect(flush).toHaveBeenCalled()
  })

  it('40137 映射为 REALM_CONFLICT', async () => {
    const { client } = createPostMock(() => {
      throw new FetchHttpError(40137, 'realm conflict')
    })
    const api = createOtpApi({
      client,
      store: createStore(),
      identity: IDENTITY,
      device: createDevice(),
    })

    await expect(
      api.login({ type: 'sms', identifier: '13800138000', verifyCode: '123456' }),
    ).rejects.toMatchObject({ code: 'REALM_CONFLICT', httpCode: 40137 })
  })
})

describe('辅助函数', () => {
  it('isLoginIdentifierValid 与服务端规范化同口径', () => {
    expect(isLoginIdentifierValid('email', 'a@b.com')).toBe(true)
    expect(isLoginIdentifierValid('email', 'a@')).toBe(false)
    expect(isLoginIdentifierValid('sms', '13800138000')).toBe(true)
    expect(isLoginIdentifierValid('sms', '123')).toBe(false)
  })

  it('toMobileOtpError 透传已知码', () => {
    expect(toMobileOtpError(new FetchHttpError(42901, 'slow')).code).toBe('RATE_LIMITED')
    expect(toMobileOtpError(new FetchHttpError(50301, 'off')).code).toBe('CHANNEL_DISABLED')
    expect(toMobileOtpError(new Error('boom')).code).toBe('UNKNOWN')
  })
})
