import { AuthRoutes, SystemEndpointRoutes, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import {
  accessTokenFor,
  authSuccess,
  bodyOf,
  createFlushStore,
  createRecordingFetch,
  createTestStore,
  failure,
  headerOf,
  jsonResponse,
  success,
  TEST_NOW,
} from '@/test-support'
import { createTestSigningPort } from './__tests__/test-signing'
import { MobileEndpointAccessError } from './clientType'
import { createFetchHttpClient, FetchHttpError } from './fetch-client'

const BASE_URL = 'https://api.example/w/v1'
const FIXED_NONCE = 'f'.repeat(32)

function createClient(
  store: ReturnType<typeof createTestStore>['store'],
  handler: Parameters<typeof createRecordingFetch>[0],
  onSessionCleared?: (reason: 'duplicate' | 'client-mismatch' | 'expired') => void,
  nonce: () => string = () => FIXED_NONCE,
) {
  const recording = createRecordingFetch(handler)
  const signing = createTestSigningPort({ store, now: () => TEST_NOW, nonce })
  const client = createFetchHttpClient({
    baseURL: BASE_URL,
    sessionStore: store,
    fetch: recording.fetch,
    now: () => TEST_NOW,
    nonce,
    signing,
    language: () => 'zh_CN',
    onSessionCleared,
    // 本文件聚焦 RT / 刷新 / 错误语义，mock 响应不签发 X-Response-Sign；响应签名由
    // `response-sign.test.ts` 专门覆盖（默认 enforce）。这里显式关闭，避免白名单 MFA 端点误伤。
    responseSign: null,
  })
  return { client, calls: recording.calls, signing }
}

describe('fetch-client：单载体固定头与无 cookie', () => {
  it('每笔请求固定 x-client-type=mobile-app / x-device-id / x-fingerprint，credentials=omit', async () => {
    const { store } = createTestStore({ withSession: true })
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

  it('绝对 URL 与载体不支持端点直接拒绝（fetch 不会被调用）', async () => {
    const { store } = createTestStore({ withSession: true })
    const fetchMock = vi.fn()
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: fetchMock,
    })

    await expect(client.post({ url: '/auth/google/start', data: {} })).rejects.toBeInstanceOf(
      MobileEndpointAccessError,
    )
    await expect(client.post({ url: '/auth/wechat/login', data: {} })).rejects.toBeInstanceOf(
      MobileEndpointAccessError,
    )
    await expect(client.get({ url: 'https://evil.example/steal' })).rejects.toBeInstanceOf(
      MobileEndpointAccessError,
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(store.getSession()).not.toBeNull()
  })
})

describe('fetch-client：载体 + 登录态驱动端点准入', () => {
  it('已认证会话可用扫码 / MFA / 管理员口令 / 统一 OPAQUE / app 能力端点，不按账号类别拦截', async () => {
    const { store } = createTestStore({ withSession: true })
    const recording = createRecordingFetch(() => jsonResponse(success({ ok: true })))
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: recording.fetch,
      now: () => TEST_NOW,
      nonce: () => FIXED_NONCE,
      signing: createTestSigningPort({ store, now: () => TEST_NOW }),
      language: () => 'zh_CN',
    })

    for (const url of [
      AuthRoutes.MFA_STATUS,
      AuthRoutes.QR_SCAN,
      '/auth/opaque/admin/password/update/start',
      AuthRoutes.APP_CAPABILITIES,
    ]) {
      await expect(client.get({ url }), url).resolves.toEqual({ ok: true })
    }
    expect(recording.calls).toHaveLength(4)
    expect(store.getSession()).not.toBeNull()
  })

  it('匿名只放公共引导端点，登录后端点被客户端拒绝', async () => {
    const { store } = createTestStore({})
    const fetchMock = vi.fn()
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: fetchMock,
    })

    await expect(client.post({ url: AuthRoutes.QR_SCAN, data: {} })).rejects.toBeInstanceOf(
      MobileEndpointAccessError,
    )
    await expect(client.get({ url: '/system/user/mfa/totp/status' })).rejects.toBeInstanceOf(
      MobileEndpointAccessError,
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('小程序专属 / 浏览器 OAuth 端点对 mobile 载体恒拒绝', async () => {
    const { store } = createTestStore({ withSession: true })
    const fetchMock = vi.fn()
    const client = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: fetchMock,
    })

    for (const url of ['/auth/wechat/login', '/auth/oauth/github/url']) {
      await expect(client.post({ url, data: {} }), url).rejects.toBeInstanceOf(
        MobileEndpointAccessError,
      )
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('fetch-client：body RT 与刷新', () => {
  it('刷新响应只按载体接受并更新会话', async () => {
    const { store } = createTestStore({ withSession: true })
    const nextAt = accessTokenFor({
      clientType: 'mobile-app',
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
  })

  it('refresh 成功后 await 会话存储 flush（新 RT 先落盘）', async () => {
    const { store, flush } = createFlushStore({ withSession: true, withDevice: true })
    const nextAt = accessTokenFor({
      clientType: 'mobile-app',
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
    const { store } = createTestStore({ withSession: true })
    const nextAt = accessTokenFor({
      clientType: 'mobile-app',
      userName: 'tester',
    })
    let businessCalls = 0

    const { client, calls } = createClient(store, ({ url }) => {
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
    const { store } = createTestStore({ withSession: true })

    const { client } = createClient(store, () =>
      jsonResponse(
        success({
          accessToken: accessTokenFor({ clientType: 'admin-mobile' }),
          clientType: 'mobile-app',
        }),
      ),
    )

    await expect(client.refresh()).rejects.toThrow(/AT for admin-mobile/)
    expect(store.getSession()).toBeNull()
  })

  it('40122 即使发生在 refresh 也不清会话（能力拒绝不是会话终态）', async () => {
    const { store } = createTestStore({ withSession: true })
    const { client } = createClient(store, () =>
      jsonResponse(failure(40122, 'client not allowed'), 401),
    )

    await expect(client.refresh()).rejects.toMatchObject({ code: 40122 })
    expect(store.getSession()).not.toBeNull()
  })

  it('没有 RT 时 refresh 直接清态', async () => {
    const { store } = createTestStore({})
    const { client } = createClient(store, () => jsonResponse(success(true)))

    await expect(client.refresh()).rejects.toMatchObject({ code: 'MISSING_REFRESH_TOKEN' })
    expect(store.getSession()).toBeNull()
  })
})

describe('fetch-client：x-refresh-token（仅 MFA verify / AuthRefreshEntryGuard 入口闸）', () => {
  it('第二因子验证三端点带 RT jti（header）；refresh/signout 只走 body；普通请求与状态查询不带', async () => {
    const { store } = createTestStore({
      withSession: true,
      refreshToken: 'rt-jti-1',
    })
    const { client, calls } = createClient(store, () => jsonResponse(success(true)))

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
    const { store } = createTestStore({ withSession: true, refreshToken: '' })
    const { client, calls } = createClient(store, () => jsonResponse(success(true)))

    await client.post({ url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY, data: { code: '123456' } })

    const call = calls.find((item) => item.url.endsWith(SystemEndpointRoutes.USER_MFA_TOTP_VERIFY))!
    expect(headerOf(call, WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN)).toBeUndefined()
  })
})

describe('fetch-client：40109 / 40121 / 40112 / 40122 处理', () => {
  it('40109 先 best-effort signout（body RT）再清本地', async () => {
    const { store } = createTestStore({ withSession: true })
    const cleared = vi.fn()

    const { client, calls } = createClient(
      store,
      ({ url }) => {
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
    const { store } = createTestStore({ withSession: true })
    const cleared = vi.fn()

    const { client, calls } = createClient(
      store,
      ({ url }) => {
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
    const { store } = createTestStore({ withSession: true })
    const cleared = vi.fn()

    const { client } = createClient(
      store,
      () => jsonResponse(failure(40122, 'client not allowed'), 401),
      cleared,
    )

    await expect(
      client.post({ url: AuthRoutes.QR_SCAN, data: { ticket: 't'.repeat(43) } }),
    ).rejects.toMatchObject({ code: 40122 })

    expect(store.getSession()).not.toBeNull()
    expect(cleared).not.toHaveBeenCalled()
  })

  it('signout 失败也保证本地清态，并 await flush', async () => {
    const { store, flush } = createFlushStore({ withSession: true, withDevice: true })
    const { client } = createClient(store, () => jsonResponse(failure(50000, 'server error'), 500))

    await expect(client.signout()).resolves.toBeUndefined()
    expect(store.getSession()).toBeNull()
    // 设备 RSA 私钥是设备级：登出后保留（安全存储槽仍在）；只清会话级材料。
    expect(store.getDeviceRsaKey()).toBe('device-rsa-record')
    expect(store.getDeviceId()).toBe(`d1_${'a'.repeat(32)}`)
    expect(flush).toHaveBeenCalled()
  })

  it('终态 401 清态后 await flush', async () => {
    const { store, flush } = createFlushStore({ withSession: true, withDevice: true })
    const { client } = createClient(store, () =>
      jsonResponse(failure(40121, 'client mismatch'), 401),
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40121 })

    expect(store.getSession()).toBeNull()
    expect(flush).toHaveBeenCalled()
  })

  it('mfa verify 返回 40102：清会话并 await flush（登录页据此退回登录步骤）', async () => {
    const { store, flush } = createFlushStore({
      withSession: true,
      withDevice: true,
    })
    const cleared = vi.fn()
    const { client } = createClient(
      store,
      () => jsonResponse(failure(40102, 'refresh token expired'), 401),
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
    const { store } = createTestStore({})
    const { client } = createClient(store, () => jsonResponse(failure(40000, 'bad'), 400))

    await expect(client.post({ url: '/auth/otp/send', data: {} })).rejects.toEqual(
      expect.objectContaining({ name: 'FetchHttpError', code: 40000, message: 'bad' }),
    )
    await expect(
      client.post({ url: '/auth/otp/send', data: {} }).catch((error: unknown) => error),
    ).resolves.toBeInstanceOf(FetchHttpError)
  })
})
