import { createHmac } from 'node:crypto'
import { ADMIN_MOBILE_SIGN_UA, buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it, vi } from 'vitest'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import {
  accessTokenFor,
  authSuccess,
  bodyOf,
  createRecordingFetch,
  createTestStore,
  failure,
  headerOf,
  jsonResponse,
  success,
  TEST_NOW,
} from './__tests__/test-utils'
import { MobileTargetEndpointError } from './clientType'
import { createFetchHttpClient, FetchHttpError, SignChannelUnavailableError } from './fetch-client'

const BASE_URL = 'https://api.example/w/v1'
const FIXED_NONCE = 'f'.repeat(32)
const SIGN_KEY = 'e'.repeat(64)

function createClient(
  store: ReturnType<typeof createTestStore>['store'],
  handler: Parameters<typeof createRecordingFetch>[0],
  target: 'admin-mobile' | 'app' = 'admin-mobile',
  onSessionCleared?: (reason: 'duplicate' | 'client-mismatch' | 'expired') => void,
) {
  const recording = createRecordingFetch(handler)
  const client = createFetchHttpClient({
    baseURL: BASE_URL,
    target,
    sessionStore: store,
    fetch: recording.fetch,
    now: () => TEST_NOW,
    nonce: () => FIXED_NONCE,
    language: () => 'zh_CN',
    onSessionCleared,
  })
  return { client, calls: recording.calls }
}

/** 带 flush 探针的 store：验证刷新 / 登出 / 清态会把异步安全存储写完。 */
function createFlushStore(
  options: {
    withSession?: boolean
  } = {},
): {
  store: ReturnType<typeof createSessionStore>
  flush: ReturnType<typeof vi.fn>
} {
  const flush = vi.fn(async () => undefined)
  const base = createMemoryStorage()
  const store = createSessionStore({ ...base, flush })
  store.setDeviceId(`d1_${'a'.repeat(32)}`)

  if (options.withSession !== false) {
    store.setSession({
      accessToken: accessTokenFor({
        clientType: 'admin-mobile',
        realm: 'admin',
        userName: 'tester',
      }),
      refreshToken: 'rt-1',
      sessionKey: 'session-key-1',
      userName: 'tester',
    })
  }

  return { store, flush }
}

function signKeyPayload(keyId = 'kid-1') {
  return { signKey: SIGN_KEY, signKeyId: keyId, expiresAt: TEST_NOW + 3_600_000 }
}

function expectedSign(
  call: { url: string; init: RequestInit },
  ua: string,
  signKey = SIGN_KEY,
): string {
  const path = new URL(call.url).pathname.replace('/w/v1', '')
  const raw = buildSignRaw({
    method: String(call.init.method ?? 'GET'),
    path,
    body: typeof call.init.body === 'string' ? JSON.parse(call.init.body) : undefined,
    timestamp: Number(headerOf(call, 'X-Timestamp')),
    nonce: String(headerOf(call, 'X-Nonce')),
    ua,
  })
  return createHmac('sha256', signKey).update(raw, 'utf8').digest('hex')
}

