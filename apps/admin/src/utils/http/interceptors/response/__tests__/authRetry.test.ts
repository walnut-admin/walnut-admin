import type { AxiosRequestConfig } from 'axios'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { createAuthRetryHandler } from '../authRetry'

function createPersistentHarness(code: number) {
  let handle: ReturnType<typeof createAuthRetryHandler<string>> | undefined
  const refreshToken = vi.fn(async () => {})
  const refreshSignKey = vi.fn(async () => {})
  const replay = vi.fn(async (config: AxiosRequestConfig) => {
    // 模拟重放后服务端仍返回同一错误码 ⇒ 再次进入拦截器
    const outcome = await handle!(code, config)
    if (outcome.handled) return outcome.value
    throw new Error(`[${code}] persistent`)
  })

  handle = createAuthRetryHandler<string>({ refreshToken, refreshSignKey, replay })

  return { handle, refreshToken, refreshSignKey, replay }
}

describe('响应拦截器认证/签名重放上限（CL-05）', () => {
  it.each([
    [Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED, 'refresh'],
    [Code.UNAUTHORIZED_AUTHZ_VERSION_STALE, 'refresh'],
    [Code.UNAUTHORIZED_EXPIRED_SIGNATURE, 'sign'],
    [Code.UNAUTHORIZED_INVALID_SIGNATURE, 'sign'],
  ] as const)('持久 %i 最多重放一次后 reject（%s）', async (code, kind) => {
    const harness = createPersistentHarness(code)
    const config: AxiosRequestConfig = {}

    await expect(harness.handle(code, config)).rejects.toThrow(`[${code}] persistent`)

    if (kind === 'refresh') {
      expect(harness.refreshToken).toHaveBeenCalledTimes(1)
      expect(harness.refreshSignKey).not.toHaveBeenCalled()
      expect(config._refreshTokenRetried).toBe(true)
    } else {
      expect(harness.refreshToken).not.toHaveBeenCalled()
      expect(harness.refreshSignKey).toHaveBeenCalledTimes(1)
      expect(config._signRetried).toBe(true)
    }

    // 关键：重放本身只发生一次，不会再次触发刷新/重放
    expect(harness.replay).toHaveBeenCalledTimes(1)
  })

  it.each([Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED, Code.UNAUTHORIZED_AUTHZ_VERSION_STALE])(
    '正常刷新链路：%i 刷新一次并重放返回数据',
    async (code) => {
      const refreshToken = vi.fn(async () => {})
      const refreshSignKey = vi.fn(async () => {})
      const replay = vi.fn(async () => 'ok')
      const handle = createAuthRetryHandler<string>({ refreshToken, refreshSignKey, replay })
      const config: AxiosRequestConfig = {}

      await expect(handle(code, config)).resolves.toEqual({ handled: true, value: 'ok' })
      expect(refreshToken).toHaveBeenCalledTimes(1)
      expect(refreshToken).toHaveBeenCalledWith(config)
      expect(refreshSignKey).not.toHaveBeenCalled()
      expect(replay).toHaveBeenCalledWith(config)
      expect(config._refreshTokenRetried).toBe(true)
    },
  )

  it('40113 也先重取 signKey 再重放一次（服务端 key 缓存缺失时旧 key 重放必再失败）', async () => {
    const calls: string[] = []
    const refreshToken = vi.fn(async () => {})
    const refreshSignKey = vi.fn(async () => {
      calls.push('refreshSignKey')
    })
    const replay = vi.fn(async () => {
      calls.push('replay')
      return 'ok'
    })
    const handle = createAuthRetryHandler<string>({ refreshToken, refreshSignKey, replay })
    const config: AxiosRequestConfig = {}

    await expect(handle(Code.UNAUTHORIZED_EXPIRED_SIGNATURE, config)).resolves.toEqual({
      handled: true,
      value: 'ok',
    })
    expect(calls).toEqual(['refreshSignKey', 'replay'])
    expect(refreshSignKey).toHaveBeenCalledTimes(1)
    expect(replay).toHaveBeenCalledTimes(1)
    expect(config._signRetried).toBe(true)
  })

  it('40112 先重取 signKey 再重放一次', async () => {
    const refreshToken = vi.fn(async () => {})
    const refreshSignKey = vi.fn(async () => {})
    const replay = vi.fn(async () => 'ok')
    const handle = createAuthRetryHandler<string>({ refreshToken, refreshSignKey, replay })
    const config: AxiosRequestConfig = {}

    await expect(handle(Code.UNAUTHORIZED_INVALID_SIGNATURE, config)).resolves.toEqual({
      handled: true,
      value: 'ok',
    })
    expect(refreshSignKey).toHaveBeenCalledTimes(1)
    expect(replay).toHaveBeenCalledTimes(1)
    expect(config._signRetried).toBe(true)
  })

  it('已标记重试过的同一请求再次命中 → 返回 already-retried 不再调用依赖', async () => {
    const refreshToken = vi.fn(async () => {})
    const refreshSignKey = vi.fn(async () => {})
    const replay = vi.fn(async () => 'ok')
    const handle = createAuthRetryHandler<string>({ refreshToken, refreshSignKey, replay })
    const config: AxiosRequestConfig = {}

    await handle(Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED, config)
    const second = await handle(Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED, config)

    expect(second).toEqual({ handled: false, reason: 'already-retried' })
    expect(refreshToken).toHaveBeenCalledTimes(1)
    expect(replay).toHaveBeenCalledTimes(1)

    // 刷新标记与签名标记相互独立
    const signOutcome = await handle(Code.UNAUTHORIZED_EXPIRED_SIGNATURE, config)
    expect(signOutcome).toEqual({ handled: true, value: 'ok' })
  })

  it('刷新请求自身 40101/40120 不再触发刷新（防单飞队列自等待）', async () => {
    const refreshToken = vi.fn(async () => {})
    const refreshSignKey = vi.fn(async () => {})
    const replay = vi.fn(async () => 'ok')
    const handle = createAuthRetryHandler<string>({ refreshToken, refreshSignKey, replay })

    for (const code of [
      Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
      Code.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    ]) {
      const config: AxiosRequestConfig = { url: '/auth/refresh' }
      await expect(handle(code, config)).resolves.toEqual({
        handled: false,
        reason: 'not-retryable',
      })
      expect(config._refreshTokenRetried).toBeUndefined()
    }

    expect(refreshToken).not.toHaveBeenCalled()
    expect(replay).not.toHaveBeenCalled()
  })

  it('signKey 端点自身 40112/40113 不再触发重签（防单飞队列自等待）', async () => {
    const refreshToken = vi.fn(async () => {})
    const refreshSignKey = vi.fn(async () => {})
    const replay = vi.fn(async () => 'ok')
    const handle = createAuthRetryHandler<string>({ refreshToken, refreshSignKey, replay })

    for (const code of [Code.UNAUTHORIZED_INVALID_SIGNATURE, Code.UNAUTHORIZED_EXPIRED_SIGNATURE]) {
      const config: AxiosRequestConfig = { url: '/security/sign/aes-key' }
      await expect(handle(code, config)).resolves.toEqual({
        handled: false,
        reason: 'not-retryable',
      })
      expect(config._signRetried).toBeUndefined()
    }

    expect(refreshSignKey).not.toHaveBeenCalled()
    expect(replay).not.toHaveBeenCalled()
  })

  it('非认证/签名错误码直接返回 not-retryable，不设置标记', async () => {
    const refreshToken = vi.fn(async () => {})
    const refreshSignKey = vi.fn(async () => {})
    const replay = vi.fn(async () => 'ok')
    const handle = createAuthRetryHandler<string>({ refreshToken, refreshSignKey, replay })
    const config: AxiosRequestConfig = {}

    await expect(handle(Code.BAD_REQUEST, config)).resolves.toEqual({
      handled: false,
      reason: 'not-retryable',
    })
    expect(refreshToken).not.toHaveBeenCalled()
    expect(refreshSignKey).not.toHaveBeenCalled()
    expect(replay).not.toHaveBeenCalled()
    expect(config._refreshTokenRetried).toBeUndefined()
    expect(config._signRetried).toBeUndefined()
  })
})
