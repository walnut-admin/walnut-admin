import type { AxiosRequestConfig } from 'axios'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import { resolveCodePolicy } from '@walnut/request/code-policy'
import { resolveEndpointPolicy } from '@walnut/request/endpoints'
import { BusinessRequestError, isBusinessRequestError } from '@walnut/request/errors'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAuthSession,
  getAccessToken,
  getRefreshToken,
  setAuthSession,
  setRefreshToken,
} from '@/api/auth-token'
import { axiosInstance, miniappAxiosConfig } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import { toMiniAppHttpError } from '../errors'
import { MINIAPP_CODE_OVERRIDES, MINIAPP_ENDPOINTS } from '../overrides'
import { readMiniAppRequestPolicy } from '../policy'

type ResponseInterceptor = NonNullable<
  (typeof miniappAxiosConfig.transformers)['responseInterceptors']
>
type CatchInterceptor = (error: unknown) => Promise<unknown>

function throughInterceptor(status: number, data: unknown, config?: Record<string, unknown>) {
  const interceptor = miniappAxiosConfig.transformers.responseInterceptors
  if (!interceptor) throw new Error('response interceptor not configured')
  return interceptor({
    status,
    data,
    config,
  } as unknown as Parameters<ResponseInterceptor>[0]) as Promise<unknown>
}

function throughCatch(error: unknown) {
  const interceptor = miniappAxiosConfig.transformers.responseInterceptorsCatch as unknown as
    | CatchInterceptor
    | undefined
  if (!interceptor) throw new Error('catch interceptor not configured')
  return interceptor(error)
}

function envelope(code: number, msg = `code ${code}`, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ code, msg, data: null, ...extra })
}

function seedSession(accessToken = 'current-token') {
  setAuthSession({ accessToken, sessionKey: '', userName: 'me' })
  setRefreshToken('current-jti')
}

