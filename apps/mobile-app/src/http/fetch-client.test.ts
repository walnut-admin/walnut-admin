import { createHmac } from 'node:crypto'
import { AuthRoutes, SystemEndpointRoutes, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it, vi } from 'vitest'
import { createSessionStore, getSessionRealm } from '@/session/session'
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
import { MobileRealmEndpointError } from './clientType'
import { createFetchHttpClient, FetchHttpError, SignChannelUnavailableError } from './fetch-client'

const BASE_URL = 'https://api.example/w/v1'
const FIXED_NONCE = 'f'.repeat(32)
const SIGN_KEY = 'e'.repeat(64)

function createClient(
  store: ReturnType<typeof createTestStore>['store'],
  handler: Parameters<typeof createRecordingFetch>[0],
  onSessionCleared?: (reason: 'duplicate' | 'client-mismatch' | 'expired') => void,
) {
  const recording = createRecordingFetch(handler)
  const client = createFetchHttpClient({
    baseURL: BASE_URL,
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
    realm?: 'admin' | 'app'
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
        clientType: 'mobile-app',
        realm: options.realm ?? 'admin',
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

describe('fetch-client：单载体固定头与无 cookie', () => {
  it('每笔请求固定 x-client-type=mobile-app / x-device-id / x-fingerprint，credentials=omit', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const { client, calls } = createClient(store, () => jsonResponse(success(true)))

    await client.post({
      url: '/auth/otp/send',
      data: { type: 'sms', identifier: '13800138000' },
    })

    expect(calls).toHaveLength(1)
    const call = calls[0]!

    expect(call.url).toBe(`${BASE_URL}/auth/otp/send`)
    expect(call.init.credentials).toBe('omit')
    expect(headerOf(call, 'x-client-type')).toBe('mobile-app')
    expect(headerOf(call, 'x-device-id')).toBe(`d1_${'a'.repeat(32)}`)
    expect(headerOf(call, 'X-Fingerprint')).toMatch(/^[0-9a-f]{32}$/)
    expect(headerOf(call, 'Authorization')).toMatch(/^Bearer /)
    expect(headerOf(call, 'Accept-Language')).toBe('zh_CN')
    expect(headerOf(call, 'cookie')).toBeUndefined()
    expect(headerOf(call, 'X-Sign')).toBeUndefined()
  })

  it('admin realm 会话的业务请求用 MINIAPP_SIGN_UA 签名（与 miniapp 共用通道）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })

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

    // 新格式默认最小三头：Mode / KeyId 不再发送（kid 折叠进 X-Sign 信封）
    expect(headerOf(businessCall, 'X-Sign-Mode')).toBeUndefined()
    expect(headerOf(businessCall, 'X-Sign-Key-Id')).toBeUndefined()
    expect(headerOf(businessCall, 'X-Nonce')).toBe(FIXED_NONCE)
    expect(headerOf(businessCall, 'X-Timestamp')).toBe(String(TEST_NOW))
    expect(headerOf(businessCall, 'X-Sign')).toBe(
      `v1.kid-1.${expectedSign(businessCall, MINIAPP_SIGN_UA)}`,
    )

    expect(store.getSignCredentials()?.signKeyId).toBe('kid-1')
  })

  it('带 params 的请求：签名 raw 含 wire 序列化后的 query（与真实 URL 一致）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })

    const { client, calls } = createClient(store, ({ url }) => {
      if (url.includes('/security/sign/miniapp/key')) return jsonResponse(success(signKeyPayload()))
      return jsonResponse(success({ ok: true }))
    })

    // MobileHttpClient 的公共面（BaseAPIHttpClient）未声明 params；运行时 BusinessFetchRequestConfig 支持。
    await client.get({ url: '/system/user/list', params: { page: 1, q: 'x y' } } as never)

    const businessCall = calls[1]!
    const requestUrl = new URL(businessCall.url)
    const wireQuery = requestUrl.search.slice(1)
    expect(wireQuery).toBe('page=1&q=x+y')

    const raw = buildSignRaw({
      method: 'GET',
      path: requestUrl.pathname.replace('/w/v1', ''),
      query: wireQuery,
      timestamp: Number(headerOf(businessCall, 'X-Timestamp')),
      nonce: String(headerOf(businessCall, 'X-Nonce')),
      ua: MINIAPP_SIGN_UA,
    })
    expect(raw.split('|')[1]).toBe('/system/user/list?page=1&q=x+y')
    expect(headerOf(businessCall, 'X-Sign')).toBe(
      `v1.kid-1.${createHmac('sha256', SIGN_KEY).update(raw, 'utf8').digest('hex')}`,
    )
  })

  it('服务端拒绝 sign 通道时保留会话（不清态）', async () => {
    const { store } = createTestStore({ realm: 'app', withSession: true })

    const { client } = createClient(store, ({ url }) =>
      url.includes('/security/sign/miniapp/key')
        ? jsonResponse(failure(40122, 'client not allowed'), 401)
        : jsonResponse(success({ ok: true })),
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toBeInstanceOf(
      SignChannelUnavailableError,
    )
    expect(store.getSession()).not.toBeNull()
  })

  it('绝对 URL 与跨 realm 端点直接拒绝（fetch 不会被调用）', async () => {
    const { store } = createTestStore({ realm: 'app', withSession: true })
    const fetchMock = vi.fn()
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: fetchMock,
    })

    await expect(client.post({ url: '/auth/google/start', data: {} })).rejects.toBeInstanceOf(
      MobileRealmEndpointError,
    )
    await expect(
      client.post({ url: '/auth/opaque/admin/password/update/start', data: {} }),
    ).rejects.toBeInstanceOf(MobileRealmEndpointError)
    await expect(client.get({ url: 'https://evil.example/steal' })).rejects.toBeInstanceOf(
      MobileRealmEndpointError,
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(store.getSession()).not.toBeNull()
  })
})