describe('fetch-client：固定端与无 cookie', () => {
  it('每笔请求固定 x-client-type / x-device-id / x-fingerprint，credentials=omit', async () => {
    const { store } = createTestStore({
      clientType: 'admin-mobile',
      realm: 'admin',
      withSession: true,
    })
    const { client, calls } = createClient(store, () => jsonResponse(success(true)))

    await client.post({
      url: '/auth/otp/send',
      data: { type: 'sms', identifier: '13800138000' },
    })

    expect(calls).toHaveLength(1)
    const call = calls[0]!

    expect(call.url).toBe(`${BASE_URL}/auth/otp/send`)
    expect(call.init.credentials).toBe('omit')
    expect(headerOf(call, 'x-client-type')).toBe('admin-mobile')
    expect(headerOf(call, 'x-device-id')).toBe(`d1_${'a'.repeat(32)}`)
    expect(headerOf(call, 'X-Fingerprint')).toMatch(/^[0-9a-f]{32}$/)
    expect(headerOf(call, 'Authorization')).toMatch(/^Bearer /)
    expect(headerOf(call, 'Accept-Language')).toBe('zh_CN')
    expect(headerOf(call, 'cookie')).toBeUndefined()
    expect(headerOf(call, 'X-Sign')).toBeUndefined()
  })

  it('登录后的业务请求先签 signKey，再带 native 签名头（admin-mobile UA）', async () => {
    const { store } = createTestStore({
      clientType: 'admin-mobile',
      realm: 'admin',
      withSession: true,
    })

    const { client, calls } = createClient(store, ({ url }) => {
      if (url.includes('/security/sign/miniapp/key')) {
        return jsonResponse(success(signKeyPayload()))
      }
      return jsonResponse(success({ id: 'u1' }))
    })

    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({ id: 'u1' })

    expect(calls).toHaveLength(2)
    const signKeyCall = calls[0]!
    const businessCall = calls[1]!

    expect(signKeyCall.url).toContain('/security/sign/miniapp/key')
    expect(headerOf(signKeyCall, 'X-Sign')).toBeUndefined()
    expect(headerOf(signKeyCall, 'Authorization')).toMatch(/^Bearer /)

    expect(headerOf(businessCall, 'X-Sign-Mode')).toBe('native')
    expect(headerOf(businessCall, 'X-Sign-Key-Id')).toBe('kid-1')
    expect(headerOf(businessCall, 'X-Nonce')).toBe(FIXED_NONCE)
    expect(headerOf(businessCall, 'X-Timestamp')).toBe(String(TEST_NOW))
    expect(headerOf(businessCall, 'X-Sign')).toBe(expectedSign(businessCall, ADMIN_MOBILE_SIGN_UA))

    expect(store.getSignCredentials()?.signKeyId).toBe('kid-1')
  })

  it('app 构建用 mobile-app 的 clientType 与 MINIAPP_SIGN_UA', async () => {
    const { store } = createTestStore({
      clientType: 'mobile-app',
      realm: 'app',
      withSession: true,
    })

    const { client, calls } = createClient(
      store,
      ({ url }) =>
        url.includes('/security/sign/miniapp/key')
          ? jsonResponse(success(signKeyPayload()))
          : jsonResponse(success({ ok: true })),
      'app',
    )

    await client.get({ url: '/system/user/me' })

    const businessCall = calls.at(-1)!
    expect(headerOf(businessCall, 'x-client-type')).toBe('mobile-app')
    expect(headerOf(businessCall, 'X-Sign')).toBe(expectedSign(businessCall, MINIAPP_SIGN_UA))
  })

  it('服务端拒绝 sign 通道时保留会话（不清态）', async () => {
    const { store } = createTestStore({
      clientType: 'mobile-app',
      realm: 'app',
      withSession: true,
    })

    const { client } = createClient(
      store,
      ({ url }) =>
        url.includes('/security/sign/miniapp/key')
          ? jsonResponse(failure(40122, 'client not allowed'), 401)
          : jsonResponse(success({ ok: true })),
      'app',
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toBeInstanceOf(
      SignChannelUnavailableError,
    )
    expect(store.getSession()).not.toBeNull()
  })

  it('拒绝跨目标的端点与绝对 URL（fetch 不会被调用）', async () => {
    const fetchMock = vi.fn()
    const { store } = createTestStore({
      clientType: 'admin-mobile',
      realm: 'admin',
      withSession: true,
    })
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      target: 'admin-mobile',
      sessionStore: store,
      fetch: fetchMock,
    })

    await expect(client.post({ url: '/auth/app/password/login' })).rejects.toBeInstanceOf(
      MobileTargetEndpointError,
    )
    await expect(client.get({ url: 'https://evil.example/steal' })).rejects.toBeInstanceOf(
      MobileTargetEndpointError,
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('fetch-client：body RT 与刷新', () => {
  it('refresh 把 RT 放 body，不出现 URL；成功后更新 AT/RT', async () => {
    const { store } = createTestStore({
      clientType: 'admin-mobile',
      realm: 'admin',
      withSession: true,
    })
    const nextAt = accessTokenFor({
      clientType: 'admin-mobile',
      realm: 'admin',
      userName: 'tester',
    })

    const { client, calls } = createClient(store, ({ url }) => {
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(success(authSuccess(nextAt, 'admin-mobile', 'rt-2')))
      }
      return jsonResponse(success(true))
    })

    await client.refresh()

    expect(calls).toHaveLength(1)
    const refreshCall = calls[0]!
    expect(refreshCall.url).not.toContain('rt-1')
    expect(bodyOf(refreshCall)).toEqual({ refreshToken: 'rt-1' })
    expect(headerOf(refreshCall, 'Authorization')).toBeUndefined()
    expect(store.getSession()).toMatchObject({
      accessToken: nextAt,
      refreshToken: 'rt-2',
      sessionKey: 'session-key-1',
    })
  })

  it('refresh 成功后 await 会话存储 flush（新 RT 先落盘）', async () => {
    const { store, flush } = createFlushStore()
    const nextAt = accessTokenFor({
      clientType: 'admin-mobile',
      realm: 'admin',
      userName: 'tester',
    })
    const { client } = createClient(store, ({ url }) =>
      url.endsWith('/auth/refresh')
        ? jsonResponse(success(authSuccess(nextAt, 'admin-mobile', 'rt-2')))
        : jsonResponse(success(true)),
    )

    await client.refresh()

    expect(flush).toHaveBeenCalled()
    expect(store.getSession()?.refreshToken).toBe('rt-2')
  })

  it.each([40101, 40120])('%s 自动刷新一次并重放（新 AT 生效）', async (code) => {
    const { store } = createTestStore({
      clientType: 'admin-mobile',
      realm: 'admin',
      withSession: true,
    })
    const nextAt = accessTokenFor({
      clientType: 'admin-mobile',
      realm: 'admin',
      userName: 'tester',
    })
    let businessCalls = 0

    const { client, calls } = createClient(store, ({ url }) => {
      if (url.includes('/security/sign/miniapp/key')) {
        return jsonResponse(success(signKeyPayload()))
      }
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(success(authSuccess(nextAt, 'admin-mobile', 'rt-2')))
      }

      businessCalls += 1
      return businessCalls === 1
        ? jsonResponse(failure(code), 401)
        : jsonResponse(success({ ok: true }))
    })

    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({ ok: true })

    const businessCallList = calls.filter((call) => call.url.endsWith('/system/user/me'))
    expect(businessCallList).toHaveLength(2)
    expect(headerOf(businessCallList[1]!, 'Authorization')).toContain(nextAt)
    expect(store.getSession()?.refreshToken).toBe('rt-2')
  })

  it('刷新响应缺 refreshToken / 串端时清态并拒绝', async () => {
    const { store } = createTestStore({
      clientType: 'admin-mobile',
      realm: 'admin',
      withSession: true,
    })

    const { client } = createClient(store, () =>
      jsonResponse(
        success({
          accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'app' }),
          clientType: 'admin-mobile',
        }),
      ),
    )

    await expect(client.refresh()).rejects.toThrow(/AT for mobile-app/)
    expect(store.getSession()).toBeNull()
  })

  it('没有 RT 时 refresh 直接清态', async () => {
    const { store } = createTestStore({ clientType: 'admin-mobile', realm: 'admin' })
    const { client } = createClient(store, () => jsonResponse(success(true)))

    await expect(client.refresh()).rejects.toMatchObject({ code: 'MISSING_REFRESH_TOKEN' })
    expect(store.getSession()).toBeNull()
  })
})