describe('miniapp 业务层策略（@walnut/request core + 端覆盖）', () => {
  it('四端错误码矩阵：登录意图静默、5xx 分类、40100 三端对齐 business override', () => {
    for (const code of [
      Code.QR_TICKET_INVALID,
      Code.QR_TICKET_EXPIRED,
      Code.DEVICE_INTENT_INVALID,
      Code.DEVICE_KEY_CONFLICT,
    ]) {
      expect(
        resolveCodePolicy(code, 'miniapp', MINIAPP_CODE_OVERRIDES),
        String(code),
      ).toMatchObject({
        class: 'login-intent',
        action: 'business',
        notify: 'never',
      })
    }
    expect(
      resolveCodePolicy(Code.INTERNAL_SERVER_ERROR, 'miniapp', MINIAPP_CODE_OVERRIDES),
    ).toMatchObject({ class: 'server-error', action: 'business', notify: 'auto' })
    expect(
      resolveCodePolicy(
        Code.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN,
        'miniapp',
        MINIAPP_CODE_OVERRIDES,
      ),
    ).toMatchObject({ class: 'service-unavailable', notify: 'auto' })
    expect(
      resolveCodePolicy(
        Code.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
        'miniapp',
        MINIAPP_CODE_OVERRIDES,
      ),
    ).toMatchObject({ action: 'business', notify: 'auto' })
    // 40100 三端对齐：miniapp 也 override 成 business（canonical 仍是 terminal）。
    expect(resolveCodePolicy(Code.UNAUTHORIZED, 'miniapp', MINIAPP_CODE_OVERRIDES)).toMatchObject({
      class: 'business',
      action: 'business',
      notify: 'auto',
      source: 'override',
    })
  })

  it('40102-rotate：miniapp 单端保留旧终态语义；canonical 仍是 refreshRace', () => {
    const rotate = resolveCodePolicy(
      Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      'miniapp',
      MINIAPP_CODE_OVERRIDES,
      { revokeReason: 'rotate' },
    )
    expect(rotate).toMatchObject({
      action: 'terminal',
      endReason: 'refresh-expired',
      revoke: false,
      source: 'override',
    })

    const plain = resolveCodePolicy(
      Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      'miniapp',
      MINIAPP_CODE_OVERRIDES,
    )
    expect(plain.action).toBe('terminal')

    const canonical = resolveCodePolicy(Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, 'miniapp', [], {
      revokeReason: 'rotate',
    })
    expect(canonical.action).toBe('refreshRace')
  })

  it('端点：sign-free 全不签；refresh / signout lifecycle 保留；signout 40109 自愈打开', () => {
    expect(resolveEndpointPolicy('POST', AuthRoutes.WECHAT_LOGIN, MINIAPP_ENDPOINTS).sign).toBe(
      'none',
    )
    expect(resolveEndpointPolicy('POST', AuthRoutes.REFRESH, MINIAPP_ENDPOINTS)).toMatchObject({
      sign: 'none',
      refresh: 'none',
      signRetry: 'none',
    })
    expect(resolveEndpointPolicy('POST', AuthRoutes.SIGNOUT, MINIAPP_ENDPOINTS)).toMatchObject({
      sign: 'none',
      duplicateAuthHeal: 'auto',
      refresh: 'none',
    })
    expect(
      resolveEndpointPolicy('POST', SecurityRoutes.CAP_CHALLENGE, MINIAPP_ENDPOINTS),
    ).toMatchObject({ response: 'raw', auth: 'none', sign: 'none', capRetry: 'none' })
    // R2-B reset：旧私钥丢失时签名通道可能正坏着，必须免签；40119 无 challengeId，
    // 不交给通用 step-up 页（fresh-login 才自动成功，内联凭据走显式入口）。
    expect(
      resolveEndpointPolicy('POST', SecurityRoutes.SIGN_RESET, MINIAPP_ENDPOINTS),
    ).toMatchObject({ sign: 'none', signRetry: 'none', stepUpRetry: 'none' })
    expect(
      resolveEndpointPolicy('GET', '/system/locale/message/zh_CN', MINIAPP_ENDPOINTS),
    ).toMatchObject({ sign: 'none', refresh: 'auto', duplicateAuthHeal: 'auto' })
    // 其余已登录业务端点（如权限投影）仍必须签名。
    expect(resolveEndpointPolicy('GET', '/auth/permissions', MINIAPP_ENDPOINTS)).toMatchObject({
      sign: 'auto',
      refresh: 'auto',
      duplicateAuthHeal: 'auto',
    })
    // Sign v3 会话 P-256 生命周期端点：challenge/register/status 免签且不做 sign 自愈；
    // rotate/revoke 正常签名但同样禁止在 `/auth/session-key/*` 上递归 sign 自愈 / notify。
    for (const path of [
      AuthRoutes.SESSION_KEY_CHALLENGE,
      AuthRoutes.SESSION_KEY_REGISTER,
      AuthRoutes.SESSION_KEY_STATUS,
    ]) {
      expect(resolveEndpointPolicy('POST', path, MINIAPP_ENDPOINTS), path).toMatchObject({
        sign: 'none',
        signRetry: 'none',
        silent: true,
      })
    }
    for (const [method, path] of [
      ['POST', AuthRoutes.SESSION_KEY_ROTATE],
      ['DELETE', AuthRoutes.SESSION_KEY],
    ] as const) {
      expect(resolveEndpointPolicy(method, path, MINIAPP_ENDPOINTS), path).toMatchObject({
        sign: 'auto',
        signRetry: 'none',
        silent: true,
      })
    }
  })

  it('请求策略：raw flag、信封默认、旧 retried 标记与 _carryToken 兼容', () => {
    expect(readMiniAppRequestPolicy({ url: '/x' })).toMatchObject({ response: 'envelope' })
    expect(
      readMiniAppRequestPolicy({
        url: SecurityRoutes.CAP_CHALLENGE,
        __capRequest: true,
        __rawResponse: true,
      } as AxiosRequestConfig),
    ).toMatchObject({
      response: 'raw',
      auth: 'none',
      sign: 'none',
      notify: 'none',
      endSession: 'none',
    })
    expect(
      readMiniAppRequestPolicy({
        url: '/x',
        __authRetried: true,
        __signRetried: true,
        __capRetried: true,
      } as AxiosRequestConfig),
    ).toMatchObject({ retry: { refresh: 0, sign: 0, cap: 0 } })
    expect(
      readMiniAppRequestPolicy({ url: '/x', _carryToken: false } as AxiosRequestConfig),
    ).toMatchObject({ auth: 'none' })
    expect(
      readMiniAppRequestPolicy({ url: '/x', _duplicateAuthRetried: true } as AxiosRequestConfig),
    ).toMatchObject({ heal: { duplicateAuth: false } })
  })

  it('错误归一：MiniAppHttpError 继承业务层错误并保留 kind / meta / sessionEnded', () => {
    const error = toMiniAppHttpError(
      new BusinessRequestError({
        code: Code.UNAUTHORIZED_CLIENT_MISMATCH,
        msg: 'client mismatch',
        message: '[40121] client mismatch',
        kind: 'session-terminal',
        meta: { ip: 'x' },
        requestId: 'req-1',
        sessionEnded: true,
      }),
    )

    expect(error).toBeInstanceOf(MiniAppHttpError)
    expect(isBusinessRequestError(error)).toBe(true)
    expect(error).toMatchObject({
      name: 'MiniAppHttpError',
      code: Code.UNAUTHORIZED_CLIENT_MISMATCH,
      message: 'client mismatch',
      kind: 'session-terminal',
      meta: { ip: 'x' },
      requestId: 'req-1',
      sessionEnded: true,
    })
  })
})

