import { AuthRoutes, WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAuthSession,
  getAccessToken,
  getRefreshToken,
  setAuthSession,
  setRefreshToken,
} from '@/api/auth-token'
import { axiosInstance, miniappLegacyTransformers } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'

/**
 * 回滚开关回归：`USE_LEGACY_INTERCEPTORS = true` 时走的就是这组旧拦截器。
 * 默认（false）行为由 `miniapp-business.test.ts` 与既有 axios-client 测试覆盖。
 */
type LegacyResponse = NonNullable<(typeof miniappLegacyTransformers)['responseInterceptors']>

function throughLegacy(status: number, data: unknown, config: Record<string, unknown>) {
  const interceptor = miniappLegacyTransformers.responseInterceptors
  if (!interceptor) throw new Error('legacy response interceptor not configured')
  return interceptor({
    status,
    data,
    config,
  } as unknown as Parameters<LegacyResponse>[0]) as Promise<unknown>
}

function envelope(code: number, msg = `code ${code}`) {
  return JSON.stringify({ code, msg, data: null })
}

describe('回滚路径：旧 request/response 拦截器保留可用', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
    vi.unstubAllGlobals()
  })

  it('40101 → 刷新一次并带 __authRetried 重放（旧管线行为）', async () => {
    setAuthSession({ accessToken: 'expired-token', sessionKey: '', userName: 'me' })
    setRefreshToken('old-jti')
    const postSpy = vi
      .spyOn(axiosInstance, 'post')
      .mockResolvedValue({ accessToken: 'fresh-token', refreshToken: 'new-jti' })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('replayed')

    await expect(
      throughLegacy(401, envelope(Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED), {
        url: '/x',
        headers: { Authorization: 'Bearer expired-token' },
      }),
    ).resolves.toBe('replayed')

    expect(postSpy).toHaveBeenCalledWith({ url: AuthRoutes.REFRESH })
    expect(requestSpy).toHaveBeenCalledWith(
      expect.objectContaining({ url: '/x', __authRetried: true }),
    )
    expect(getAccessToken()).toBe('fresh-token')
    expect(getRefreshToken()).toBe('new-jti')
  })

  it('40122 能力拒绝保留会话；40109 撤 RT 后清态（旧管线行为）', async () => {
    setAuthSession({ accessToken: 'current-token', sessionKey: '', userName: 'me' })
    setRefreshToken('current-jti')
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const postSpy = vi.spyOn(axiosInstance, 'post').mockResolvedValue(true)

    await expect(
      throughLegacy(401, envelope(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED), {
        url: '/x',
        headers: { Authorization: 'Bearer current-token' },
      }),
    ).rejects.toBeInstanceOf(MiniAppHttpError)
    expect(getAccessToken()).toBe('current-token')

    await expect(
      throughLegacy(401, envelope(Code.UNAUTHORIZED_DUPLICATE_AUTH), {
        url: '/x',
        headers: { Authorization: 'Bearer current-token' },
      }),
    ).rejects.toMatchObject({ code: Code.UNAUTHORIZED_DUPLICATE_AUTH })
    expect(postSpy).toHaveBeenCalledWith({ url: AuthRoutes.SIGNOUT })
    expect(getAccessToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })
})