describe('fetch-client：40109 / 40121 / 40112 处理', () => {
  it('40109 先 best-effort signout（body RT）再清本地', async () => {
    const { store } = createTestStore({
      clientType: 'admin-mobile',
      realm: 'admin',
      withSession: true,
    })
    const cleared = vi.fn()

    const { client, calls } = createClient(
      store,
      ({ url }) => {
        if (url.includes('/security/sign/miniapp/key')) {
          return jsonResponse(success(signKeyPayload()))
        }
        if (url.endsWith('/auth/signout')) {
          return jsonResponse(success(true))
        }
        return jsonResponse(failure(40109, 'duplicate'), 401)
      },
      'admin-mobile',
      cleared,
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40109 })

    const signoutCall = calls.find((call) => call.url.endsWith('/auth/signout'))
    expect(signoutCall).toBeDefined()
    expect(bodyOf(signoutCall!)).toEqual({ refreshToken: 'rt-1' })
    expect(signoutCall!.url).not.toContain('rt-1')
    expect(store.getSession()).toBeNull()
    expect(cleared).toHaveBeenCalledWith('duplicate')
  })

  it('40121 撤服务端会话后清态，回调 client-mismatch', async () => {
    const { store } = createTestStore({
      clientType: 'admin-mobile',
      realm: 'admin',
      withSession: true,
    })
    const cleared = vi.fn()

    const { client, calls } = createClient(
      store,
      ({ url }) => {
        if (url.includes('/security/sign/miniapp/key')) {
          return jsonResponse(success(signKeyPayload()))
        }
        if (url.endsWith('/auth/signout')) {
          return jsonResponse(success(true))
        }
        return jsonResponse(failure(40121, 'client mismatch'), 401)
      },
      'admin-mobile',
      cleared,
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40121 })

    expect(calls.some((call) => call.url.endsWith('/auth/signout'))).toBe(true)
    expect(store.getSession()).toBeNull()
    expect(cleared).toHaveBeenCalledWith('client-mismatch')
  })

  it('40112 丢掉旧 signKey 后重签一次并重放，第二次用新 keyId', async () => {
    const { store } = createTestStore({
      clientType: 'admin-mobile',
      realm: 'admin',
      withSession: true,
    })
    let keyIssues = 0
    let businessCalls = 0

    const { client, calls } = createClient(store, ({ url }) => {
      if (url.includes('/security/sign/miniapp/key')) {
        keyIssues += 1
        return jsonResponse(success(signKeyPayload(`kid-${keyIssues}`)))
      }

      businessCalls += 1
      return businessCalls === 1
        ? jsonResponse(failure(40112, 'invalid signature'), 401)
        : jsonResponse(success({ ok: true }))
    })

    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({ ok: true })

    expect(keyIssues).toBe(2)
    const businessCallList = calls.filter((call) => call.url.endsWith('/system/user/me'))
    expect(headerOf(businessCallList[0]!, 'X-Sign-Key-Id')).toBe('kid-1')
    expect(headerOf(businessCallList[1]!, 'X-Sign-Key-Id')).toBe('kid-2')
    expect(store.getSignCredentials()?.signKeyId).toBe('kid-2')
  })

  it('signout 失败也保证本地清态，并 await flush', async () => {
    const { store, flush } = createFlushStore()
    const { client } = createClient(store, () => jsonResponse(failure(50000, 'server error'), 500))

    await expect(client.signout()).resolves.toBeUndefined()
    expect(store.getSession()).toBeNull()
    expect(store.getSignCredentials()).toBeNull()
    expect(store.getDeviceId()).toBe(`d1_${'a'.repeat(32)}`)
    expect(flush).toHaveBeenCalled()
  })

  it('终态 401 清态后 await flush', async () => {
    const { store, flush } = createFlushStore()
    const { client } = createClient(store, () =>
      jsonResponse(failure(40121, 'client mismatch'), 401),
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40121 })

    expect(store.getSession()).toBeNull()
    expect(flush).toHaveBeenCalled()
  })

  it('失败响应包成 FetchHttpError（带业务码与文案）', async () => {
    const { store } = createTestStore({ clientType: 'admin-mobile', realm: 'admin' })
    const { client } = createClient(store, () => jsonResponse(failure(40000, 'bad'), 400))

    await expect(client.post({ url: '/auth/otp/send', data: {} })).rejects.toEqual(
      expect.objectContaining({ name: 'FetchHttpError', code: 40000, message: 'bad' }),
    )
    await expect(
      client.post({ url: '/auth/otp/send', data: {} }).catch((error: unknown) => error),
    ).resolves.toBeInstanceOf(FetchHttpError)
  })
})