describe('miniapp business adapter：响应码 → 动作（新层默认启用）', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
    vi.unstubAllGlobals()
  })

  it('40102 + revokeReason=rotate：保留 miniapp 旧行为 —— 清态回登录、错误带 sessionEnded', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const error = await throughInterceptor(
      401,
      envelope(Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, 'rotate grace', {
        meta: { revokeReason: 'rotate' },
      }),
      { url: '/x', headers: { Authorization: 'Bearer current-token' } },
    ).catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(MiniAppHttpError)
    expect(error).toMatchObject({
      code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      kind: 'session-terminal',
      sessionEnded: true,
      meta: { revokeReason: 'rotate' },
    })
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('40100：三端对齐 override 为 business（只抛错、不清态、不 reLaunch）', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const error = await throughInterceptor(401, envelope(Code.UNAUTHORIZED, 'unauthorized'), {
      url: '/x',
      headers: { Authorization: 'Bearer current-token' },
    }).catch((reason: unknown) => reason)

    expect(error).toMatchObject({
      code: Code.UNAUTHORIZED,
      kind: 'business',
      message: 'unauthorized',
    })
    expect(getAccessToken()).toBe('current-token')
    expect(getRefreshToken()).toBe('current-jti')
    expect(reLaunch).not.toHaveBeenCalled()
  })

  it('40122：能力拒绝保留会话；错误归一带 capability（不 toast / 不重试）', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const error = await throughInterceptor(
      401,
      envelope(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'not allowed'),
      { url: '/system/locale', headers: { Authorization: 'Bearer current-token' } },
    ).catch((reason: unknown) => reason)

    expect(error).toMatchObject({
      code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      kind: 'capability',
      message: 'not allowed',
    })
    expect(getAccessToken()).toBe('current-token')
    expect(getRefreshToken()).toBe('current-jti')
    expect(reLaunch).not.toHaveBeenCalled()
  })

  it('并发 40101：refresh 单飞（只发一次 /auth/refresh），两笔各自重放一次', async () => {
    seedSession('expired-token')
    let releaseRefresh: (payload: unknown) => void = () => undefined
    const refreshPending = new Promise((resolve) => {
      releaseRefresh = resolve
    })
    const postSpy = vi.spyOn(axiosInstance, 'post').mockReturnValue(refreshPending as never)
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('replayed')
    const config = { url: '/x', headers: { Authorization: 'Bearer expired-token' } }

    const first = throughInterceptor(401, envelope(Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED), config)
    const second = throughInterceptor(401, envelope(Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED), config)

    expect(postSpy).toHaveBeenCalledTimes(1)
    releaseRefresh({ accessToken: 'fresh-token', refreshToken: 'new-jti' })
    await expect(Promise.all([first, second])).resolves.toEqual(['replayed', 'replayed'])

    expect(postSpy).toHaveBeenCalledTimes(1)
    expect(postSpy).toHaveBeenCalledWith({ url: AuthRoutes.REFRESH })
    expect(requestSpy).toHaveBeenCalledTimes(2)
    expect(requestSpy).toHaveBeenCalledWith(
      expect.objectContaining({ url: '/x', __authRetried: true }),
    )
    expect(getAccessToken()).toBe('fresh-token')
    expect(getRefreshToken()).toBe('new-jti')
  })

  it('并发 40109：endSession 单飞 —— 只撤一次 signout / 清一次 / 回登录一次', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const postSpy = vi.spyOn(axiosInstance, 'post').mockResolvedValue(true)
    const config = { url: '/x', headers: { Authorization: 'Bearer current-token' } }

    const errors = await Promise.all(
      [
        throughInterceptor(401, envelope(Code.UNAUTHORIZED_DUPLICATE_AUTH), config),
        throughInterceptor(401, envelope(Code.UNAUTHORIZED_DUPLICATE_AUTH), config),
      ].map((pending) => pending.catch((reason: unknown) => reason)),
    )

    expect(postSpy).toHaveBeenCalledTimes(1)
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        url: AuthRoutes.SIGNOUT,
        _walnut: { policy: { endSession: 'none', notify: 'none' } },
      }),
    )
    for (const error of errors) {
      expect(error).toBeInstanceOf(MiniAppHttpError)
      expect(error).toMatchObject({
        code: Code.UNAUTHORIZED_DUPLICATE_AUTH,
        kind: 'duplicate-auth',
        sessionEnded: true,
      })
    }
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledTimes(1)
  })

  it('网络错误：归一为 MiniAppHttpError(kind=transport)，保留会话、不重放', async () => {
    seedSession()
    const requestSpy = vi.spyOn(axiosInstance, 'request')

    const error = await throughCatch({
      message: 'Network Error',
      code: 'ERR_NETWORK',
      config: { url: '/x', method: 'get', headers: { Authorization: 'Bearer current-token' } },
    }).catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(MiniAppHttpError)
    expect(error).toMatchObject({ code: 0, kind: 'transport', message: 'Network Error' })
    expect(getAccessToken()).toBe('current-token')
    expect(requestSpy).not.toHaveBeenCalled()
  })

  it('取消错误：原样透传（不归一、不清态、无重放）', async () => {
    seedSession()
    const canceled = Object.assign(new Error('canceled'), {
      name: 'CanceledError',
      code: 'ERR_CANCELED',
    })

    await expect(throughCatch(canceled)).rejects.toBe(canceled)
    expect(getAccessToken()).toBe('current-token')
  })
})
