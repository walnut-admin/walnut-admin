import type { DeviceApi } from './device'
import type { MobileOpaquePrimitives } from './opaque'
import type { MobileHttpClient } from '@/http/fetch-client'
import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import { accessTokenFor } from '@/http/__tests__/test-utils'
import { FetchHttpError } from '@/http/fetch-client'
import { createSessionStore, getSessionRealm } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { createOpaqueApi, MobileOpaqueError, toMobileOpaqueError } from './opaque'

const IDENTITY = { clientType: 'mobile-app' } as const
const DEVICE_ID = `d1_${'c'.repeat(32)}`
const SERVER_IDENTIFIER = 'spec-app'
const PUBLIC_KEY = 'spec-public-key'

function createDevice(): DeviceApi {
  return { ensureRegistered: vi.fn(async () => DEVICE_ID) }
}

function createPostMock(handler: (url: string, data?: unknown) => unknown) {
  const post = vi.fn(async (config: { url: string; data?: unknown }) =>
    handler(config.url, config.data),
  )
  return { post, client: { post } as unknown as Pick<MobileHttpClient, 'post'> }
}

function createFlushStore() {
  const flush = vi.fn(async () => undefined)
  return { store: createSessionStore({ ...createMemoryStorage(), flush }), flush }
}

function createPrimitives(
  options: {
    startLogin?: (password: string) => Promise<{ state: string; start: string }>
    finishLogin?: MobileOpaquePrimitives['finishLogin']
  } = {},
): MobileOpaquePrimitives & {
  startLogin: ReturnType<typeof vi.fn>
  finishLogin: ReturnType<typeof vi.fn>
} {
  return {
    startLogin: vi.fn(
      options.startLogin ?? (async () => ({ state: 'client-state', start: 'start-request' })),
    ),
    finishLogin: vi.fn(
      options.finishLogin ??
        (async () => ({
          ok: true as const,
          finish: 'finish-request',
          exportKey: 'export-key',
          serverStaticPublicKey: PUBLIC_KEY,
        })),
    ),
  }
}

function authSuccessResponse(realm: 'admin' | 'app' = 'app') {
  return {
    accessToken: accessTokenFor({
      clientType: 'mobile-app',
      realm,
      userName: realm === 'admin' ? '管理员' : '普通用户',
    }),
    refreshToken: 'rt-opaque',
    sessionKey: 'session-key-opaque',
    clientType: 'mobile-app',
  }
}

