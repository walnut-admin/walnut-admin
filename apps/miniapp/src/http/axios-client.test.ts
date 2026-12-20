import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import {
  AuthRoutes,
  ClientType,
  Locale,
  RequestHeaders,
  SecurityRoutes,
  SystemEndpointRoutes,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { Axios } from '@walnut/http/instance'
import { buildSignV2Raw } from '@walnut/sign-sdk/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAuthSession,
  clearDeviceId,
  getAccessToken,
  getAuthSession,
  getRefreshToken,
  setAuthSession,
  setDeviceId,
  setRefreshToken,
} from '@/api/auth-token'
import {
  configureMiniAppSignHandshake,
  getSignRecoveryRequirement,
  resetMiniAppSignHandshakeForTests,
} from '@/api/sign-handshake'
import { resetMiniAppAuthClientForTests } from '@/http/business/auth-client'
import { resetMiniAppSignRecoveryNavigationForTests } from '@/http/business/sign-recovery'
import { axiosInstance, httpClient, miniappAxiosConfig } from './axios-client'
import { MiniAppHttpError } from './http-client'

/**
 * axios 传输层的**接缝测试**：不 mock `axios` 模块（共享 vitest 预设 `isolate: false`，
 * 文件级 mock 会跨文件泄漏；且 `@walnut/http` 是 workspace 源码包，Node 侧加载时绕不过
 * Vite 的 mock 注册表），而是直接断言两件事：
 *   1. `@walnut/http` 的 `Axios` 构造参数 —— env baseURL + `validateStatus: () => true`，
 *      且 `responseInterceptors` 确实挂的是信封解包；
 *   2. 便捷方法把 url / method / data 原样交给实例（`vi.spyOn(axiosInstance, 'request')`）。
 */

type ResponseInterceptor = NonNullable<
  (typeof miniappAxiosConfig.transformers)['responseInterceptors']
>

function throughInterceptor(status: number, data: unknown, config?: Record<string, unknown>) {
  const interceptor = miniappAxiosConfig.transformers.responseInterceptors
  if (!interceptor) throw new Error('response interceptor not configured')

  return interceptor({ status, data, config } as unknown as Parameters<ResponseInterceptor>[0])
}

describe('axios-client（@walnut/http 实例 + 信封拦截器）', () => {
  it('实例配置带 env baseURL，并放行所有状态码给信封拦截器', () => {
    const { originalConfig } = miniappAxiosConfig

    expect(originalConfig.baseURL).toBe(import.meta.env.VITE_MINIAPP_API_BASE_URL)
    expect(originalConfig.validateStatus?.(200)).toBe(true)
    expect(originalConfig.validateStatus?.(404)).toBe(true)
    expect(originalConfig.validateStatus?.(502)).toBe(true)
  })

  it('非 2xx 响应经信封拦截器变成 MiniAppHttpError', async () => {
    await expect(throughInterceptor(502, '<html>oops</html>')).rejects.toMatchObject({
      name: 'MiniAppHttpError',
      code: 502,
      message: 'HTTP 502',
    } satisfies Partial<MiniAppHttpError>)
  })

  it('非 2xx 的 JSON 信封体仍会解析，错误码取后端业务码', async () => {
    await expect(throughInterceptor(400, '{"code":40000,"msg":"bad"}')).rejects.toMatchObject({
      name: 'MiniAppHttpError',
      code: 40000,
      message: 'bad',
    })
  })

  it('成功信封解包为业务 data，字符串体也解析', async () => {
    await expect(
      throughInterceptor(
        200,
        JSON.stringify({
          code: WalnutAdminConstAppResponseCode.SUCCESS,
          msg: 'ok',
          data: 42,
        }),
      ),
    ).resolves.toBe(42)
  })

  it('便捷方法把 url / method / data 原样交给 @walnut/http 实例', async () => {
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue(undefined)

    await httpClient.get({ url: '/system/locale/message/zh_CN' })
    await httpClient.post({ url: '/x', data: { a: 1 } })
    await httpClient.put({ url: '/y', data: { b: 2 } })
    await httpClient.delete({ url: '/z' })

    expect(requestSpy.mock.calls.map(([config]) => config)).toEqual([
      { url: '/system/locale/message/zh_CN', method: 'GET' },
      { url: '/x', method: 'POST', data: { a: 1 } },
      { url: '/y', method: 'PUT', data: { b: 2 } },
      { url: '/z', method: 'DELETE' },
    ])
  })
})

