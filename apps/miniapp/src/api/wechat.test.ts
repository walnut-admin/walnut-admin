import type { WechatAuthErrorCode } from './wechat'
import { AuthRoutes, SystemEndpointRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import {
  clearAuthSession,
  clearDeviceId,
  getAccessToken,
  getDeviceId,
  getRefreshToken,
  getSignCredentials,
  setAuthSession,
  setRefreshToken,
  setSignCredentials,
} from './auth-token'
import {
  bindWechat,
  changeWechatPhone,
  createWxLoginPort,
  getWechatStatus,
  loginWithWechat,
  loginWithWechatPhone,
  MiniAppWechatError,
  parsePhoneNumberEvent,
  requestLoginCode,
  toMiniAppWechatError,
  unbindWechat,
} from './wechat'

/**
 * 微信登录 / 绑定的 mock 闭环：`wx` 全局用内存 storage + login 替身，
 * 网络用 `httpClient` 的 spy 模拟后端业务响应（不依赖真实微信、不启动后端）。
 */

const JWT = 'header.eyJ1c2VyTmFtZSI6ImFkbWluIiwidXNlcklkIjoidTEifQ.signature'

interface StorageStub {
  map: Map<string, string>
}

function installWxStub(options: { loginCode?: string; loginError?: string } = {}): StorageStub {
  const map = new Map<string, string>()

  vi.stubGlobal('wx', {
    getStorageSync: (key: string) => map.get(key) ?? '',
    setStorageSync: (key: string, value: string) => {
      map.set(key, value)
    },
    removeStorageSync: (key: string) => {
      map.delete(key)
    },
    login: ({
      success,
      fail,
    }: {
      success: (res: unknown) => void
      fail: (res: unknown) => void
    }) => {
      if (options.loginError !== undefined) {
        fail({ errMsg: options.loginError })
        return
      }
      success({ code: options.loginCode ?? 'wx-login-code', errMsg: 'login:ok' })
    },
  })

  return { map }
}

function mockPostRoutes(routes: Record<string, unknown>) {
  const post = vi.spyOn(httpClient, 'post')
  post.mockImplementation(((config: { url: string; data?: unknown }) => {
    if (!(config.url in routes)) {
      return Promise.reject(new Error(`unexpected POST ${config.url}`))
    }
    return Promise.resolve(routes[config.url])
  }) as never)
  return post
}

const WECHAT_TOKEN_RESPONSE = {
  status: 'bound' as const,
  accessToken: JWT,
  sessionKey: 'app-session-key',
  refreshToken: 'rt-jti-1',
  clientType: 'miniapp' as const,
  signKey: 'sign-key-1',
  signKeyId: 'sign-key-id-1',
  signKeyExpiresAt: Date.now() + 3_600_000,
}

beforeEach(() => {
  installWxStub()
})

afterEach(() => {
  // 先清（wx 替身还在），再撤全局与 spy：否则内存兜底态会跨用例泄漏。
  clearAuthSession()
  clearDeviceId()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('requestLoginCode / createWxLoginPort（wx.login 端口注入）', () => {
  it('端口返回 code 时原样使用', async () => {
    await expect(requestLoginCode({ login: async () => ({ code: 'c1' }) })).resolves.toBe('c1')
  })

  it('端口返回空 code ⇒ WX_LOGIN_FAILED', async () => {
    await expect(
      requestLoginCode({ login: async () => ({ errMsg: 'login:fail' }) }),
    ).rejects.toMatchObject({ code: 'WX_LOGIN_FAILED' })
  })

  it('createWxLoginPort 走 wx.login success', async () => {
    installWxStub({ loginCode: 'from-wx' })
    await expect(requestLoginCode(createWxLoginPort())).resolves.toBe('from-wx')
  })

  it('createWxLoginPort 把 wx.login fail 翻成 WX_LOGIN_FAILED', async () => {
    installWxStub({ loginError: 'login:fail system error' })
    await expect(requestLoginCode(createWxLoginPort())).rejects.toMatchObject({
      code: 'WX_LOGIN_FAILED',
      message: 'login:fail system error',
    })
  })
})

describe('parsePhoneNumberEvent（detail.code / deny / 额度不足）', () => {
  it('detail.code ⇒ code 分支', () => {
    expect(parsePhoneNumberEvent({ code: 'phone-code-1' })).toEqual({
      kind: 'code',
      code: 'phone-code-1',
    })
  })

  it('用户拒绝 ⇒ denied', () => {
    expect(parsePhoneNumberEvent({ errMsg: 'getPhoneNumber:fail user deny' })).toEqual({
      kind: 'denied',
    })
  })

  it('errno=1400001 ⇒ quota_exhausted（优先于 errMsg）', () => {
    expect(parsePhoneNumberEvent({ errMsg: 'getPhoneNumber:fail', errno: 1400001 })).toEqual({
      kind: 'quota_exhausted',
    })
  })

  it('其他失败保留 errMsg 供排障', () => {
    expect(parsePhoneNumberEvent({ errMsg: 'getPhoneNumber:fail internal' })).toEqual({
      kind: 'failed',
      reason: 'getPhoneNumber:fail internal',
    })
  })

  it('detail 缺失 ⇒ failed（不抛）', () => {
    expect(parsePhoneNumberEvent(undefined)).toEqual({
      kind: 'failed',
      reason: 'getPhoneNumber failed',
    })
  })
})

describe('loginWithWechat（wx.login → /auth/wechat/login）', () => {
  it('已绑定：AT / RT / signKey 落盘，返回 bound', async () => {
    const post = mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_test' },
      [AuthRoutes.WECHAT_LOGIN]: WECHAT_TOKEN_RESPONSE,
    })

    const outcome = await loginWithWechat({ loginCode: 'c1' })

    expect(outcome).toMatchObject({ status: 'bound' })
    expect(post).toHaveBeenCalledWith({
      url: AuthRoutes.WECHAT_LOGIN,
      data: { code: 'c1' },
    })
    expect(getAccessToken()).toBe(JWT)
    expect(getRefreshToken()).toBe('rt-jti-1')
    expect(getSignCredentials()).toEqual({
      signKey: 'sign-key-1',
      signKeyId: 'sign-key-id-1',
      expiresAt: WECHAT_TOKEN_RESPONSE.signKeyExpiresAt,
    })
    expect(getDeviceId()).toBe('d1_test')
  })

  it('未绑定：只返回 phone_required + bindTicket，不建会话、不落 ticket', async () => {
    const ticket = 'bind-ticket-opaque-1'
    mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_test' },
      [AuthRoutes.WECHAT_LOGIN]: {
        status: 'phone_required',
        bindTicket: ticket,
        bindTicketExpiresIn: 300,
      },
    })
    const { map } = installWxStub()

    const outcome = await loginWithWechat({ loginCode: 'c2' })

    expect(outcome).toEqual({
      status: 'phone_required',
      bindTicket: ticket,
      expiresIn: 300,
    })
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(getSignCredentials()).toBeNull()
    // bindTicket 只留在页面状态：storage 里不能出现原文。
    expect([...map.values()].some((value) => value.includes(ticket))).toBe(false)
  })

  it('首登闭环：/login 返回 ticket → /phone 用同一 ticket 换到 AT/RT/signKey', async () => {
    const ticket = 'bind-ticket-e2e'
    const post = mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_test' },
      [AuthRoutes.WECHAT_LOGIN]: {
        status: 'phone_required',
        bindTicket: ticket,
        bindTicketExpiresIn: 300,
      },
      [AuthRoutes.WECHAT_PHONE]: WECHAT_TOKEN_RESPONSE,
    })

    const first = await loginWithWechat({ loginCode: 'first-code' })
    expect(first.status).toBe('phone_required')
    if (first.status !== 'phone_required') throw new Error('expected phone_required')

    await loginWithWechatPhone({ phoneCode: 'phone-code', bindTicket: first.bindTicket })

    expect(post).toHaveBeenCalledWith({
      url: AuthRoutes.WECHAT_PHONE,
      data: { phoneCode: 'phone-code', bindTicket: ticket },
    })
    expect(getAccessToken()).toBe(JWT)
    expect(getRefreshToken()).toBe('rt-jti-1')
    expect(getSignCredentials()?.signKey).toBe('sign-key-1')
  })

  it('phone_required 但缺 bindTicket ⇒ WECHAT_BIND_TICKET_INVALID', async () => {
    mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_test' },
      [AuthRoutes.WECHAT_LOGIN]: { status: 'phone_required' },
    })

    await expect(loginWithWechat({ loginCode: 'c3' })).rejects.toMatchObject({
      code: 'WECHAT_BIND_TICKET_INVALID',
    })
  })
})

