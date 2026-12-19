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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAuthSession,
  clearDeviceId,
  getAccessToken,
  getRefreshToken,
  getSignCredentials,
  setAuthSession,
  setDeviceId,
  setRefreshToken,
  setSignCredentials,
} from '@/api/auth-token'
import {
  buildMiniAppSignRaw,
  MINIAPP_SIGN_KEY_ID_HEADER,
  MINIAPP_SIGN_MODE_HEADER,
} from '@/api/wechat-sign'
import { hmacSha256Hex } from '@/utils/hmac-sha256'
import { axiosInstance, httpClient, miniappAxiosConfig } from './axios-client'
import { MiniAppHttpError, MiniAppSignChannelUnavailableError } from './http-client'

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

  it('40122 来自普通业务请求 ⇒ 保留会话 / signKey，不清态也不撤会话', async () => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })
    setRefreshToken('current-jti')
    setSignCredentials({
      signKey: 'keep-key',
      signKeyId: 'keep-id',
      expiresAt: Date.now() + 3_600_000,
    })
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
    expect(getSignCredentials()?.signKey).toBe('keep-key')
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

describe('miniapp 签名通道（自动签名 / signKey 单飞 / 40112·40113 重放）', () => {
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

  const issued = {
    signKey: 'server-sign-key',
    signKeyId: 'server-sign-key-id',
    expiresAt: Date.now() + 3_600_000,
  }

  /**
   * 真实拦截器 + adapter 替身：等价于「wx.request 收到的最终 header」。
   * 拦截器重放走全局单例，这里把全局 `request` 委派回测试 client ——
   * 签发 key 的内层请求直接返回固定凭据，业务重放继续走完整签名链。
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
    const keyRequests: string[] = []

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
          const result = handler(request, captured)
          captured.push(request)

          return {
            data: result.data,
            status: result.status,
            statusText: '',
            headers: {},
            config,
          }
        },
      },
      transformers: miniappAxiosConfig.transformers,
    })

    vi.spyOn(axiosInstance, 'request').mockImplementation(((config: { url?: string }) => {
      if (config.url === SecurityRoutes.SIGN_MINIAPP_KEY) {
        if (config.url) keyRequests.push(config.url)
        return Promise.resolve(issued)
      }
      return client.request(config)
    }) as never)

    return { client, captured, keyRequests }
  }

  beforeEach(() => {
    clearAuthSession()
    clearDeviceId()
    setDeviceId('d1_sign_device')
    setAuthSession({ accessToken: 'at-sign', sessionKey: '', userName: 'me' })
  })

  afterEach(() => {
    clearAuthSession()
    clearDeviceId()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('已登录业务请求只带最小三头（X-Sign 为 v1.<kid>.<hmac>），不发 Mode / KeyId', async () => {
    setSignCredentials({
      signKey: 'cached-sign-key',
      signKeyId: 'cached-key-id',
      expiresAt: Date.now() + 3_600_000,
    })

    const { client, captured } = createSigningClient(() => ({
      status: 200,
      data: envelope('ok'),
    }))

    await client.get({ url: AuthRoutes.WECHAT_STATUS })

    expect(captured).toHaveLength(1)
    const request = captured[0]
    if (!request) throw new Error('request not captured')

    expect(request.headers[MINIAPP_SIGN_MODE_HEADER]).toBeUndefined()
    expect(request.headers[MINIAPP_SIGN_KEY_ID_HEADER]).toBeUndefined()
    expect(request.headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)

    const timestamp = Number(request.headers['X-Timestamp'])
    const nonce = String(request.headers['X-Nonce'])
    const raw = buildMiniAppSignRaw({ method: request.method, url: request.url }, timestamp, nonce)
    expect(request.headers['X-Sign']).toBe(
      `v1.cached-key-id.${hmacSha256Hex(raw, 'cached-sign-key')}`,
    )
    // 与签名相关的头只有 X-Sign（旧 X-Sign-Mode / X-Sign-Key-Id 不再发送）。
    expect(Object.keys(request.headers).filter((key) => /^x-sign/i.test(key))).toEqual(['X-Sign'])
  })

  it('signFree 端点（登录 / 刷新 / 设备登记 / 签发 key）不加签名头', async () => {
    setSignCredentials(issued)

    const { client, captured } = createSigningClient((config) => ({
      status: 200,
      data: envelope(config.url === SecurityRoutes.SIGN_MINIAPP_KEY ? issued : 'ok'),
    }))

    await client.post({ url: AuthRoutes.WECHAT_LOGIN, data: { code: 'c' } })
    await client.post({ url: AuthRoutes.OTP_SEND, data: { type: 'sms', identifier: '138' } })
    await client.post({ url: AuthRoutes.OTP_VERIFY, data: { type: 'sms' } })
    await client.get({ url: AuthRoutes.APP_CAPABILITIES })
    await client.post({ url: AuthRoutes.REFRESH })
    await client.post({ url: SecurityRoutes.SIGN_MINIAPP_KEY })
    await client.post({ url: AuthRoutes.SIGNOUT })

    expect(captured).toHaveLength(7)
    for (const request of captured) {
      expect(request.headers['X-Sign']).toBeUndefined()
      expect(request.headers[MINIAPP_SIGN_MODE_HEADER]).toBeUndefined()
      expect(request.headers[MINIAPP_SIGN_KEY_ID_HEADER]).toBeUndefined()
      // OTP send/verify / capabilities 也逐笔声明端（服务端据此推导 realm / 白名单）。
      expect(request.headers[WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]).toBe(ClientType.MINIAPP)
    }
  })

  it('signKey 缺失时先单飞签发，再签业务请求（并发只签发一次）', async () => {
    const { client, captured, keyRequests } = createSigningClient(() => ({
      status: 200,
      data: envelope('ok'),
    }))

    await Promise.all([
      client.get({ url: AuthRoutes.WECHAT_STATUS }),
      client.get({ url: '/system/locale/message/zh_CN' }),
    ])

    expect(keyRequests).toHaveLength(1)
    expect(getSignCredentials()?.signKey).toBe(issued.signKey)

    expect(captured).toHaveLength(2)
    for (const request of captured) {
      expect(request.headers[MINIAPP_SIGN_KEY_ID_HEADER]).toBeUndefined()
      expect(request.headers[MINIAPP_SIGN_MODE_HEADER]).toBeUndefined()
      expect(String(request.headers['X-Sign'])).toMatch(
        new RegExp(`^v1\\.${issued.signKeyId}\\.[0-9a-f]{64}$`),
      )
    }
  })

  it('40112 ⇒ 丢掉旧 signKey、重签后重放一次', async () => {
    setSignCredentials({
      signKey: 'stale-key',
      signKeyId: 'stale-id',
      expiresAt: Date.now() + 3_600_000,
    })

    let statusAttempts = 0
    const { client, keyRequests } = createSigningClient(() => {
      statusAttempts += 1
      return statusAttempts === 1
        ? {
            status: 401,
            data: errorEnvelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE),
          }
        : { status: 200, data: envelope('replayed') }
    })

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).resolves.toBe('replayed')

    expect(statusAttempts).toBe(2)
    expect(keyRequests).toHaveLength(1)
    expect(getSignCredentials()?.signKey).toBe(issued.signKey)
    expect(getAccessToken()).toBe('at-sign')
  })

  it('40112 连续两次 ⇒ 清会话回登录（不无限重放）', async () => {
    setSignCredentials({
      signKey: 'stale-key',
      signKeyId: 'stale-id',
      expiresAt: Date.now() + 3_600_000,
    })
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    let statusAttempts = 0
    const { client } = createSigningClient(() => {
      statusAttempts += 1
      return {
        status: 401,
        data: errorEnvelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE),
      }
    })

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    })

    expect(statusAttempts).toBe(2)
    expect(getAccessToken()).toBe('')
    expect(getSignCredentials()).toBeNull()
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
    vi.unstubAllGlobals()
  })

  it('40113（时间戳越窗）⇒ 用新时间戳重放一次，不重签', async () => {
    setSignCredentials({
      signKey: 'cached-sign-key',
      signKeyId: 'cached-key-id',
      expiresAt: Date.now() + 3_600_000,
    })
    let statusAttempts = 0
    const { client, keyRequests } = createSigningClient(() => {
      statusAttempts += 1
      return statusAttempts === 1
        ? {
            status: 401,
            data: errorEnvelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE),
          }
        : { status: 200, data: envelope('ok') }
    })

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).resolves.toBe('ok')

    expect(statusAttempts).toBe(2)
    expect(keyRequests).toHaveLength(0)
    expect(getSignCredentials()?.signKey).toBe('cached-sign-key')
    expect(getAccessToken()).toBe('at-sign')
  })

  it('40113 连续两次 ⇒ 清会话回登录（不无限重放）', async () => {
    setSignCredentials({
      signKey: 'cached-sign-key',
      signKeyId: 'cached-key-id',
      expiresAt: Date.now() + 3_600_000,
    })
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    let statusAttempts = 0
    const { client } = createSigningClient(() => {
      statusAttempts += 1
      return {
        status: 401,
        data: errorEnvelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE),
      }
    })

    await expect(client.get({ url: AuthRoutes.WECHAT_STATUS })).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
    })

    expect(statusAttempts).toBe(2)
    expect(getAccessToken()).toBe('')
    expect(getSignCredentials()).toBeNull()
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('本地清空会话后迟到的 40112 / 40113 不无签名重放（P2-8）', async () => {
    clearAuthSession()
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue(undefined)

    for (const code of [
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
    ]) {
      await expect(
        throughInterceptor(401, errorEnvelope(code), {
          url: AuthRoutes.WECHAT_STATUS,
          headers: { Authorization: 'Bearer old-token' },
        }),
      ).rejects.toMatchObject({ code })
    }

    expect(requestSpy).not.toHaveBeenCalled()
  })

  it('签发 signKey 返回 40122 ⇒ 保留会话与已有 signKey，抛出签名通道不可用错误', async () => {
    setRefreshToken('rt-keep')
    const stale = {
      signKey: 'expired-key',
      signKeyId: 'expired-id',
      expiresAt: Date.now() - 1,
    }
    setSignCredentials(stale)
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const captured: CapturedRequest[] = []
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
          captured.push(request)
          const isSignKey = request.url === SecurityRoutes.SIGN_MINIAPP_KEY
          return {
            data: isSignKey
              ? errorEnvelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
              : envelope('ok'),
            status: isSignKey ? 401 : 200,
            statusText: '',
            headers: {},
            config,
          }
        },
      },
      transformers: miniappAxiosConfig.transformers,
    })

    // 业务请求走测试 client；其 requestInterceptor 里签发 signKey 通过全局单例 → 委派回
    // 同一 client（该路由 signFree，不会递归签发）。
    vi.spyOn(axiosInstance, 'request').mockImplementation(((config: { url?: string }) =>
      client.request(config)) as never)

    const error = await client
      .get({ url: AuthRoutes.WECHAT_STATUS })
      .catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(MiniAppSignChannelUnavailableError)
    expect(error).toMatchObject({
      name: 'MiniAppSignChannelUnavailableError',
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    })
    expect((error as Error).message).toContain('签名通道')
    expect(captured.some((item) => item.url === SecurityRoutes.SIGN_MINIAPP_KEY)).toBe(true)
    expect(getAccessToken()).toBe('at-sign')
    expect(getRefreshToken()).toBe('rt-keep')
    expect(getSignCredentials()).toEqual(stale)
    expect(reLaunch).not.toHaveBeenCalled()
  })

  it('签发 signKey 自身 40112 ⇒ 不重签（防单飞死锁），直接清会话', async () => {
    setSignCredentials({
      signKey: 'stale-key',
      signKeyId: 'stale-id',
      expiresAt: Date.now() + 3_600_000,
    })
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const { client } = createSigningClient(() => ({
      status: 401,
      data: errorEnvelope(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE),
    }))

    await expect(client.post({ url: SecurityRoutes.SIGN_MINIAPP_KEY })).rejects.toMatchObject({
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    })

    expect(getAccessToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
    vi.unstubAllGlobals()
  })

  it('未登录（无 AT）的匿名请求不尝试签发 / 签名', async () => {
    clearAuthSession()

    const { client, captured } = createSigningClient(() => ({
      status: 200,
      data: envelope('ok'),
    }))

    await client.get({ url: '/system/locale/message/zh_CN' })

    expect(captured).toHaveLength(1)
    expect(captured[0]?.headers['X-Sign']).toBeUndefined()
    expect(getSignCredentials()).toBeNull()
  })
})