describe('fetch-client：会话 realm 驱动端点准入', () => {
  it('admin / app 双域都可用扫码与 MFA（策略决定是否要求 MFA），管理员口令仍 admin-only', async () => {
    const admin = createTestStore({ realm: 'admin', withSession: true })
    const adminRecording = createRecordingFetch(({ url }) =>
      url.includes('/security/sign/miniapp/key')
        ? jsonResponse(success(signKeyPayload()))
        : jsonResponse(success([])),
    )
    const adminClient = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: admin.store,
      fetch: adminRecording.fetch,
      now: () => TEST_NOW,
      nonce: () => FIXED_NONCE,
      language: () => 'zh_CN',
    })

    await expect(adminClient.get({ url: AuthRoutes.MFA_STATUS })).resolves.toEqual([])
    await expect(
      adminClient.post({ url: AuthRoutes.QR_SCAN, data: { ticket: 't'.repeat(43) } }),
    ).resolves.toEqual([])
    expect(
      adminRecording.calls.filter(
        (call) => call.url.endsWith(AuthRoutes.MFA_STATUS) || call.url.endsWith(AuthRoutes.QR_SCAN),
      ),
    ).toHaveLength(2)

    const app = createTestStore({ realm: 'app', withSession: true })
    const appRecording = createRecordingFetch(({ url }) =>
      url.includes('/security/sign/miniapp/key')
        ? jsonResponse(success(signKeyPayload()))
        : jsonResponse(success([])),
    )
    const appClient = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: app.store,
      fetch: appRecording.fetch,
      now: () => TEST_NOW,
      nonce: () => FIXED_NONCE,
      language: () => 'zh_CN',
    })

    await expect(
      appClient.post({ url: AuthRoutes.QR_SCAN, data: { ticket: 't'.repeat(43) } }),
    ).resolves.toEqual([])
    await expect(appClient.get({ url: AuthRoutes.MFA_STATUS })).resolves.toEqual([])
    expect(
      appRecording.calls.filter(
        (call) => call.url.endsWith(AuthRoutes.MFA_STATUS) || call.url.endsWith(AuthRoutes.QR_SCAN),
      ),
    ).toHaveLength(2)
    expect(app.store.getSession()).not.toBeNull()

    // 管理员口令管理面仍是 admin-only：app realm 客户端在本地拒绝，不发网络请求
    const adminOnlyRecording = createRecordingFetch(() => jsonResponse(success([])))
    const strictAppClient = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: app.store,
      fetch: adminOnlyRecording.fetch,
      language: () => 'zh_CN',
    })
    await expect(
      strictAppClient.post({
        url: '/auth/opaque/admin/password/update/start',
        data: {},
      }),
    ).rejects.toBeInstanceOf(MobileRealmEndpointError)
    expect(adminOnlyRecording.calls).toHaveLength(0)
  })

  it('app realm 可用 app 自助端点，admin realm 不能被 app 端点串用', async () => {
    const app = createTestStore({ realm: 'app', withSession: true })
    const appRecording = createRecordingFetch(() => jsonResponse(success({ otp: true })))
    const appClient = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: app.store,
      fetch: appRecording.fetch,
      language: () => 'zh_CN',
    })

    await expect(appClient.get({ url: AuthRoutes.APP_CAPABILITIES })).resolves.toEqual({
      otp: true,
    })
    expect(appRecording.calls).toHaveLength(1)

    const admin = createTestStore({ realm: 'admin', withSession: true })
    const adminFetch = vi.fn()
    const adminClient = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: admin.store,
      fetch: adminFetch,
    })

    await expect(adminClient.get({ url: AuthRoutes.APP_CAPABILITIES })).rejects.toBeInstanceOf(
      MobileRealmEndpointError,
    )
    expect(adminFetch).not.toHaveBeenCalled()
  })

  it('登录前（无会话）不猜 realm：admin 能力端点被客户端拒绝', async () => {
    const { store } = createTestStore({ realm: 'app' })
    const fetchMock = vi.fn()
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: fetchMock,
    })

    await expect(client.post({ url: AuthRoutes.QR_SCAN, data: {} })).rejects.toBeInstanceOf(
      MobileRealmEndpointError,
    )
    await expect(client.get({ url: '/system/user/mfa/totp/status' })).rejects.toBeInstanceOf(
      MobileRealmEndpointError,
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('fetch-client：body RT 与刷新', () => {
  it.each(['admin', 'app'] as const)('%s realm 的刷新都能接受（不写死 realm）', async (realm) => {
    const { store } = createTestStore({ realm, withSession: true })
    const nextAt = accessTokenFor({
      clientType: 'mobile-app',
      realm,
      userName: 'tester',
    })

    const { client, calls } = createClient(store, ({ url }) => {
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(success(authSuccess(nextAt, 'rt-2')))
      }
      return jsonResponse(success(true))
    })

    await client.refresh()

    const refreshCall = calls[0]!
    expect(refreshCall.url).not.toContain('rt-1')
    expect(bodyOf(refreshCall)).toEqual({ refreshToken: 'rt-1' })
    expect(headerOf(refreshCall, 'Authorization')).toBeUndefined()
    expect(store.getSession()).toMatchObject({
      accessToken: nextAt,
      refreshToken: 'rt-2',
      sessionKey: 'session-key-1',
    })
    expect(getSessionRealm(store.getSession())).toBe(realm)
  })

  it('refresh 成功后 await 会话存储 flush（新 RT 先落盘）', async () => {
    const { store, flush } = createFlushStore()
    const nextAt = accessTokenFor({
      clientType: 'mobile-app',
      realm: 'admin',
      userName: 'tester',
    })
    const { client } = createClient(store, ({ url }) =>
      url.endsWith('/auth/refresh')
        ? jsonResponse(success(authSuccess(nextAt, 'rt-2')))
        : jsonResponse(success(true)),
    )

    await client.refresh()

    expect(flush).toHaveBeenCalled()
    expect(store.getSession()?.refreshToken).toBe('rt-2')
  })

  it.each([40101, 40120])('%s 自动刷新一次并重放（新 AT 生效）', async (code) => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const nextAt = accessTokenFor({
      clientType: 'mobile-app',
      realm: 'admin',
      userName: 'tester',
    })
    let businessCalls = 0

    const { client, calls } = createClient(store, ({ url }) => {
      if (url.includes('/security/sign/miniapp/key')) {
        return jsonResponse(success(signKeyPayload()))
      }
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(success(authSuccess(nextAt, 'rt-2')))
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
    const { store } = createTestStore({ realm: 'admin', withSession: true })

    const { client } = createClient(store, () =>
      jsonResponse(
        success({
          accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }),
          clientType: 'mobile-app',
        }),
      ),
    )

    await expect(client.refresh()).rejects.toThrow(/AT for admin-mobile/)
    expect(store.getSession()).toBeNull()
  })

  it('40122 即使发生在 refresh 也不清会话（能力拒绝不是会话终态）', async () => {
    const { store } = createTestStore({ realm: 'app', withSession: true })
    const { client } = createClient(store, () =>
      jsonResponse(failure(40122, 'client not allowed'), 401),
    )

    await expect(client.refresh()).rejects.toMatchObject({ code: 40122 })
    expect(store.getSession()).not.toBeNull()
  })

  it('没有 RT 时 refresh 直接清态', async () => {
    const { store } = createTestStore({ realm: 'admin' })
    const { client } = createClient(store, () => jsonResponse(success(true)))

    await expect(client.refresh()).rejects.toMatchObject({ code: 'MISSING_REFRESH_TOKEN' })
    expect(store.getSession()).toBeNull()
  })
})