describe('loginWithWechatPhone（bindTicket / loginCode 两条路径）', () => {
  it('带 bindTicket：请求体含 ticket，成功后 token + signKey 落盘', async () => {
    const post = mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_test' },
      [AuthRoutes.WECHAT_PHONE]: WECHAT_TOKEN_RESPONSE,
    })

    await expect(
      loginWithWechatPhone({ phoneCode: 'p1', bindTicket: 'ticket-1' }),
    ).resolves.toMatchObject({ accessToken: JWT })

    expect(post).toHaveBeenCalledWith({
      url: AuthRoutes.WECHAT_PHONE,
      data: { phoneCode: 'p1', bindTicket: 'ticket-1' },
    })
    expect(getAccessToken()).toBe(JWT)
    expect(getSignCredentials()?.signKeyId).toBe('sign-key-id-1')
  })

  it('无 bindTicket 时自动取 wx.login code（短路径）', async () => {
    const post = mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_test' },
      [AuthRoutes.WECHAT_PHONE]: WECHAT_TOKEN_RESPONSE,
    })

    await loginWithWechatPhone({
      phoneCode: 'p2',
      port: { login: async () => ({ code: 'fresh-login-code' }) },
    })

    expect(post).toHaveBeenCalledWith({
      url: AuthRoutes.WECHAT_PHONE,
      data: { phoneCode: 'p2', loginCode: 'fresh-login-code' },
    })
  })

  it('bindTicket 重放（服务端 40135）⇒ WECHAT_BIND_TICKET_INVALID', async () => {
    vi.spyOn(httpClient, 'post').mockImplementation((() =>
      Promise.reject(
        new MiniAppHttpError(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID,
          'bind ticket invalid',
        ),
      )) as never)

    await expect(
      loginWithWechatPhone({ phoneCode: 'p1', bindTicket: 'used-ticket' }),
    ).rejects.toMatchObject({ code: 'WECHAT_BIND_TICKET_INVALID' })
    expect(getAccessToken()).toBe('')
  })

  it('服务端未签发 token（status 仍 phone_required）⇒ WECHAT_PHONE_REQUIRED', async () => {
    mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_test' },
      [AuthRoutes.WECHAT_PHONE]: { status: 'phone_required' },
    })

    await expect(loginWithWechatPhone({ phoneCode: 'p1', bindTicket: 't' })).rejects.toMatchObject({
      code: 'WECHAT_PHONE_REQUIRED',
    })
  })
})