describe('迟到的 401 不清掉新会话（退出后快速重登 / signout 响应晚到）', () => {
  // Node 里没有 wx：setAuthSession 的空值写入会失败，store 用内存态兜底，
  // 正好让这些用例能控制「当前 token」而不需要 mock 微信全局。
  // 上一个 describe 的 `request` spy 会残留（isolate: false）：每个用例先恢复，
  beforeEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
  })

  const expiredEnvelope = JSON.stringify({
    code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    msg: 'expired',
  })
  const accessTokenExpiredEnvelope = JSON.stringify({
    code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    msg: 'access token expired',
  })

  it('40102 携带旧 AT ⇒ 保留当前（更新的）会话', async () => {
    setAuthSession({ accessToken: 'new-token', sessionKey: '', userName: 'fresh' })

    await expect(
      throughInterceptor(401, expiredEnvelope, {
        headers: { Authorization: 'Bearer old-token' },
      }),
    ).rejects.toMatchObject({ name: 'MiniAppHttpError' })

    expect(getAccessToken()).toBe('new-token')
  })

  it('40102 携带当前 AT ⇒ 清会话（正常过期路径）', async () => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })

    await expect(
      throughInterceptor(401, expiredEnvelope, {
        headers: { Authorization: 'Bearer current-token' },
      }),
    ).rejects.toMatchObject({ name: 'MiniAppHttpError' })

    expect(getAccessToken()).toBe('')
  })

  it('无 Authorization 的迟到 401（本地登出后的 best-effort signout）⇒ 不清新会话', async () => {
    setAuthSession({ accessToken: 'new-token', sessionKey: '', userName: 'fresh' })

    await expect(
      throughInterceptor(
        401,
        JSON.stringify({
          code: WalnutAdminConstAppResponseCode.UNAUTHORIZED,
          msg: 'unauthorized',
        }),
        { headers: {} },
      ),
    ).rejects.toMatchObject({ name: 'MiniAppHttpError' })

    expect(getAccessToken()).toBe('new-token')
  })

  it('40101 携带旧 AT ⇒ 不刷新（迟到响应不能拿旧 AT 冲掉新会话）', async () => {
    setAuthSession({ accessToken: 'new-token', sessionKey: '', userName: 'fresh' })
    const postSpy = vi.spyOn(axiosInstance, 'post')
    const requestSpy = vi.spyOn(axiosInstance, 'request')

    await expect(
      throughInterceptor(401, accessTokenExpiredEnvelope, {
        url: '/x',
        headers: { Authorization: 'Bearer old-token' },
      }),
    ).rejects.toMatchObject({ name: 'MiniAppHttpError' })

    expect(postSpy).not.toHaveBeenCalled()
    expect(requestSpy).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('new-token')
  })

  it('40101 携带当前 AT ⇒ 刷新一次并用新 AT 重放请求', async () => {
    setAuthSession({ accessToken: 'expired-token', sessionKey: '', userName: 'me' })
    setRefreshToken('current-jti')
    const postSpy = vi
      .spyOn(axiosInstance, 'post')
      .mockResolvedValue({ accessToken: 'refreshed-token', refreshToken: 'rotated-jti' })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('replayed')

    await expect(
      throughInterceptor(401, accessTokenExpiredEnvelope, {
        url: '/x',
        headers: { Authorization: 'Bearer expired-token' },
      }),
    ).resolves.toBe('replayed')

    expect(postSpy).toHaveBeenCalledWith({ url: AuthRoutes.REFRESH })
    expect(requestSpy).toHaveBeenCalledWith(
      expect.objectContaining({ url: '/x', __authRetried: true }),
    )
    expect(getAccessToken()).toBe('refreshed-token')
    expect(getRefreshToken()).toBe('rotated-jti')
  })

  it('刷新失败且 AT 未变 ⇒ 清会话（下一次进入被守卫拦到登录页）', async () => {
    setAuthSession({ accessToken: 'expired-token', sessionKey: '', userName: 'me' })
    setRefreshToken('current-jti')
    vi.spyOn(axiosInstance, 'post').mockRejectedValue(new Error('refresh failed'))

    await expect(
      throughInterceptor(401, accessTokenExpiredEnvelope, {
        url: '/x',
        headers: { Authorization: 'Bearer expired-token' },
      }),
    ).rejects.toThrow('refresh failed')

    expect(getAccessToken()).toBe('')
  })
})

