import {
  ClientType,
  RequestHeaders,
  SecurityRoutes,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAuthSession, clearDeviceId, getAccessToken, setDeviceId } from '@/api/auth-token'
import { capTokenClient } from '@/api/cap'
import { axiosInstance, miniappAxiosConfig } from './axios-client'
import { MiniAppHttpError } from './http-client'

/**
 * 小程序 CAP 传输层接缝：
 * - 普通请求带 X-Cap-Token（内存 token）；CAP raw 请求绕过信封 / auth / 签名，带设备与指纹；
 * - 40111 / 40116 / 40117 单飞求解一次并重放；CAP 端点自身不重试；失败保留会话。
 */

type RequestInterceptor = NonNullable<
  (typeof miniappAxiosConfig.transformers)['requestInterceptors']
>
type ResponseInterceptor = NonNullable<
  (typeof miniappAxiosConfig.transformers)['responseInterceptors']
>

const responseInterceptors = miniappAxiosConfig.transformers
  .responseInterceptors as ResponseInterceptor
const requestInterceptors = miniappAxiosConfig.transformers
  .requestInterceptors as RequestInterceptor

function throughInterceptor(status: number, data: unknown, config: Record<string, unknown>) {
  return responseInterceptors({
    status,
    data,
    config: { headers: {}, ...config },
  } as unknown as Parameters<ResponseInterceptor>[0])
}

function failureEnvelope(code: number) {
  return JSON.stringify({ code, msg: 'cap error', data: null })
}

function configOf(overrides: Record<string, unknown> = {}) {
  return {
    url: '/auth/otp/send',
    method: 'POST',
    headers: {},
    ...overrides,
  } as unknown as Parameters<RequestInterceptor>[0]
}

beforeEach(() => {
  clearAuthSession()
  clearDeviceId()
  capTokenClient.reset()
})

afterEach(() => {
  clearAuthSession()
  clearDeviceId()
  capTokenClient.reset()
  vi.restoreAllMocks()
})

describe('axios-client CAP 请求头与 raw 通道', () => {
  it('普通请求：有 CAP token 时带 X-Cap-Token；无 token 不带', async () => {
    vi.spyOn(capTokenClient, 'getToken').mockReturnValueOnce('cap:mem-token')
    const withToken = await requestInterceptors(configOf())
    expect(withToken.headers[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]).toBe('cap:mem-token')

    vi.spyOn(capTokenClient, 'getToken').mockReturnValueOnce(null)
    const without = await requestInterceptors(configOf())
    expect(without.headers[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]).toBeUndefined()
  })

  it('cAP 端点 URL 自身不带 X-Cap-Token（避免递归）', async () => {
    vi.spyOn(capTokenClient, 'getToken').mockReturnValue('cap:mem-token')
    const config = await requestInterceptors(configOf({ url: SecurityRoutes.CAP_CHALLENGE }))
    expect(config.headers[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]).toBeUndefined()
  })

  it('cAP raw 请求：带 client-type / device / fingerprint，无 auth / RT / 签名；响应绕过信封', async () => {
    setDeviceId(`d1_${'a'.repeat(32)}`)
    const config = await requestInterceptors(
      configOf({
        url: SecurityRoutes.CAP_CHALLENGE,
        __capRequest: true,
        __rawResponse: true,
        headers: {},
      }),
    )

    expect(config.headers[WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]).toBe(ClientType.MINIAPP)
    expect(config.headers[WalnutAdminConstAuthHeaderKeys.DEVICE_ID]).toBe(`d1_${'a'.repeat(32)}`)
    expect(config.headers[RequestHeaders.FINGERPRINT]).toBe(`d1_${'a'.repeat(32)}`)
    expect(config.headers[RequestHeaders.AUTHORIZATION]).toBeUndefined()
    expect(config.headers[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]).toBeUndefined()
    expect(config.headers[RequestHeaders.SIGN]).toBeUndefined()

    const challengeBody = { challenge: { c: 10, s: 16, d: 4 }, token: 'tok', expires: 1 }
    await expect(
      throughInterceptor(200, challengeBody, {
        url: SecurityRoutes.CAP_CHALLENGE,
        __capRequest: true,
        __rawResponse: true,
      }),
    ).resolves.toEqual({ status: 200, data: challengeBody })
  })
})