describe('40131-40136 错误映射（页面可分支）', () => {
  const cases: Array<[number, WechatAuthErrorCode]> = [
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_CODE_INVALID, 'WECHAT_CODE_INVALID'],
    [
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED,
      'WECHAT_UPSTREAM_REJECTED',
    ],
    [
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BINDING_CONFLICT,
      'WECHAT_BINDING_CONFLICT',
    ],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_PHONE_REQUIRED, 'WECHAT_PHONE_REQUIRED'],
    [
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID,
      'WECHAT_BIND_TICKET_INVALID',
    ],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_REALM_CONFLICT, 'WECHAT_REALM_CONFLICT'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED, 'WECHAT_SIGNUP_BANNED'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED, 'WECHAT_ACCOUNT_BANNED'],
    [WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED, 'WECHAT_RATE_LIMITED'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH, 'DUPLICATE_SIGN_IN'],
  ]

  it.each(cases)('%i ⇒ %s', (httpCode, expected) => {
    expect(toMiniAppWechatError(new MiniAppHttpError(httpCode, 'x'))).toMatchObject({
      code: expected,
      httpCode,
    })
  })

  it('未知业务码 / 普通 Error 落到 UNKNOWN，不吞原始信息', () => {
    expect(toMiniAppWechatError(new MiniAppHttpError(49999, 'boom')).code).toBe('UNKNOWN')
    expect(toMiniAppWechatError(new Error('network')).code).toBe('UNKNOWN')
    expect(toMiniAppWechatError(new Error('network')).message).toBe('network')
  })
})

