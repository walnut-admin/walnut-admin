import type { MiniAppPasswordError } from './app-password'
import { AuthRoutes, SystemEndpointRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import {
  changeAppPassword,
  loginWithPassword,
  sendPasswordReauthOtp,
  setAppPassword,
  toMiniAppPasswordError,
  verifyPasswordReauthOtp,
} from './app-password'
import { clearAuthSession, clearDeviceId, getAccessToken, getRefreshToken } from './auth-token'

const JWT = 'header.eyJ1c2VyTmFtZSI6ImFsaWNlIiwidXNlcklkIjoidTEifQ.signature'

function mockPostRoutes(routes: Record<string, unknown>) {
  const post = vi.spyOn(httpClient, 'post')
  const calls: Array<{ url: string; data?: unknown }> = []

  post.mockImplementation(((config: { url: string; data?: unknown }) => {
    calls.push(config)
    if (!(config.url in routes)) {
      return Promise.reject(new Error(`unexpected POST ${config.url}`))
    }
    const value = routes[config.url]
    if (value instanceof Error) return Promise.reject(value)
    return Promise.resolve(value)
  }) as never)

  return { post, calls }
}

const AUTH_SUCCESS = {
  accessToken: JWT,
  sessionKey: 'password-session-key',
  refreshToken: 'rt-jti-password',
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

describe('loginWithPassword（设备登记 → /auth/app/password/login）', () => {
  it('成功后落 AT/RT/sessionKey，body 带规范化标识 + clientType=miniapp', async () => {
    const { calls } = mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_test' },
      [AuthRoutes.APP_PASSWORD_LOGIN]: AUTH_SUCCESS,
    })

    const session = await loginWithPassword({
      type: 'email',
      identifier: ' alice@example.com ',
      password: 'correct-horse-battery',
    })

    expect(calls.map((call) => call.url)).toEqual([
      SystemEndpointRoutes.DEVICE_INITIAL,
      AuthRoutes.APP_PASSWORD_LOGIN,
    ])
    expect(calls[1]?.data).toEqual({
      type: 'email',
      identifier: 'alice@example.com',
      password: 'correct-horse-battery',
      clientType: 'miniapp',
    })
    expect(session).toEqual({
      accessToken: JWT,
      sessionKey: 'password-session-key',
      userName: 'alice',
    })
    expect(getAccessToken()).toBe(JWT)
    expect(getRefreshToken()).toBe('rt-jti-password')
  })

  it('40103 → INVALID_CREDENTIALS（不落 token）', async () => {
    mockPostRoutes({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: 'd1_test' },
      [AuthRoutes.APP_PASSWORD_LOGIN]: new MiniAppHttpError(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
        'invalid credentials',
      ),
    })

    await expect(
      loginWithPassword({ type: 'sms', identifier: '13800138000', password: 'wrong-pass' }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
    expect(getAccessToken()).toBe('')
  })
})

describe('设置 / 修改密码端点', () => {
  it('reauth send / verify / set / change 走 contract 路由', async () => {
    const { calls } = mockPostRoutes({
      [AuthRoutes.APP_PASSWORD_REAUTH_OTP_SEND]: true,
      [AuthRoutes.APP_PASSWORD_REAUTH_OTP_VERIFY]: {
        reauthToken: 'ticket-1',
        expiresIn: 300,
      },
      [AuthRoutes.APP_PASSWORD_SET]: true,
      [AuthRoutes.APP_PASSWORD_CHANGE]: true,
    })

    await expect(sendPasswordReauthOtp('email')).resolves.toBe(true)
    await expect(
      verifyPasswordReauthOtp({ type: 'email', verifyCode: ' 123456 ' }),
    ).resolves.toEqual({ reauthToken: 'ticket-1', expiresIn: 300 })
    await expect(
      setAppPassword({ password: 'correct-horse-battery', reauthToken: 'ticket-1' }),
    ).resolves.toBe(true)
    await expect(
      changeAppPassword({
        currentPassword: 'correct-horse-battery',
        newPassword: 'another-password-2026',
      }),
    ).resolves.toBe(true)

    expect(calls.map((call) => call.url)).toEqual([
      AuthRoutes.APP_PASSWORD_REAUTH_OTP_SEND,
      AuthRoutes.APP_PASSWORD_REAUTH_OTP_VERIFY,
      AuthRoutes.APP_PASSWORD_SET,
      AuthRoutes.APP_PASSWORD_CHANGE,
    ])
    expect(calls[1]?.data).toEqual({ type: 'email', verifyCode: '123456' })
    expect(calls[3]?.data).toEqual({
      currentPassword: 'correct-horse-battery',
      newPassword: 'another-password-2026',
    })
  })

  it('错误码映射覆盖 40103 / 40137 / 40108 / 50301 / 42901 / 40000 / 40120', () => {
    const cases: Array<[number, string]> = [
      [WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS, 'INVALID_CREDENTIALS'],
      [WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT, 'REALM_CONFLICT'],
      [WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED, 'SIGNUP_BANNED'],
      [WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN, 'CHANNEL_DISABLED'],
      [WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS, 'RATE_LIMITED'],
      [WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED, 'RATE_LIMITED'],
      [WalnutAdminConstAppResponseCode.BAD_REQUEST, 'PASSWORD_POLICY'],
      [WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE, 'SESSION_ENDED'],
    ]

    for (const [httpCode, expected] of cases) {
      const mapped = toMiniAppPasswordError(new MiniAppHttpError(httpCode, 'x'))
      expect(mapped.code, String(httpCode)).toBe(expected)
      expect((mapped as MiniAppPasswordError).httpCode).toBe(httpCode)
    }

    // reauth OTP 端点的 40000 是验证码错误，不是口令策略
    expect(
      toMiniAppPasswordError(
        new MiniAppHttpError(WalnutAdminConstAppResponseCode.BAD_REQUEST, 'x'),
        'INVALID_VERIFY_CODE',
      ).code,
    ).toBe('INVALID_VERIFY_CODE')
  })
})
