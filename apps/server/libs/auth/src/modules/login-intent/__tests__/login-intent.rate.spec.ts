import type { AppTechCacheService } from '@walnut-server/cache'
import { HttpException } from '@nestjs/common'
import { stripWalnutAdminCacheKey } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it } from 'vitest'
import {
  LOGIN_INTENT_RATE_LIMITS,
  LoginIntentRateDimension,
  LoginIntentRateService,
} from '../login-intent.rate.service'

/**
 * Q3 · LoginIntentRateService 单测（真实 Redis 语义用内存替身镜像 INCR + TTL）。
 *
 * 判据：每个维度独立计数、窗口内第 limit+1 次抛 42901 + retryAfterSec、
 * 键族里只有 sha256 摘要（不含 deviceId / ticket / IP / userId 原文）。
 */

interface IEntry {
  value: number
  expireAt: number
}

class MemoryRateCache {
  private readonly entries = new Map<string, IEntry>()

  readonly redis = {
    ttl: async (fullKey: string): Promise<number> => {
      const key = stripWalnutAdminCacheKey(fullKey)
      const entry = this.entries.get(key)
      if (entry === undefined) return -2
      const remaining = Math.ceil((entry.expireAt - Date.now()) / 1000)
      return remaining > 0 ? remaining : -2
    },
  }

  async incr(key: string, ttl = 0): Promise<number> {
    const current = this.entries.get(key)
    if (current === undefined || current.expireAt <= Date.now()) {
      const expireAt = ttl > 0 ? Date.now() + ttl * 1000 : Number.POSITIVE_INFINITY
      this.entries.set(key, { value: 1, expireAt })
      return 1
    }
    current.value += 1
    return current.value
  }

  keys(): string[] {
    return [...this.entries.keys()]
  }

  ttlOf(key: string): number {
    const entry = this.entries.get(key)
    return entry === undefined ? -2 : Math.ceil((entry.expireAt - Date.now()) / 1000)
  }
}

function makeService() {
  const cache = new MemoryRateCache()
  const service = new LoginIntentRateService(cache as unknown as AppTechCacheService)
  return { cache, service }
}

async function rejectionOf(task: Promise<void>): Promise<HttpException> {
  try {
    await task
  } catch (error) {
    return error as HttpException
  }
  throw new Error('expected the rate limiter to reject')
}

describe('login intent rate：维度与 42901', () => {
  it('create device：5 次放行，第 6 次 42901 + retryAfterSec，键里只有摘要', async () => {
    const { cache, service } = makeService()
    const deviceId = 'd1_0123456789abcdef0123456789abcdef'
    const ipHash = 'b'.repeat(64)
    const limit = LOGIN_INTENT_RATE_LIMITS[LoginIntentRateDimension.CREATE_DEVICE]

    for (let index = 0; index < limit.limit; index += 1) {
      await expect(service.assertCreate({ deviceId, ipDigest: ipHash })).resolves.toBeUndefined()
    }

    const error = await rejectionOf(service.assertCreate({ deviceId, ipDigest: ipHash }))
    expect(error).toBeInstanceOf(WalnutAdminExceptionTooManyRequestsRateLimited)

    const response = error.getResponse() as {
      errCode: number
      meta: { dimension: string; action: string; retryAfterSec: number }
    }
    expect(response.errCode).toBe(42901)
    expect(response.meta.dimension).toBe(LoginIntentRateDimension.CREATE_DEVICE)
    expect(response.meta.action).toBe('create')
    expect(response.meta.retryAfterSec).toBeGreaterThan(0)

    const keys = cache.keys()
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) {
      expect(key.startsWith(`${WalnutAdminConstAppCacheKeys.AUTH_INTENT_RATE}:`)).toBe(true)
      const suffix = key.slice(`${WalnutAdminConstAppCacheKeys.AUTH_INTENT_RATE}:`.length)
      expect(suffix).toMatch(/^[a-z]+:[a-z]+:[0-9a-f]{32}$/)
      expect(key).not.toContain(deviceId)
      expect(key).not.toContain(ipHash)
    }

    const firstKey = keys[0]!
    expect(cache.ttlOf(firstKey)).toBeGreaterThan(0)
    expect(cache.ttlOf(firstKey)).toBeLessThanOrEqual(limit.windowSec)
  })

  it('status：device 维度第 41 次拒绝（窗口 TTL 60s）', async () => {
    const { service } = makeService()
    const deviceId = 'd1_status'
    const ticket = 'ticket-value-that-must-not-appear-in-keys'
    const limit = LOGIN_INTENT_RATE_LIMITS[LoginIntentRateDimension.STATUS_DEVICE]

    for (let index = 0; index < limit.limit; index += 1) {
      await service.assertStatus({ deviceId, ticket })
    }

    const error = await rejectionOf(service.assertStatus({ deviceId, ticket }))
    const response = error.getResponse() as {
      errCode: number
      meta: { dimension: string; retryAfterSec: number }
    }

    expect(response.errCode).toBe(42901)
    expect(response.meta.dimension).toBe(LoginIntentRateDimension.STATUS_DEVICE)
    expect(response.meta.retryAfterSec).toBeGreaterThan(0)
    expect(limit.windowSec).toBe(60)
  })

  it('scan / confirm / exchange：各自独立计数，票据原文不进键', async () => {
    const { cache, service } = makeService()
    const userId = 'u_1'
    const deviceId = 'd1_scan'
    const ticket = 'ticket-'.repeat(10)
    const scanLimit = LOGIN_INTENT_RATE_LIMITS[LoginIntentRateDimension.SCAN_USER]
    const confirmLimit = LOGIN_INTENT_RATE_LIMITS[LoginIntentRateDimension.CONFIRM_USER]
    const exchangeLimit = LOGIN_INTENT_RATE_LIMITS[LoginIntentRateDimension.EXCHANGE_DEVICE]

    for (let index = 0; index < scanLimit.limit; index += 1) {
      await service.assertScan({ userId, deviceId })
    }
    const scanError = await rejectionOf(service.assertScan({ userId, deviceId }))
    expect((scanError.getResponse() as { meta: { dimension: string } }).meta.dimension).toBe(
      LoginIntentRateDimension.SCAN_USER,
    )

    for (let index = 0; index < confirmLimit.limit; index += 1) {
      await service.assertConfirm({ userId, deviceId })
    }
    const confirmError = await rejectionOf(service.assertConfirm({ userId, deviceId }))
    expect((confirmError.getResponse() as { meta: { dimension: string } }).meta.dimension).toBe(
      LoginIntentRateDimension.CONFIRM_USER,
    )

    for (let index = 0; index < exchangeLimit.limit; index += 1) {
      await service.assertExchange({ deviceId, ticket })
    }
    const exchangeError = await rejectionOf(service.assertExchange({ deviceId, ticket }))
    expect((exchangeError.getResponse() as { meta: { dimension: string } }).meta.dimension).toBe(
      LoginIntentRateDimension.EXCHANGE_DEVICE,
    )

    expect(cache.keys().join('|')).not.toContain(ticket)
    expect(cache.keys().join('|')).not.toContain(userId)
  })

  it('空值跳过计数（缺失 deviceId / IP 不制造空摘要键）', async () => {
    const { cache, service } = makeService()

    await service.assertCreate({ deviceId: '', ipDigest: null })
    await service.assertStatus({ deviceId: '', ticket: '' })

    expect(cache.keys()).toHaveLength(0)
  })
})