describe('绑定 / 解绑 / 换绑 / 状态', () => {
  it('bindWechat 缺 loginCode 时自动取微信 code', async () => {
    const post = mockPostRoutes({
      [AuthRoutes.WECHAT_BIND]: { bound: true, appId: 'wx', unionidBound: false },
    })

    await expect(
      bindWechat({ phoneCode: 'p1', port: { login: async () => ({ code: 'bind-code' }) } }),
    ).resolves.toMatchObject({ bound: true })

    expect(post).toHaveBeenCalledWith({
      url: AuthRoutes.WECHAT_BIND,
      data: { loginCode: 'bind-code', phoneCode: 'p1' },
    })
  })

  it('unbindWechat 成功 ⇒ 服务端已撤会话，本地 AT/RT/signKey 一起清', async () => {
    setAuthSession({ accessToken: JWT, sessionKey: '', userName: 'admin' })
    setRefreshToken('rt')
    setSignCredentials({ signKey: 'k', signKeyId: 'i', expiresAt: Date.now() + 1000 })
    mockPostRoutes({ [AuthRoutes.WECHAT_UNBIND]: true })

    await expect(unbindWechat('p1')).resolves.toBe(true)

    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(getSignCredentials()).toBeNull()
  })

  it('unbindWechat 返回 false ⇒ 保留本地会话（服务端未执行解绑）', async () => {
    setAuthSession({ accessToken: JWT, sessionKey: '', userName: 'admin' })
    mockPostRoutes({ [AuthRoutes.WECHAT_UNBIND]: false })

    await expect(unbindWechat('p1')).resolves.toBe(false)
    expect(getAccessToken()).toBe(JWT)
  })

  it('changeWechatPhone 用新响应替换 AT/RT/signKey', async () => {
    setAuthSession({ accessToken: 'old-at', sessionKey: '', userName: 'admin' })
    setRefreshToken('old-rt')
    setSignCredentials({ signKey: 'old-key', signKeyId: 'old-id', expiresAt: 1 })
    const post = mockPostRoutes({ [AuthRoutes.WECHAT_PHONE_CHANGE]: WECHAT_TOKEN_RESPONSE })

    await changeWechatPhone({ newPhoneCode: 'new-p', oldPhoneCode: 'old-p' })

    expect(post).toHaveBeenCalledWith({
      url: AuthRoutes.WECHAT_PHONE_CHANGE,
      data: { newPhoneCode: 'new-p', oldPhoneCode: 'old-p' },
    })
    expect(getAccessToken()).toBe(JWT)
    expect(getRefreshToken()).toBe('rt-jti-1')
    expect(getSignCredentials()?.signKey).toBe('sign-key-1')
  })

  it('changeWechatPhone 响应缺 signKey 时旧 signKey 也被清（不留已撤销凭据）', async () => {
    setSignCredentials({ signKey: 'old-key', signKeyId: 'old-id', expiresAt: 1 })
    mockPostRoutes({
      [AuthRoutes.WECHAT_PHONE_CHANGE]: {
        status: 'bound',
        accessToken: JWT,
        sessionKey: 's',
        refreshToken: 'rt-new',
        clientType: 'miniapp',
      },
    })

    await changeWechatPhone({ newPhoneCode: 'new-p', oldPhoneCode: 'old-p' })

    expect(getAccessToken()).toBe(JWT)
    expect(getSignCredentials()).toBeNull()
  })

  it('changeWechatPhone 提供 oldPhoneCode 时不再额外取 wx.login code', async () => {
    mockPostRoutes({ [AuthRoutes.WECHAT_PHONE_CHANGE]: WECHAT_TOKEN_RESPONSE })
    const port = { login: vi.fn(async () => ({ code: 'should-not-run' })) }

    await changeWechatPhone({ newPhoneCode: 'new-p', oldPhoneCode: 'old-p', port })

    expect(port.login).not.toHaveBeenCalled()
  })

  it('getWechatStatus 走 GET /auth/wechat/status', async () => {
    const get = vi.spyOn(httpClient, 'get').mockResolvedValue({
      bound: true,
      appId: 'wx',
      unionidBound: false,
      phoneMasked: '138****0000',
    })

    await expect(getWechatStatus()).resolves.toMatchObject({ bound: true })
    expect(get).toHaveBeenCalledWith({ url: AuthRoutes.WECHAT_STATUS })
  })
})

describe('miniAppWechatError', () => {
  it('保留 code / httpCode 与 name', () => {
    const error = new MiniAppWechatError('WECHAT_BINDING_CONFLICT', 'conflict', 40133)
    expect(error).toMatchObject({
      name: 'MiniAppWechatError',
      code: 'WECHAT_BINDING_CONFLICT',
      httpCode: 40133,
      message: 'conflict',
    })
  })
})