describe('axios-client CAP 401 重试', () => {
  it.each([
    WalnutAdminConstAppResponseCode.UNAUTHORIZED_BOT_VERIFY_FAILED,
    WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
    WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
  ])('%i：失效旧 token → 单飞求解 → 带 __capRetried 重放一次', async (code) => {
    const invalidate = vi.spyOn(capTokenClient, 'invalidate')
    vi.spyOn(capTokenClient, 'getToken').mockReturnValue('old:token')
    const solve = vi.spyOn(capTokenClient, 'solve').mockResolvedValue('new:token')
    const request = vi.spyOn(axiosInstance, 'request').mockResolvedValue('replayed')

    await expect(
      throughInterceptor(401, failureEnvelope(code), {
        url: '/auth/otp/send',
        headers: { [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: 'old:token' },
      }),
    ).resolves.toBe('replayed')

    expect(invalidate).toHaveBeenCalledWith('old:token')
    expect(solve).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ url: '/auth/otp/send', __capRetried: true }),
    )
  })

  it('并发请求已有新 token：不再失效 / 求解，直接重放', async () => {
    vi.spyOn(capTokenClient, 'getToken').mockReturnValue('new:token')
    const invalidate = vi.spyOn(capTokenClient, 'invalidate')
    const solve = vi.spyOn(capTokenClient, 'solve')
    vi.spyOn(axiosInstance, 'request').mockResolvedValue('replayed')

    await expect(
      throughInterceptor(401, failureEnvelope(40116), {
        url: '/auth/otp/send',
        headers: { [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: 'old:token' },
      }),
    ).resolves.toBe('replayed')

    expect(invalidate).not.toHaveBeenCalled()
    expect(solve).not.toHaveBeenCalled()
  })

  it('已重试 / CAP 端点自身 / 求解失败 → 不递归重放，抛原始 CAP 错误并保留会话', async () => {
    const solve = vi.spyOn(capTokenClient, 'solve')
    const request = vi.spyOn(axiosInstance, 'request')

    await expect(
      throughInterceptor(401, failureEnvelope(40117), {
        url: '/auth/otp/send',
        __capRetried: true,
        headers: {},
      }),
    ).rejects.toMatchObject({ code: 40117 })
    expect(solve).not.toHaveBeenCalled()

    await expect(
      throughInterceptor(401, failureEnvelope(40117), {
        url: SecurityRoutes.CAP_CHALLENGE,
        headers: {},
      }),
    ).rejects.toMatchObject({ code: 40117 })
    expect(solve).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()

    // 求解失败：保留原始 CAP 错误码与会话
    vi.spyOn(capTokenClient, 'getToken').mockReturnValue('old:token')
    solve.mockRejectedValueOnce(new Error('wasm blocked'))
    await expect(
      throughInterceptor(401, failureEnvelope(40116), {
        url: '/auth/otp/send',
        headers: { [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: 'old:token' },
      }),
    ).rejects.toMatchObject({ code: 40116 })
    expect(request).not.toHaveBeenCalled()
  })

  it('cAP 重试成功后保留会话；非 CAP 错误不走 CAP 求解', async () => {
    const token = 'header.eyJ1c2VyTmFtZSI6ImFsaWNlIiwidXNlcklkIjoidTEifQ.signature'
    // 会话使用内存兜底（Node 无 wx），无需真实加密存储
    const { setAuthSession } = await import('@/api/auth-token')
    setAuthSession({ accessToken: token, sessionKey: '', userName: 'alice' })

    const solve = vi.spyOn(capTokenClient, 'solve')
    await expect(
      throughInterceptor(401, failureEnvelope(40122), {
        url: '/x',
        headers: { Authorization: `Bearer ${token}` },
      }),
    ).rejects.toBeInstanceOf(MiniAppHttpError)
    expect(solve).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe(token)
  })
})
