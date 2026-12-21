import type { MiniAppOtpErrorCode } from './otp'
import { AuthRoutes, SystemEndpointRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { isExportKey } from '@walnut/crypto-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import {
  clearAuthSession,
  clearDeviceId,
  getAccessToken,
  getDeviceId,
  getRefreshToken,
} from './auth-token'
import {
  isLoginIdentifierValid,
  loginWithOtp,
  MiniAppOtpError,
  sendOtpCode,
  toMiniAppOtpError,
} from './otp'

/**
 * OTP send / verify 的 mock 闭环：不依赖真实后端，`httpClient` 用 spy 模拟
 * 设备登记与 OTP 端点响应；断言请求体、设备先登记、token 落盘与错误码映射。
 */

const JWT = 'header.eyJ1c2VyTmFtZSI6ImFsaWNlIiwidXNlcklkIjoidTEifQ.signature'

function mockPostRoutes(routes: Record<string, unknown>) {
  const post = vi.spyOn(httpClient, 'post')
  const calls: Array<{ url: string; data?: unknown }> = []

  post.mockImplementation(((config: { url: string; data?: unknown }) => {
    calls.push(config)
    if (!(config.url in routes)) {
      return Promise.reject(new Error(`unexpected POST ${config.url}`))
    }
    return Promise.resolve(routes[config.url])
  }) as never)

  return { post, calls }
}

const AUTH_SUCCESS = {
  accessToken: JWT,
  sessionKey: 'otp-session-key',
  refreshToken: 'rt-jti-otp',
  clientType: 'miniapp' as const,
}

beforeEach(() => {
  clearAuthSession()
  clearDeviceId()
})

afterEach(() => {
  clearAuthSession()
  clearDeviceId()
  vi.restoreAllMocks()
})

describe('sendOtpCode（设备登记 → /auth/otp/send）', () => {
  it('先登记设备，再发送规范化后的标识；body 不带 clientType（header 声明端）', async () => {
    const { calls } = mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      [AuthRoutes.OTP_SEND]: true,
    })

    await expect(sendOtpCode({ type: 'sms', identifier: ' 13800138000 ' })).resolves.toBe(true)

    expect(calls.map((call) => call.url)).toEqual([
      SystemEndpointRoutes.DEVICE_INITIAL,
      AuthRoutes.OTP_SEND,
    ])
    expect(calls[1]?.data).toEqual({ type: 'sms', identifier: '13800138000' })
    expect(getDeviceId()).toBe('d1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
  })

  it('已有 deviceId 时不重复登记', async () => {
    const first = mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_dddddddddddddddddddddddddddddddd' },
      [AuthRoutes.OTP_SEND]: true,
    })
    await sendOtpCode({ type: 'email', identifier: 'a@x.com' })
    expect(
      first.calls.filter((call) => call.url === SystemEndpointRoutes.DEVICE_INITIAL),
    ).toHaveLength(1)

    const second = mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' },
      [AuthRoutes.OTP_SEND]: true,
    })
    await sendOtpCode({ type: 'email', identifier: 'a@x.com' })
    expect(second.calls.map((call) => call.url)).toEqual([AuthRoutes.OTP_SEND])
  })
})

describe('loginWithOtp（/auth/otp/verify → AT/RT/sessionKey 落盘）', () => {
  it('verify 带 clientType=miniapp（header 兼容体），成功后落 AT/RT/sessionKey', async () => {
    const { calls } = mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      [AuthRoutes.OTP_VERIFY]: AUTH_SUCCESS,
    })

    const session = await loginWithOtp({
      type: 'email',
      identifier: ' alice@example.com ',
      verifyCode: ' 123456 ',
    })

    expect(calls.map((call) => call.url)).toEqual([
      SystemEndpointRoutes.DEVICE_INITIAL,
      AuthRoutes.OTP_VERIFY,
    ])
    expect(calls[1]?.data).toEqual({
      type: 'email',
      identifier: 'alice@example.com',
      verifyCode: '123456',
      clientType: 'miniapp',
    })
    expect(session).toMatchObject({
      accessToken: JWT,
      sessionKey: 'otp-session-key',
      userName: 'alice',
    })
    // 非 OPAQUE 登录（OTP）：服务端响应无 exportKey → 客户端本地 CSPRNG 生成 64B / 86 字符
    expect(isExportKey(session.exportKey)).toBe(true)
    expect(session.exportKey).toHaveLength(86)
    expect(getAccessToken()).toBe(JWT)
    expect(getRefreshToken()).toBe('rt-jti-otp')
  })

  it('响应 clientType 非 miniapp ⇒ CLIENT_MISMATCH，不落 token', async () => {
    mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      [AuthRoutes.OTP_VERIFY]: { ...AUTH_SUCCESS, clientType: 'admin-web' },
    })

    await expect(
      loginWithOtp({ type: 'sms', identifier: '13800138000', verifyCode: '123456' }),
    ).rejects.toMatchObject({ code: 'UNKNOWN' })
    expect(getAccessToken()).toBe('')
  })
})

describe('toMiniAppOtpError（错误码矩阵）', () => {
  const cases: Array<[number, MiniAppOtpErrorCode]> = [
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT, 'REALM_CONFLICT'],
    [WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS, 'RATE_LIMITED'],
    [WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED, 'RATE_LIMITED'],
    [WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN, 'CHANNEL_DISABLED'],
    [WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN, 'CHANNEL_UNAVAILABLE'],
    [WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE, 'CHANNEL_UNAVAILABLE'],
    [WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR, 'INVALID_IDENTIFIER'],
    [WalnutAdminConstAppResponseCode.BAD_REQUEST, 'INVALID_VERIFY_CODE'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS, 'INVALID_CREDENTIALS'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED, 'SIGNUP_BANNED'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED, 'ACCOUNT_BANNED'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH, 'DUPLICATE_SIGN_IN'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED, 'SESSION_ENDED'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED, 'SESSION_ENDED'],
  ]

  it.each(cases)('%i ⇒ %s', (httpCode, expected) => {
    expect(toMiniAppOtpError(new MiniAppHttpError(httpCode, 'x'))).toMatchObject({
      code: expected,
      httpCode,
    })
  })

  it('未知业务码 / 普通 Error 落到 UNKNOWN，不吞原始信息', () => {
    expect(toMiniAppOtpError(new MiniAppHttpError(49999, 'boom')).code).toBe('UNKNOWN')
    expect(toMiniAppOtpError(new Error('network'))).toMatchObject({
      code: 'UNKNOWN',
      message: 'network',
    })
  })

  it('miniAppOtpError 直接透传', () => {
    const error = new MiniAppOtpError('RATE_LIMITED', 'slow down', 42901)
    expect(toMiniAppOtpError(error)).toBe(error)
  })
})

describe('isLoginIdentifierValid（客户端快速判定）', () => {
  it.each([
    ['sms', '13800138000', true],
    ['sms', '+86 138-0013-8000', true],
    ['sms', '123', false],
    ['sms', 'abc', false],
    ['email', 'a@x.com', true],
    ['email', ' A@X.COM ', true],
    ['email', 'a@x', true],
    ['email', 'ax.com', false],
    ['email', 'a@@x.com', false],
    ['email', `${'a'.repeat(250)}@x.com`, false],
  ] as const)('%s %s ⇒ %s', (type, identifier, expected) => {
    expect(isLoginIdentifierValid(type, identifier)).toBe(expected)
  })
})