describe('fetch-client：x-refresh-token（仅 MFA verify / AuthRefreshEntryGuard 入口闸）', () => {
  it('第二因子验证三端点带 RT jti（header）；refresh/signout 只走 body；普通请求与状态查询不带', async () => {
    const { store } = createTestStore({
      realm: 'admin',
      withSession: true,
      refreshToken: 'rt-jti-1',
    })
    const { client, calls } = createClient(store, ({ url }) =>
      url.includes('/security/sign/miniapp/key')
        ? jsonResponse(success(signKeyPayload()))
        : jsonResponse(success(true)),
    )

    await client.get({ url: '/system/locale/message/zh_CN' })
    await client.get({ url: AuthRoutes.MFA_STATUS })
    await client.post({ url: AuthRoutes.MFA_VERIFY, data: { trusted: false } })
    await client.post({
      url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
      data: { code: '123456', trusted: false },
    })
    await client.post({
      url: SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_VERIFY,
      data: { trusted: false },
    })
    await client.post({ url: AuthRoutes.REFRESH, data: { refreshToken: 'rt-jti-1' } })
    await client.post({ url: AuthRoutes.SIGNOUT, data: { refreshToken: 'rt-jti-1' } })

    const rtHeader = (url: string) =>
      headerOf(
        calls.find((call) => call.url.endsWith(url))!,
        WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN,
      )

    expect(rtHeader('/system/locale/message/zh_CN')).toBeUndefined()
    expect(rtHeader(AuthRoutes.MFA_STATUS)).toBeUndefined()
    expect(rtHeader(AuthRoutes.MFA_VERIFY)).toBe('rt-jti-1')
    expect(rtHeader(SystemEndpointRoutes.USER_MFA_TOTP_VERIFY)).toBe('rt-jti-1')
    expect(rtHeader(SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_VERIFY)).toBe('rt-jti-1')
    // refresh / signout 的 RT 只在 body，不再重复发 header（服务端 cookie → header → body 回落）
    expect(rtHeader(AuthRoutes.REFRESH)).toBeUndefined()
    expect(rtHeader(AuthRoutes.SIGNOUT)).toBeUndefined()
    expect(bodyOf(calls.find((call) => call.url.endsWith(AuthRoutes.REFRESH))!)).toEqual({
      refreshToken: 'rt-jti-1',
    })
    expect(bodyOf(calls.find((call) => call.url.endsWith(AuthRoutes.SIGNOUT))!)).toEqual({
      refreshToken: 'rt-jti-1',
    })

    // MFA verify 的 body 不变（RT 在 header，不在 body）。
    expect(bodyOf(calls.find((call) => call.url.endsWith(AuthRoutes.MFA_VERIFY))!)).toEqual({
      trusted: false,
    })
  })

  it('会话没有 RT 时不发送空的 x-refresh-token', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true, refreshToken: '' })
    const { client, calls } = createClient(store, ({ url }) =>
      url.includes('/security/sign/miniapp/key')
        ? jsonResponse(success(signKeyPayload()))
        : jsonResponse(success(true)),
    )

    await client.post({ url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY, data: { code: '123456' } })

    const call = calls.find((item) => item.url.endsWith(SystemEndpointRoutes.USER_MFA_TOTP_VERIFY))!
    expect(headerOf(call, WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN)).toBeUndefined()
  })
})