describe('多端认证请求头（x-client-type / x-device-id / x-refresh-token）', () => {
  beforeEach(() => {
    clearAuthSession()
    clearDeviceId()
  })

  afterEach(() => {
    clearAuthSession()
    clearDeviceId()
  })

  /**
   * 小程序运行期由 `@wevu/web-apis` 把 fetch 落到 wx.request；单测不启动真实传输，
   * 用 axios 的 **adapter 替身**截获最终请求配置 —— 等价于断言 `wx.request` 收到的 header，
   * 且 CI 里不需要微信全局。
   */
  function createCapturingClient(
    captured: Array<{ url?: string; headers: Record<string, unknown> }>,
  ) {
    return new Axios({
      originalConfig: {
        baseURL: 'http://miniapp.test',
        validateStatus: () => true,
        adapter: async (config) => {
          captured.push({
            url: config.url,
            headers: config.headers as unknown as Record<string, unknown>,
          })

          return {
            data: JSON.stringify({
              code: WalnutAdminConstAppResponseCode.SUCCESS,
              msg: 'ok',
              data: 'ok',
            }),
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
          }
        },
      },
      transformers: miniappAxiosConfig.transformers,
    })
  }

  it('每笔业务请求都带 x-client-type: miniapp；未登记设备时不发 x-device-id', async () => {
    const captured: Array<{ url?: string; headers: Record<string, unknown> }> = []
    const client = createCapturingClient(captured)

    await client.get({ url: '/system/locale' })

    expect(captured).toHaveLength(1)
    expect(captured[0]?.headers[WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]).toBe(
      ClientType.MINIAPP,
    )
    expect(captured[0]?.headers[WalnutAdminConstAuthHeaderKeys.DEVICE_ID]).toBeUndefined()
    // 服务端 LanguageMiddleware 依赖该头选择欢迎消息 / OTP 邮件语言。
    expect(captured[0]?.headers['Accept-Language']).toBe(Locale.zh_CN)
  })

  it('语言偏好为 en_US 时 Accept-Language 跟随（单测注入 storage）', async () => {
    vi.stubGlobal('wx', {
      getStorageSync: (key: string) => (key === 'WALNUT_MINI_LOCALE' ? Locale.en_US : ''),
    })
    try {
      const captured: Array<{ url?: string; headers: Record<string, unknown> }> = []
      const client = createCapturingClient(captured)

      await client.get({ url: '/system/locale' })

      expect(captured[0]?.headers['Accept-Language']).toBe(Locale.en_US)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('设备登记后所有请求带 x-device-id', async () => {
    setDeviceId('d1_test_device')
    const captured: Array<{ url?: string; headers: Record<string, unknown> }> = []
    const client = createCapturingClient(captured)

    await client.get({ url: '/system/locale' })

    expect(captured[0]?.headers[WalnutAdminConstAuthHeaderKeys.DEVICE_ID]).toBe('d1_test_device')
  })

  it('rT 只随刷新 / 登出 / 第二因子验证（轮换 RT 入口闸）发送，普通业务请求不携带', async () => {
    setDeviceId('d1_test_device')
    setRefreshToken('jti_test')
    const captured: Array<{ url?: string; headers: Record<string, unknown> }> = []
    const client = createCapturingClient(captured)

    await client.get({ url: '/system/locale' })
    await client.get({ url: AuthRoutes.MFA_STATUS })
    await client.post({ url: AuthRoutes.REFRESH })
    await client.post({ url: AuthRoutes.SIGNOUT })
    await client.post({ url: AuthRoutes.MFA_VERIFY, data: { trusted: false } })
    await client.post({
      url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
      data: { code: '123456', trusted: false },
    })
    await client.post({
      url: SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_VERIFY,
      data: { trusted: false, response: {} },
    })

    expect(captured[0]?.headers[WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]).toBeUndefined()
    expect(captured[1]?.headers[WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]).toBeUndefined()
    for (const index of [2, 3, 4, 5, 6]) {
      expect(captured[index]?.headers[WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]).toBe(
        'jti_test',
      )
    }
    expect(captured[2]?.url).toBe(AuthRoutes.REFRESH)
    // 每笔请求都必须声明端与设备。
    for (const request of captured) {
      expect(request.headers[WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]).toBe(ClientType.MINIAPP)
      expect(request.headers[WalnutAdminConstAuthHeaderKeys.DEVICE_ID]).toBe('d1_test_device')
    }
  })

  it('signout 显式快照头：store 已无 AT/RT 时拦截器不覆盖，RT/AT 原样发出并附端 / 设备', async () => {
    // 页面顺序：signout() 同步快照 → clearAuthSession() → 请求才进入拦截器。
    // 这里 store 无任何 token，只有请求配置里的显式快照头。
    setDeviceId('d1_signout_device')
    const captured: Array<{ url?: string; headers: Record<string, unknown> }> = []
    const client = createCapturingClient(captured)

    await client.post({
      url: AuthRoutes.SIGNOUT,
      headers: {
        [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: 'rt-snapshot',
        [RequestHeaders.AUTHORIZATION]: 'Bearer at-snapshot',
      },
    })

    expect(captured).toHaveLength(1)
    const headers = captured[0]?.headers ?? {}
    expect(headers[WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]).toBe('rt-snapshot')
    expect(headers[RequestHeaders.AUTHORIZATION]).toBe('Bearer at-snapshot')
    // 设备 / 端声明仍由拦截器补齐（服务端 `@CapFree('native')` 要核对 RT 行 + 设备）。
    expect(headers[WalnutAdminConstAuthHeaderKeys.DEVICE_ID]).toBe('d1_signout_device')
    expect(headers[WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]).toBe(ClientType.MINIAPP)
    // SIGNOUT 是 SignFree：不附签名头（也不因无 AT 触发 signKey 签发）。
    expect(headers[RequestHeaders.SIGN]).toBeUndefined()
  })
})

describe('40120 刷新与 40121-40124 终态登出', () => {
  beforeEach(() => {
    clearAuthSession()
    clearDeviceId()
  })

  afterEach(() => {
    clearAuthSession()
    clearDeviceId()
  })

  const authzVersionStaleEnvelope = JSON.stringify({
    code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    msg: 'authz version stale',
  })

  function envelope(code: number) {
    return JSON.stringify({ code, msg: `code ${code}` })
  }

  it('40120 携带当前 AT ⇒ 刷新一次、替换 RT 并重放', async () => {
    setAuthSession({ accessToken: 'stale-token', sessionKey: '', userName: 'me' })
    setRefreshToken('old-jti')
    const postSpy = vi
      .spyOn(axiosInstance, 'post')
      .mockResolvedValue({ accessToken: 'fresh-token', refreshToken: 'new-jti' })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('replayed')

    await expect(
      throughInterceptor(401, authzVersionStaleEnvelope, {
        url: '/x',
        headers: { Authorization: 'Bearer stale-token' },
      }),
    ).resolves.toBe('replayed')

    expect(postSpy).toHaveBeenCalledWith({ url: AuthRoutes.REFRESH })
    expect(requestSpy).toHaveBeenCalledWith(
      expect.objectContaining({ url: '/x', __authRetried: true }),
    )
    expect(getAccessToken()).toBe('fresh-token')
    expect(getRefreshToken()).toBe('new-jti')
  })

  it.each([40101, 40102, 40120])('刷新请求自身返回 %i ⇒ 清 AT/RT 且不再重试', async (code) => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })
    setRefreshToken('current-jti')
    vi.stubGlobal('wx', { reLaunch: vi.fn() })
    const postSpy = vi.spyOn(axiosInstance, 'post')

    await expect(
      throughInterceptor(401, envelope(code), {
        url: AuthRoutes.REFRESH,
        headers: { Authorization: 'Bearer current-token' },
      }),
    ).rejects.toMatchObject({ code })

    expect(postSpy).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
  })

  it.each([
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH, true],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED, false],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED, false],
  ])('终态错误 %i ⇒ 清 AT/RT 并 reLaunch 登录页（撤会话=%s）', async (code, shouldRevoke) => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })
    setRefreshToken('current-jti')
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const postSpy = vi.spyOn(axiosInstance, 'post').mockResolvedValue(true)

    await expect(
      throughInterceptor(401, envelope(code), {
        url: '/x',
        headers: { Authorization: 'Bearer current-token' },
      }),
    ).rejects.toMatchObject({ code })

    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })

    if (shouldRevoke) {
      // 撤会话传输带 endSession:'none'（防 signout 自身终态重入 endSession 死锁）。
      expect(postSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          url: AuthRoutes.SIGNOUT,
          _walnut: { policy: { endSession: 'none', notify: 'none' } },
        }),
      )
    } else {
      expect(postSpy).not.toHaveBeenCalled()
    }
    // 任何终态错误都不得再走刷新。
    expect(postSpy.mock.calls.map(([config]) => config.url)).not.toContain(AuthRoutes.REFRESH)
  })

  it.each([
    AuthRoutes.MFA_STATUS,
    AuthRoutes.MFA_VERIFY,
    SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
    AuthRoutes.QR_SCAN,
    AuthRoutes.QR_CONFIRM,
  ])('40122 来自能力探测端点 %s ⇒ 原样抛给页面，不清会话 / 不 reLaunch', async (url) => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })
    setRefreshToken('current-jti')
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const postSpy = vi.spyOn(axiosInstance, 'post').mockResolvedValue(true)

    await expect(
      throughInterceptor(
        401,
        envelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED),
        { url, headers: { Authorization: 'Bearer current-token' } },
      ),
    ).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    })

    expect(getAccessToken()).toBe('current-token')
    expect(getRefreshToken()).toBe('current-jti')
    expect(reLaunch).not.toHaveBeenCalled()
    expect(postSpy).not.toHaveBeenCalled()
  })

  it('40122 来自普通业务请求 ⇒ 保留会话 / sessionKey，不清态也不撤会话', async () => {
    setAuthSession({ accessToken: 'current-token', sessionKey: 'sk-keep', userName: 'me' })
    setRefreshToken('current-jti')
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const postSpy = vi.spyOn(axiosInstance, 'post').mockResolvedValue(true)

    await expect(
      throughInterceptor(
        401,
        envelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED),
        { url: '/system/locale', headers: { Authorization: 'Bearer current-token' } },
      ),
    ).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    })

    expect(getAccessToken()).toBe('current-token')
    expect(getRefreshToken()).toBe('current-jti')
    expect(getAuthSession()?.sessionKey).toBe('sk-keep')
    expect(reLaunch).not.toHaveBeenCalled()
    expect(postSpy).not.toHaveBeenCalled()
  })

  it('刷新请求返回 40122 ⇒ 保留会话（能力拒绝不是终态）', async () => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })
    setRefreshToken('current-jti')
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    await expect(
      throughInterceptor(
        401,
        envelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED),
        {
          url: AuthRoutes.REFRESH,
          headers: { Authorization: 'Bearer current-token' },
        },
      ),
    ).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    })

    expect(getAccessToken()).toBe('current-token')
    expect(getRefreshToken()).toBe('current-jti')
    expect(reLaunch).not.toHaveBeenCalled()
  })

  it('40101 触发的刷新本身拿到 40122 ⇒ 不清会话', async () => {
    setAuthSession({ accessToken: 'expired-token', sessionKey: '', userName: 'me' })
    setRefreshToken('current-jti')
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    vi.spyOn(axiosInstance, 'post').mockRejectedValue(
      new MiniAppHttpError(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
        'client not allowed',
      ),
    )

    await expect(
      throughInterceptor(
        401,
        envelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED),
        { url: '/x', headers: { Authorization: 'Bearer expired-token' } },
      ),
    ).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    })

    expect(getAccessToken()).toBe('expired-token')
    expect(getRefreshToken()).toBe('current-jti')
    expect(reLaunch).not.toHaveBeenCalled()
  })
})