describe('opaque login（统一 /auth/opaque/login/*）', () => {
  it.each(['admin', 'app'] as const)(
    'identifier 自动识别为 email，start 返回 canonical userName，%s realm 登录成功并落盘',
    async (realm) => {
      const { store, flush } = createFlushStore()
      const device = createDevice()
      const primitives = createPrimitives()
      const { client, post } = createPostMock((url) => {
        if (url === '/auth/opaque/login/start') {
          return { start: 'server-start', identifier: 'canonical-user' }
        }
        if (url === '/auth/opaque/login/finish') {
          return authSuccessResponse(realm)
        }
        throw new Error(`unexpected ${url}`)
      })

      const api = createOpaqueApi({
        client,
        store,
        identity: IDENTITY,
        device,
        serverIdentifier: SERVER_IDENTIFIER,
        expectedServerStaticPublicKey: PUBLIC_KEY,
        primitives,
      })

      const session = await api.login({
        identifier: '  User@Example.com ',
        password: 'correct-password',
      })

      expect(device.ensureRegistered).toHaveBeenCalledTimes(1)
      expect(primitives.startLogin).toHaveBeenCalledWith('correct-password')
      expect(post).toHaveBeenNthCalledWith(1, {
        url: '/auth/opaque/login/start',
        data: {
          identifier: 'User@Example.com',
          identifierType: 'email',
          start: 'start-request',
        },
      })
      expect(primitives.finishLogin).toHaveBeenCalledWith({
        state: 'client-state',
        response: 'server-start',
        password: 'correct-password',
        identifier: 'canonical-user',
        serverIdentifier: SERVER_IDENTIFIER,
        expectedServerStaticPublicKey: PUBLIC_KEY,
      })
      expect(post).toHaveBeenNthCalledWith(2, {
        url: '/auth/opaque/login/finish',
        data: { userName: 'canonical-user', finish: 'finish-request' },
      })
      expect(flush).toHaveBeenCalled()
      expect(session).toMatchObject({
        refreshToken: 'rt-opaque',
        sessionKey: 'session-key-opaque',
        userName: realm === 'admin' ? '管理员' : '普通用户',
      })
      expect(getSessionRealm(session)).toBe(realm)
      expect(store.getSession()).toEqual(session)
    },
  )

  it('手机号标识发送 identifierType=sms', async () => {
    const primitives = createPrimitives()
    const { client, post } = createPostMock((url) =>
      url.endsWith('/start')
        ? { start: 'server-start', identifier: 'app-user' }
        : authSuccessResponse('app'),
    )
    const api = createOpaqueApi({
      client,
      store: createFlushStore().store,
      identity: IDENTITY,
      device: createDevice(),
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: PUBLIC_KEY,
      primitives,
    })

    await api.login({ identifier: '+86 138-0013-8000', password: 'password-1' })

    expect(post).toHaveBeenNthCalledWith(1, {
      url: '/auth/opaque/login/start',
      data: {
        identifier: '+86 138-0013-8000',
        identifierType: 'sms',
        start: 'start-request',
      },
    })
  })

  it('口令错误：上报 client-error，抛 INVALID_CREDENTIALS，不调 finish、不留会话', async () => {
    const { store } = createFlushStore()
    const primitives = createPrimitives({
      finishLogin: async () => ({ ok: false as const, error: 'passwordError' as const }),
    })
    const { client, post } = createPostMock((url) => {
      if (url.endsWith('/start')) return { start: 'server-start', identifier: 'canonical-user' }
      if (url.endsWith('/client-error')) return true
      throw new Error(`unexpected ${url}`)
    })

    const api = createOpaqueApi({
      client,
      store,
      identity: IDENTITY,
      device: createDevice(),
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: PUBLIC_KEY,
      primitives,
    })

    await expect(
      api.login({ identifier: 'admin', password: 'wrong-password' }),
    ).rejects.toMatchObject({
      name: 'MobileOpaqueError',
      code: 'INVALID_CREDENTIALS',
    })

    expect(post).toHaveBeenCalledWith({
      url: '/auth/opaque/login/client-error',
      data: { userName: 'canonical-user', clientError: 'passwordError' },
    })
    expect(post.mock.calls.some(([config]) => String(config.url).endsWith('/finish'))).toBe(false)
    expect(store.getSession()).toBeNull()
  })

  it('server static public key 不匹配 → SERVER_KEY_MISMATCH 并上报 client-error', async () => {
    const primitives = createPrimitives({
      finishLogin: async () => ({
        ok: false as const,
        error: 'serverStaticKeyMismatch' as const,
      }),
    })
    const { client, post } = createPostMock((url) =>
      url.endsWith('/start') ? { start: 'server-start', identifier: 'canonical-user' } : true,
    )
    const api = createOpaqueApi({
      client,
      store: createFlushStore().store,
      identity: IDENTITY,
      device: createDevice(),
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: PUBLIC_KEY,
      primitives,
    })

    await expect(api.login({ identifier: 'admin', password: 'password-1' })).rejects.toMatchObject({
      code: 'SERVER_KEY_MISMATCH',
    })
    expect(post).toHaveBeenCalledWith({
      url: '/auth/opaque/login/client-error',
      data: { userName: 'canonical-user', clientError: 'serverStaticKeyMismatch' },
    })
  })

  it('空标识 / 空白口令在本地拒绝，不登记设备也不发请求', async () => {
    const device = createDevice()
    const { client, post } = createPostMock(() => true)
    const api = createOpaqueApi({
      client,
      store: createFlushStore().store,
      identity: IDENTITY,
      device,
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: PUBLIC_KEY,
      primitives: createPrimitives(),
    })

    await expect(api.login({ identifier: '   ', password: 'password-1' })).rejects.toMatchObject({
      code: 'INVALID_IDENTIFIER',
    })
    await expect(api.login({ identifier: 'admin', password: '   ' })).rejects.toMatchObject({
      code: 'PASSWORD_REQUIRED',
    })
    expect(device.ensureRegistered).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('登录响应残缺：清态并 flush，不留下半截会话', async () => {
    const { store, flush } = createFlushStore()
    const primitives = createPrimitives()
    const { client } = createPostMock((url) => {
      if (url.endsWith('/start')) return { start: 'server-start', identifier: 'canonical-user' }
      return { accessToken: authSuccessResponse('admin').accessToken, sessionKey: 'sk' }
    })
    const api = createOpaqueApi({
      client,
      store,
      identity: IDENTITY,
      device: createDevice(),
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: PUBLIC_KEY,
      primitives,
    })

    await expect(api.login({ identifier: 'admin', password: 'password-1' })).rejects.toBeInstanceOf(
      MobileOpaqueError,
    )
    expect(store.getSession()).toBeNull()
    expect(flush).toHaveBeenCalled()
  })

  it('opaque 登录同样消费服务端统一 sessionExportKey → 写入安全存储槽；clearAuthSession 清空', async () => {
    const { store } = createFlushStore()
    const EXPORT_KEY = Buffer.from(
      Uint8Array.from({ length: 64 }, (_, index) => (index * 17 + 2) & 0xff),
    ).toString('base64url')
    const SERVER_EXPORT_KEY = Buffer.from(new Uint8Array(32).fill(13)).toString('base64url')
    const primitives = createPrimitives({
      finishLogin: async () => ({
        ok: true as const,
        finish: 'finish-request',
        exportKey: EXPORT_KEY,
        serverStaticPublicKey: PUBLIC_KEY,
      }),
    })
    const { client } = createPostMock((url) => {
      if (url.endsWith('/start')) return { start: 'server-start', identifier: 'canonical-user' }
      return { ...authSuccessResponse('app'), sessionExportKey: SERVER_EXPORT_KEY }
    })
    const api = createOpaqueApi({
      client,
      store,
      identity: IDENTITY,
      device: createDevice(),
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: PUBLIC_KEY,
      primitives,
    })

    await api.login({ identifier: 'tester', password: 'password-1' })

    // 统一口径：OPAQUE 也取服务端字段（不是 exportKey 派生的 client-only key）
    expect(store.getSessionExportKey()).toBe(SERVER_EXPORT_KEY)
    expect(store.getSessionExportKey()).not.toBe(EXPORT_KEY)
    // 会话记录（AT/RT/sessionKey/userName）不混入派生 key
    expect(JSON.stringify(store.getSession())).not.toContain(SERVER_EXPORT_KEY)
    expect(JSON.stringify(store.getSession())).not.toContain(EXPORT_KEY)

    store.clearAuthSession()
    expect(store.getSessionExportKey()).toBe('')
    expect(store.getSession()).toBeNull()
  })

  it('服务端错误码映射：40137→REALM_CONFLICT，50301→CHANNEL_DISABLED，42901→RATE_LIMITED', () => {
    for (const [httpCode, code] of [
      [40137, 'REALM_CONFLICT'],
      [50301, 'CHANNEL_DISABLED'],
      [42901, 'RATE_LIMITED'],
      [40103, 'INVALID_CREDENTIALS'],
    ] as const) {
      const mapped = toMobileOpaqueError(new FetchHttpError(httpCode, 'x'))
      expect(mapped.code).toBe(code)
      expect(mapped.httpCode).toBe(httpCode)
    }
  })
})