describe('fetch-client：40109 / 40121 / 40112 / 40122 处理', () => {
  it('40109 先 best-effort signout（body RT）再清本地', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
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
    const { store } = createTestStore({ realm: 'admin', withSession: true })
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
      cleared,
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40121 })

    expect(calls.some((call) => call.url.endsWith('/auth/signout'))).toBe(true)
    expect(store.getSession()).toBeNull()
    expect(cleared).toHaveBeenCalledWith('client-mismatch')
  })

  it('40122 不清会话，也不触发 onSessionCleared', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const cleared = vi.fn()

    const { client } = createClient(
      store,
      ({ url }) => {
        if (url.includes('/security/sign/miniapp/key')) {
          return jsonResponse(success(signKeyPayload()))
        }
        return jsonResponse(failure(40122, 'client not allowed'), 401)
      },
      cleared,
    )

    await expect(
      client.post({ url: AuthRoutes.QR_SCAN, data: { ticket: 't'.repeat(43) } }),
    ).rejects.toMatchObject({ code: 40122 })

    expect(store.getSession()).not.toBeNull()
    expect(cleared).not.toHaveBeenCalled()
  })

  it('40112 丢掉旧 signKey 后重签一次并重放，第二次用新 keyId', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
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
    expect(headerOf(businessCallList[0]!, 'X-Sign')).toMatch(/^v1\.kid-1\.[0-9a-f]{64}$/)
    expect(headerOf(businessCallList[1]!, 'X-Sign')).toMatch(/^v1\.kid-2\.[0-9a-f]{64}$/)
    expect(headerOf(businessCallList[0]!, 'X-Sign-Key-Id')).toBeUndefined()
    expect(headerOf(businessCallList[1]!, 'X-Sign-Key-Id')).toBeUndefined()
    expect(headerOf(businessCallList[0]!, 'X-Sign-Mode')).toBeUndefined()
    expect(headerOf(businessCallList[1]!, 'X-Sign-Mode')).toBeUndefined()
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

  it('mfa verify 返回 40102：清会话并 await flush（登录页据此退回登录步骤）', async () => {
    const { store, flush } = createFlushStore({ realm: 'admin' })
    const cleared = vi.fn()
    const { client } = createClient(
      store,
      ({ url }) =>
        url.includes('/security/sign/miniapp/key')
          ? jsonResponse(success(signKeyPayload()))
          : jsonResponse(failure(40102, 'refresh token expired'), 401),
      cleared,
    )

    await expect(
      client.post({
        url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
        data: { code: '123456', trusted: false },
      }),
    ).rejects.toMatchObject({ code: 40102 })

    expect(store.getSession()).toBeNull()
    expect(flush).toHaveBeenCalled()
    expect(cleared).toHaveBeenCalledWith('expired')
  })

  it('失败响应包成 FetchHttpError（带业务码与文案）', async () => {
    const { store } = createTestStore({ realm: 'admin' })
    const { client } = createClient(store, () => jsonResponse(failure(40000, 'bad'), 400))

    await expect(client.post({ url: '/auth/otp/send', data: {} })).rejects.toEqual(
      expect.objectContaining({ name: 'FetchHttpError', code: 40000, message: 'bad' }),
    )
    await expect(
      client.post({ url: '/auth/otp/send', data: {} }).catch((error: unknown) => error),
    ).resolves.toBeInstanceOf(FetchHttpError)
  })
})