describe('40109 重复认证：撤旧 RT 后清态回登录', () => {
  beforeEach(() => {
    clearAuthSession()
    clearDeviceId()
  })

  afterEach(() => {
    clearAuthSession()
    clearDeviceId()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function envelope(code: number) {
    return JSON.stringify({ code, msg: `code ${code}` })
  }

  it('40109 携带当前 AT ⇒ 先 signout 撤服务端 RT，再清 AT/RT 回登录', async () => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })
    setRefreshToken('stale-jti')
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const postSpy = vi.spyOn(axiosInstance, 'post').mockResolvedValue(true)

    await expect(
      throughInterceptor(
        401,
        envelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH),
        {
          url: '/x',
          headers: { Authorization: 'Bearer current-token' },
        },
      ),
    ).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH,
    })

    // 只发一次 signout，绝不重试登录 / 刷新（否则 40109 会变成循环）
    expect(postSpy).toHaveBeenCalledTimes(1)
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        url: AuthRoutes.SIGNOUT,
        _walnut: { policy: { endSession: 'none', notify: 'none' } },
      }),
    )
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('无 RT 可撤 ⇒ 不发 signout，直接清本地回登录', async () => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const postSpy = vi.spyOn(axiosInstance, 'post')

    await expect(
      throughInterceptor(
        401,
        envelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH),
        {
          url: '/x',
          headers: { Authorization: 'Bearer current-token' },
        },
      ),
    ).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH,
    })

    expect(postSpy).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('signout 自身返回 40109 ⇒ 不再递归撤会话，只清本地', async () => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })
    setRefreshToken('stale-jti')
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const postSpy = vi.spyOn(axiosInstance, 'post')

    await expect(
      throughInterceptor(
        401,
        envelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH),
        {
          url: AuthRoutes.SIGNOUT,
          headers: { Authorization: 'Bearer current-token' },
        },
      ),
    ).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH,
    })

    expect(postSpy).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })
})

