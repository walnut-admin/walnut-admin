import type { HttpClient } from '@/http/http-client'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as ResponseCode,
  SystemEndpointRoutes,
} from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { MiniAppHttpError } from '@/http/http-client'
import { createMfaApi, describeMiniAppMfaError, MiniAppMfaError, toMiniAppMfaError } from './mfa'

const STATUS = [
  { enabled: true, type: 'totp' as const },
  { enabled: false, type: 'webauthn' as const },
]

function clientWith(
  options: {
    get?: (config: { url: string }) => Promise<unknown>
    post?: (config: { url: string; data?: unknown }) => Promise<unknown>
  } = {},
) {
  const get = vi.fn(options.get ?? (async () => STATUS))
  const post = vi.fn(
    options.post ?? (async () => ({ accessToken: 'new-at', refreshToken: 'new-rt' })),
  )
  return {
    client: { get, post } as unknown as Pick<HttpClient, 'get' | 'post'>,
    get,
    post,
  }
}

describe('createMfaApi', () => {
  it('status 走 /auth/mfa/status；非数组响应收敛为空数组', async () => {
    const { client, get } = clientWith()
    const api = createMfaApi(client)

    await expect(api.getStatus()).resolves.toEqual(STATUS)
    expect(get).toHaveBeenCalledExactlyOnceWith({ url: AuthRoutes.MFA_STATUS })

    const broken = clientWith({ get: async () => ({ nope: true }) })
    await expect(createMfaApi(broken.client).getStatus()).resolves.toEqual([])
  })

  it('verify 走现有 TOTP 端点（不新造端点），body = { code, trusted }', async () => {
    const { client, post } = clientWith()
    const api = createMfaApi(client)

    await expect(api.verifyTotp(' 123456 ', false)).resolves.toEqual({
      accessToken: 'new-at',
      refreshToken: 'new-rt',
    })
    expect(post).toHaveBeenCalledExactlyOnceWith({
      url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
      data: { code: '123456', trusted: false },
    })
  })

  it('备用码原样交给服务端归一化（不在客户端改写字符集）', async () => {
    const { client, post } = clientWith()
    await createMfaApi(client).verifyTotp('abcd-efgh-jklm', true)

    expect(post).toHaveBeenCalledWith({
      url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY,
      data: { code: 'abcd-efgh-jklm', trusted: true },
    })
  })
})

describe('toMiniAppMfaError / 40114 / 40115 / 40122', () => {
  it('40114 与 40115 映射为不同错误，文案可区分', () => {
    const required = toMiniAppMfaError(
      new MiniAppHttpError(ResponseCode.UNAUTHORIZED_MFA_REQUIRED, 'mfa required'),
    )
    const failed = toMiniAppMfaError(
      new MiniAppHttpError(ResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED, 'mfa failed'),
    )

    expect(required.code).toBe('MFA_REQUIRED')
    expect(failed.code).toBe('MFA_VERIFY_FAILED')
    expect(describeMiniAppMfaError(required)).toContain('需要')
    expect(describeMiniAppMfaError(failed)).toContain('验证码')
  })

  it('40122 映射为 CLIENT_NOT_ALLOWED，文案说明当前端尚未开放', () => {
    const error = toMiniAppMfaError(
      new MiniAppHttpError(ResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'not allowed'),
    )

    expect(error.code).toBe('CLIENT_NOT_ALLOWED')
    expect(describeMiniAppMfaError(error)).toContain('当前端')
  })

  it('40101/40102/40123/40124 → SESSION_ENDED；40401 → NOT_ENROLLED', () => {
    for (const code of [
      ResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
      ResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      ResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
      ResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
    ]) {
      expect(toMiniAppMfaError(new MiniAppHttpError(code, 'session')).code).toBe('SESSION_ENDED')
    }
    expect(
      toMiniAppMfaError(new MiniAppHttpError(ResponseCode.NOT_FOUND_DATA_NOT_FOUND, '404')).code,
    ).toBe('NOT_ENROLLED')
  })

  it('已分类错误原样返回；未知错误保留原文', () => {
    const known = new MiniAppMfaError('INVALID_CODE', 'known', 40000)
    expect(toMiniAppMfaError(known)).toBe(known)
    expect(describeMiniAppMfaError(new Error('boom'))).toBe('boom')
  })
})