describe('miniapp 浏览器式签名通道（自动握手 / 40112·40113 自愈 / 40122 / 旧 signKey 不调用）', () => {
  interface CapturedRequest {
    url?: string
    method?: string
    headers: Record<string, unknown>
    data?: unknown
  }

  function envelope(data: unknown): string {
    return JSON.stringify({ code: WalnutAdminConstAppResponseCode.SUCCESS, msg: 'ok', data })
  }

  function errorEnvelope(code: number): string {
    return JSON.stringify({ code, msg: `code ${code}` })
  }

  const AES_KEY = 'aes-key-from-server'
  const SESSION_KEY = 'sk-sign-session-1'
  const HKDF_INFO = 'walnut-admin-api-sign-v1'

  /** 假设备端 + 假握手服务端（记录 challenge→initial→aes-key 调用顺序；不做真实 keygen）。 */
  function installFakeHandshake(options: { aesKey?: string; challengeError?: unknown } = {}) {
    const handshakeCalls: Array<{ url: string; data?: unknown }> = []
    configureMiniAppSignHandshake({
      post: async (config) => {
        handshakeCalls.push(config)
        if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
          if (options.challengeError !== undefined) throw options.challengeError
          return {
            challengeId: 'challenge-id-1',
            challenge: 'Y2hhbGxlbmdl',
            expiresAt: Date.now() + 120_000,
          }
        }
        if (config.url === SecurityRoutes.SIGN_INITIAL) return true
        if (config.url === SecurityRoutes.SIGN_AES_KEY) {
          return { aesKey: 'ZW5jcnlwdGVk', hkdfInfo: HKDF_INFO }
        }
        throw new Error(`unexpected handshake url: ${config.url}`)
      },
      devicePort: {
        ensure: async () => ({
          publicKeyPem: '-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----',
          decryptChallenge: async () => 'nonce-from-challenge',
          decryptResponseField: async () => options.aesKey ?? AES_KEY,
        }),
      },
    })
    return handshakeCalls
  }

  /**
   * 真实拦截器 + adapter 替身：等价于「wx.request 收到的最终 header」。
   * 握手 / sign-free 用 installFakeHandshake；业务请求重放继续走完整签名链。
   */
  function createSigningClient(
    handler: (
      config: CapturedRequest,
      previous: CapturedRequest[],
    ) => {
      status: number
      data: string
    },
  ) {
    const captured: CapturedRequest[] = []
    let sourceClient: Axios | null = null

    const client = new Axios({
      originalConfig: {
        baseURL: 'http://miniapp.test',
        validateStatus: () => true,
        adapter: async (config) => {
          const request: CapturedRequest = {
            url: config.url,
            method: config.method,
            headers: { ...(config.headers as unknown as Record<string, unknown>) },
            data: config.data,
          }
          const previous = [...captured]
          captured.push(request)
          const result = handler(request, previous)
          return {
            status: result.status,
            statusText: '',
            headers: {},
            config,
            data: result.data,
          }
        },
      },
      transformers: miniappAxiosConfig.transformers,
    })
    sourceClient = client
    void sourceClient

    vi.spyOn(axiosInstance, 'request').mockImplementation(((config: { url?: string }) =>
      client.request(config as never)) as never)

    return { client, captured }
  }

  beforeEach(() => {
    clearAuthSession()
    clearDeviceId()
    resetMiniAppAuthClientForTests()
    resetMiniAppSignHandshakeForTests()
    setDeviceId('d1_sign_device')
    setAuthSession({ accessToken: 'at-sign', sessionKey: SESSION_KEY, userName: 'me' })
  })

  afterEach(() => {
    clearAuthSession()
    clearDeviceId()
    resetMiniAppAuthClientForTests()
    resetMiniAppSignHandshakeForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('已登录业务请求自动握手并带 Sign v2 四头（X-Sign-Version: 2 + v2.<kid>.<hmac>），无旧头', async () => {
    const handshakeCalls = installFakeHandshake()
    const { client, captured } = createSigningClient(() => ({
      status: 200,
      data: envelope('ok'),
    }))

    await expect(
      client.get({ url: AuthRoutes.WECHAT_STATUS, params: { a: 1, b: 'x y' } }),
    ).resolves.toBe('ok')

    expect(handshakeCalls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
    expect(captured).toHaveLength(1)
    const sent = captured[0]!
    const headers = sent.headers
    expect(headers['X-Sign']).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
    expect(headers['X-Sign-Version']).toBe('2')
    expect(headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(headers['X-Timestamp']).toBe(String(Number(headers['X-Timestamp'])))
    expect(headers).not.toHaveProperty('X-Sign-Mode')
    expect(headers).not.toHaveProperty('X-Sign-Key-Id')
    expect(headers[WalnutAdminConstAuthHeaderKeys.DEVICE_ID]).toBe('d1_sign_device')
    expect(headers[WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]).toBe(ClientType.MINIAPP)

    // 与 server SignGuard v2 的 canonical / HKDF(epoch) / HMAC 同向量（UA 固定 MINIAPP_SIGN_UA，query 为 wire 序列化）。
    const timestamp = Number(headers['X-Timestamp'])
    const nonce = String(headers['X-Nonce'])
    const epoch = Math.floor(timestamp / (12 * 60 * 60 * 1000))
    const kid = `e${epoch}`
    const raw = buildSignV2Raw({
      method: 'GET',
      path: AuthRoutes.WECHAT_STATUS,
      query: 'a=1&b=x%20y',
      bodySha256Hex: createHash('sha256').update('').digest('hex'),
      timestamp,
      nonce,
      kid,
      ua: 'walnut-miniapp',
    })
    expect(headers['X-Sign']).toBe(`v2.${kid}.${dualFactorSign(raw, SESSION_KEY, AES_KEY, epoch)}`)

    // 第二次请求命中内存 aesKey / sessionKey 缓存：不再握手，只换 nonce / timestamp 重签。
    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).resolves.toBe('ok')
    expect(handshakeCalls).toHaveLength(3)
    expect(captured).toHaveLength(2)
    expect(captured[1]!.headers['X-Nonce']).not.toBe(headers['X-Nonce'])
  })

  it('sign-free 端点（设备登记等）不带 X-Sign，也不触发握手', async () => {
    const handshakeCalls = installFakeHandshake()
    const { client, captured } = createSigningClient(() => ({
      status: 200,
      data: envelope({ deviceId: 'd1_sign_device' }),
    }))

    await client.post({ url: SystemEndpointRoutes.DEVICE_INITIAL, data: {} })

    expect(handshakeCalls).toHaveLength(0)
    expect(captured).toHaveLength(1)
    expect(captured[0]!.headers).not.toHaveProperty('X-Sign')
    expect(captured[0]!.headers).not.toHaveProperty('X-Nonce')
    expect(captured[0]!.headers).not.toHaveProperty('X-Timestamp')
  })

  it('40112：失效内存 aesKey → 重新握手（challenge→initial→aes-key）→ 重放一次成功', async () => {
    const handshakeCalls = installFakeHandshake()
    let attempts = 0
    const { client, captured } = createSigningClient(() => {
      attempts += 1
      if (attempts === 1) {
        return {
          status: 401,
          data: errorEnvelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE),
        }
      }
      return { status: 200, data: envelope('recovered') }
    })

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).resolves.toBe('recovered')
    expect(attempts).toBe(2)
    expect(captured).toHaveLength(2)
    expect(captured[1]!.headers['X-Nonce']).not.toBe(captured[0]!.headers['X-Nonce'])
    expect(handshakeCalls.filter((call) => call.url === SecurityRoutes.SIGN_AES_KEY)).toHaveLength(
      2,
    )
    expect(getAccessToken()).toBe('at-sign')
  })

  it('40113：同样失效 aesKey 重取 → 重放一次成功（不无限重放）', async () => {
    const handshakeCalls = installFakeHandshake()
    let attempts = 0
    const { client } = createSigningClient(() => {
      attempts += 1
      if (attempts === 1) {
        return {
          status: 401,
          data: errorEnvelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE),
        }
      }
      return { status: 200, data: envelope('recovered') }
    })

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).resolves.toBe('recovered')
    expect(attempts).toBe(2)
    expect(handshakeCalls.filter((call) => call.url === SecurityRoutes.SIGN_AES_KEY)).toHaveLength(
      2,
    )
    expect(getAccessToken()).toBe('at-sign')
  })

  it('40112 连续两次 ⇒ 预算耗尽清会话回登录（不无限重放、不降级明文）', async () => {
    const reLaunch = vi.fn()
    stubWxForSigning(reLaunch)
    installFakeHandshake()
    let attempts = 0
    const { client } = createSigningClient(() => {
      attempts += 1
      return {
        status: 401,
        data: errorEnvelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE),
      }
    })

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    })

    expect(attempts).toBe(2)
    expect(getAccessToken()).toBe('')
    expect(getAuthSession()).toBeNull()
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('40122（能力拒绝）⇒ 保留会话、不重试、不降级', async () => {
    installFakeHandshake()
    let attempts = 0
    const { client } = createSigningClient(() => {
      attempts += 1
      return {
        status: 401,
        data: errorEnvelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED),
      }
    })
    const reLaunch = vi.fn()
    stubWxForSigning(reLaunch)

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    })
    expect(attempts).toBe(1)
    expect(getAccessToken()).toBe('at-sign')
    expect(getAuthSession()?.sessionKey).toBe(SESSION_KEY)
    expect(reLaunch).not.toHaveBeenCalled()
  })

  it('设备 RSA 尚不可用（存储/随机池失败）⇒ 不签不发（fail-closed，无 X-Sign 的请求不出网）', async () => {
    installFakeHandshake({ challengeError: new Error('challenge unavailable') })
    const { client, captured } = createSigningClient(() => ({
      status: 200,
      data: envelope('should-not-happen'),
    }))

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).rejects.toThrow(
      'challenge unavailable',
    )
    expect(captured).toHaveLength(0)
    expect(getAccessToken()).toBe('at-sign')
  })

  it('旧会话缺 sessionKey（升级前仅内存）⇒ 清态要求重新登录，不单因子 / 不 signKey', async () => {
    installFakeHandshake()
    setAuthSession({ accessToken: 'at-sign', sessionKey: '', userName: 'me' })
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const { client, captured } = createSigningClient(() => ({
      status: 200,
      data: envelope('should-not-happen'),
    }))

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    })
    expect(captured).toHaveLength(0)
    expect(getAccessToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('全程不调用旧 /sign/miniapp/key，也不发旧 v1 签名头（旧 signKey 通道已删除）', async () => {
    const handshakeCalls = installFakeHandshake()
    const { client, captured } = createSigningClient(() => ({
      status: 200,
      data: envelope('ok'),
    }))

    await client.get({ url: AuthRoutes.WECHAT_STATUS })

    const legacyPath = '/security/sign/miniapp/key'
    expect(handshakeCalls.some((call) => call.url === legacyPath)).toBe(false)
    expect(captured.some((request) => request.url === legacyPath)).toBe(false)
    for (const request of captured) {
      expect(request.headers?.['x-sign-mode']).toBeUndefined()
      expect(request.headers?.['x-sign-key-id']).toBeUndefined()
    }
  })

  it('40012（server 丢客户端公钥）⇒ recoverCrypto 重新 PoP 登记（challenge→initial）→ 重放一次成功', async () => {
    const handshakeCalls = installFakeHandshake()
    let attempts = 0
    const { client } = createSigningClient(() => {
      attempts += 1
      if (attempts === 1) {
        return {
          status: 400,
          data: errorEnvelope(WalnutAdminConstAppResponseCode.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND),
        }
      }
      return { status: 200, data: envelope('recovered-40012') }
    })

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).resolves.toBe('recovered-40012')
    expect(attempts).toBe(2)
    // 初始握手 1 轮 + 40012 重新登记 1 轮；重新登记只 challenge+initial（aesKey 仍缓存）。
    expect(handshakeCalls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
    ])
    expect(getAccessToken()).toBe('at-sign')
  })

  it('r2-B 丢钥：old-key-proof-required → SIGN_RESET 走真实握手层且不自等待（reset 免签、不 step-up）', async () => {
    // 握手 transport 真的走 business 层（同 layer.ts 的 getClient().post）；reset 若仍走签名
    // 策略，prepare 会再 ensureSignMaterial → 等外层仍在飞的握手 → 自死锁（F2 前会超时）。
    const captured: CapturedRequest[] = []
    let challengeCount = 0
    let resetCount = 0

    const client = new Axios({
      originalConfig: {
        baseURL: 'http://miniapp.test',
        validateStatus: () => true,
        adapter: async (config) => {
          captured.push({
            url: config.url,
            method: config.method,
            headers: { ...(config.headers as unknown as Record<string, unknown>) },
            data: config.data,
          })
          let data: string
          if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
            challengeCount += 1
            data = envelope({
              challengeId: `ch_${challengeCount}`,
              challenge: 'Y2hhbGxlbmdl',
              expiresAt: Date.now() + 60_000,
              // 首次 challenge：服务端仍登记旧公钥 → 要求旧私钥 proof；reset 后的登记不再带。
              ...(challengeCount === 1 ? { previousChallenge: 'b2xkLWNoYWxsZW5nZQ==' } : {}),
            })
          } else if (config.url === SecurityRoutes.SIGN_RESET) {
            resetCount += 1
            data = envelope(true)
          } else if (config.url === SecurityRoutes.SIGN_INITIAL) {
            data = envelope(true)
          } else if (config.url === SecurityRoutes.SIGN_AES_KEY) {
            data = envelope({ aesKey: 'ZW5jcnlwdGVk', hkdfInfo: HKDF_INFO })
          } else {
            data = envelope('old-key-recovered')
          }
          return { status: 200, statusText: 'OK', headers: {}, config, data }
        },
      },
      transformers: miniappAxiosConfig.transformers,
    })

    // 与 createSigningClient 相同的单例接线：layer 里的 getClient() 单例被指到本测试 client。
    vi.spyOn(axiosInstance, 'request').mockImplementation(((config: { url?: string }) =>
      client.request(config as never)) as never)
    configureMiniAppSignHandshake({
      post: (config) => axiosInstance.post(config as never),
      devicePort: {
        ensure: async () => ({
          publicKeyPem: '-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----',
          decryptChallenge: async (challenge: string) => {
            if (challenge === 'b2xkLWNoYWxsZW5nZQ==') throw new Error('old private key is gone')
            return 'nonce-from-challenge'
          },
          decryptResponseField: async () => AES_KEY,
        }),
      },
    })

    // 回归（reset 走签名策略）时这里会自等待超时；给 15s 上限让根因可读。
    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).resolves.toBe('old-key-recovered')

    expect(resetCount).toBe(1) // old-key-proof-required → 只 reset 一次，不循环
    expect(challengeCount).toBe(2) // 丢钥登记失败 + reset 后首次登记
    const headerOf = (headers: Record<string, unknown>, name: string): unknown => {
      const entry = Object.entries(headers).find(
        ([key]) => key.toLowerCase() === name.toLowerCase(),
      )
      return entry?.[1]
    }

    const resets = captured.filter((request) => request.url === SecurityRoutes.SIGN_RESET)
    expect(resets).toHaveLength(1)
    // reset 必须免签：签名通道正坏着；但仍带当前 AT（服务端校验 AT + 设备绑定 + 高敏验证）。
    expect(headerOf(resets[0]!.headers, 'x-sign')).toBeUndefined()
    expect(headerOf(resets[0]!.headers, 'x-sign-version')).toBeUndefined()
    expect(headerOf(resets[0]!.headers, 'authorization')).toBe('Bearer at-sign')
    // 不能因为 reset 的 40119 走通用 step-up 页（无 challengeId）：reset 响应是 20000 成功；
    // policy 断言在 miniapp-business.test / 此处的 stepUpRetry 由端点表直接覆盖。

    const business = captured.filter((request) => request.url === AuthRoutes.WECHAT_STATUS)
    expect(business).toHaveLength(1)
    expect(headerOf(business[0]!.headers, 'x-sign-version')).toBe('2')
    expect(headerOf(business[0]!.headers, 'x-sign')).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
    // reset 后重新拿 aesKey（只取一次）→ 业务请求签名成功。
    expect(captured.filter((request) => request.url === SecurityRoutes.SIGN_AES_KEY)).toHaveLength(
      1,
    )
  }, 15_000)

  it('r2-B reset 40119：真实握手层 → 恢复需求 + 导航恢复页；同一会话不再自动 reset；重新登录后自动 reset 成功', async () => {
    resetMiniAppSignRecoveryNavigationForTests()
    const navigateTo = vi.fn()
    // 业务请求会走真实签名（nonce 从 wx 随机池取）→ 用统一 stub（含 getRandomValues）。
    stubWxForSigning(vi.fn(), { navigateTo })

    const captured: CapturedRequest[] = []
    let challengeCount = 0
    let resetCount = 0
    let resetDeniedOnce = true
    let resetSucceeded = false

    const client = new Axios({
      originalConfig: {
        baseURL: 'http://miniapp.test',
        validateStatus: () => true,
        adapter: async (config) => {
          captured.push({
            url: config.url,
            method: config.method,
            headers: { ...(config.headers as unknown as Record<string, unknown>) },
            data: config.data,
          })
          const respond = (status: number, data: string) => ({
            status,
            statusText: 'OK',
            headers: {},
            config,
            data,
          })
          if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
            challengeCount += 1
            return respond(
              200,
              envelope({
                challengeId: `ch_${challengeCount}`,
                challenge: 'Y2hhbGxlbmdl',
                expiresAt: Date.now() + 60_000,
                // reset 成功前服务端一直登记着旧公钥 → 每次 challenge 都要求旧 proof。
                ...(resetSucceeded ? {} : { previousChallenge: 'b2xkLWNoYWxsZW5nZQ==' }),
              }),
            )
          }
          if (config.url === SecurityRoutes.SIGN_RESET) {
            resetCount += 1
            if (resetDeniedOnce) {
              resetDeniedOnce = false
              return respond(
                401,
                JSON.stringify({
                  code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
                  msg: '敏感操作需要确认',
                  data: null,
                  meta: { availableMethods: ['mfa'], preferredMethod: 'mfa' },
                }),
              )
            }
            resetSucceeded = true
            return respond(200, envelope(true))
          }
          if (config.url === SecurityRoutes.SIGN_INITIAL) return respond(200, envelope(true))
          if (config.url === SecurityRoutes.SIGN_AES_KEY) {
            return respond(200, envelope({ aesKey: 'ZW5jcnlwdGVk', hkdfInfo: HKDF_INFO }))
          }
          return respond(200, envelope('recovered-40119'))
        },
      },
      transformers: miniappAxiosConfig.transformers,
    })

    vi.spyOn(axiosInstance, 'request').mockImplementation(((config: { url?: string }) =>
      client.request(config as never)) as never)
    configureMiniAppSignHandshake({
      post: (config) => axiosInstance.post(config as never),
      devicePort: {
        ensure: async () => ({
          publicKeyPem: '-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----',
          decryptChallenge: async (challenge: string) => {
            if (challenge === 'b2xkLWNoYWxsZW5nZQ==') throw new Error('old private key is gone')
            return 'nonce-from-challenge'
          },
          decryptResponseField: async () => AES_KEY,
        }),
      },
    })

    // 1) 自动 reset 被服务端拒（40119）：错误原样抛出，恢复需求被记录，导航到恢复页。
    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      path: SecurityRoutes.SIGN_RESET,
    })
    expect(resetCount).toBe(1)
    expect(challengeCount).toBe(1)
    expect(getSignRecoveryRequirement()).toEqual({
      reason: 'step-up-required',
      availableMethods: ['mfa'],
      code: 40119,
    })
    await vi.waitFor(() => expect(navigateTo).toHaveBeenCalledTimes(1))
    expect(navigateTo).toHaveBeenCalledWith({ url: '/pages/sign-recovery/index' })
    expect(captured.filter((request) => request.url === AuthRoutes.WECHAT_STATUS)).toHaveLength(0)

    // 2) 同一会话再次需要旧 proof：不再打 SIGN_RESET（防烧 8 次/60s 限流），抛同形 40119。
    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).rejects.toMatchObject({
      code: 40119,
      path: SecurityRoutes.SIGN_RESET,
      meta: { availableMethods: ['mfa'] },
    })
    expect(resetCount).toBe(1)
    expect(challengeCount).toBe(2)
    expect(navigateTo).toHaveBeenCalledTimes(1) // 去抖：并发/连续失败只导航一次

    // 3) 重新登录（新 sessionKey）→ 闸门解除 → 自动 reset 成功 → 首次登记 → 业务请求签名成功。
    setAuthSession({ accessToken: 'at-sign', sessionKey: 'sk-sign-session-2', userName: 'me' })
    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).resolves.toBe('recovered-40119')
    expect(resetCount).toBe(2)
    expect(getSignRecoveryRequirement()).toBeNull()
    expect(captured.filter((request) => request.url === AuthRoutes.WECHAT_STATUS)).toHaveLength(1)
    expect(captured.filter((request) => request.url === SecurityRoutes.SIGN_AES_KEY)).toHaveLength(
      1,
    )
  }, 15_000)

  it('暖会话 40113：响应路径重握手 → old-key → 自动 reset 40119 → 恢复页自动导航（同会话不重复）', async () => {
    resetMiniAppSignRecoveryNavigationForTests()
    const navigateTo = vi.fn()
    stubWxForSigning(vi.fn(), { navigateTo })

    const captured: CapturedRequest[] = []
    let challengeCount = 0
    let resetCount = 0
    let statusAttempts = 0
    let now = 6_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const client = new Axios({
      originalConfig: {
        baseURL: 'http://miniapp.test',
        validateStatus: () => true,
        adapter: async (config) => {
          captured.push({
            url: config.url,
            method: config.method,
            headers: { ...(config.headers as unknown as Record<string, unknown>) },
            data: config.data,
          })
          const respond = (status: number, data: string) => ({
            status,
            statusText: 'OK',
            headers: {},
            config,
            data,
          })
          if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
            challengeCount += 1
            return respond(
              200,
              envelope({
                challengeId: `ch_${challengeCount}`,
                challenge: 'Y2hhbGxlbmdl',
                expiresAt: now + 60_000,
                // 第一次（首次业务请求 prepare）正常登记；40113 后的 force 重握手带 previousChallenge。
                ...(challengeCount === 1 ? {} : { previousChallenge: 'b2xkLWNoYWxsZW5nZQ==' }),
              }),
            )
          }
          if (config.url === SecurityRoutes.SIGN_RESET) {
            resetCount += 1
            return respond(
              401,
              JSON.stringify({
                code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
                msg: '敏感操作需要确认',
                data: null,
                meta: { availableMethods: ['mfa'], preferredMethod: 'mfa' },
              }),
            )
          }
          if (config.url === SecurityRoutes.SIGN_INITIAL) return respond(200, envelope(true))
          if (config.url === SecurityRoutes.SIGN_AES_KEY) {
            return respond(200, envelope({ aesKey: 'ZW5jcnlwdGVk', hkdfInfo: HKDF_INFO }))
          }
          if (config.url === AuthRoutes.WECHAT_STATUS) {
            statusAttempts += 1
            if (statusAttempts === 1) return respond(200, envelope('warm-ok'))
            return respond(
              401,
              JSON.stringify({
                code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
                msg: 'signature expired',
              }),
            )
          }
          return respond(200, envelope('other'))
        },
      },
      transformers: miniappAxiosConfig.transformers,
    })

    vi.spyOn(axiosInstance, 'request').mockImplementation(((config: { url?: string }) =>
      client.request(config as never)) as never)
    configureMiniAppSignHandshake({
      post: (config) => axiosInstance.post(config as never),
      devicePort: {
        ensure: async () => ({
          publicKeyPem: '-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----',
          decryptChallenge: async (challenge: string) => {
            if (challenge === 'b2xkLWNoYWxsZW5nZQ==') throw new Error('old private key is gone')
            return 'nonce-from-challenge'
          },
          decryptResponseField: async () => 'aes-key-from-server',
        }),
      },
    })

    // 1) 暖会话：第一次请求首次握手 + 签名成功（aesKey / sessionKey 已在内存，之后不经过 prepare catch）。
    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).resolves.toBe('warm-ok')
    expect(challengeCount).toBe(1)
    expect(resetCount).toBe(0)
    expect(navigateTo).not.toHaveBeenCalled()

    // 2) 过 5s（超过去抖窗口）后服务端旧钥丢失：已签请求 40113 → sign 自愈 force 重握手 →
    //    previousChallenge 解不开 → 自动 reset {} → 40119 → 响应路径统一触发点自动导航恢复页。
    now += 5_000
    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      path: SecurityRoutes.SIGN_RESET,
      meta: { availableMethods: ['mfa'] },
    })
    expect(statusAttempts).toBe(2)
    expect(challengeCount).toBe(2)
    expect(resetCount).toBe(1)
    expect(getSignRecoveryRequirement()).toEqual({
      reason: 'step-up-required',
      availableMethods: ['mfa'],
      code: 40119,
    })
    await vi.waitFor(() => expect(navigateTo).toHaveBeenCalledTimes(1))
    expect(navigateTo).toHaveBeenCalledWith({ url: '/pages/sign-recovery/index' })

    // 3) 同会话再发请求（仍丢钥）：闸门生效不再自动 reset；即使又超过去抖窗口也不再重复导航。
    now += 5_000
    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      path: SecurityRoutes.SIGN_RESET,
    })
    expect(resetCount).toBe(1)
    expect(statusAttempts).toBe(2) // 第二次请求在 prepare（重握手）阶段就失败，没有出网。
    expect(navigateTo).toHaveBeenCalledTimes(1)
  }, 15_000)
})

function dualFactorSign(raw: string, sessionKey: string, aesKey: string, epoch: number): string {
  const ikm = createHash('sha256').update(Buffer.from(sessionKey, 'base64')).digest()
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      Buffer.from(aesKey, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:req:${epoch}`, 'utf8'),
      32,
    ),
  )
  return createHmac('sha256', key).update(raw, 'utf8').digest('hex')
}

/** 新签名测试里 stub wx：只给 reLaunch + wx.getRandomValues（nonce 走 wx 随机池路径）。 */
function stubWxForSigning(
  reLaunch: ReturnType<typeof vi.fn>,
  extra: Record<string, unknown> = {},
): void {
  vi.stubGlobal('wx', {
    reLaunch,
    getRandomValues: (input: {
      length: number
      success: (result: { randomValues: ArrayBuffer }) => void
    }) => {
      const bytes = randomBytes(input.length)
      input.success({
        randomValues: bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer,
      })
    },
    ...extra,
  })
}
