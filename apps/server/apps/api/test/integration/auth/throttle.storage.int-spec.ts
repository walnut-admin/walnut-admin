import type { NestExpressApplication } from '@nestjs/platform-express'
import type { RedisClientType } from 'redis'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ThrottlerStorage } from '@nestjs/throttler'
import { AppTechRedisService } from '@walnut-server/cache'
import { buildThrottlerStorageKeys, RedisThrottlerStorage } from '@walnut-server/throttle'
import { createClient } from 'redis'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApiApp } from '../../api/helpers/create-api-app'

/**
 * AU-06 / BE-14：共享 Redis 限流存储的真实 Redis 集成验证。
 * - 两个 `RedisThrottlerStorage` 实例各用一条独立 Redis 连接（模拟两个应用实例），共享同一
 *   逻辑库/键前缀：并发请求合并为同一份配额（原子 EVAL，放行数恰为 limit）；
 * - 封禁窗口到期重置（blockDuration < ttl 时旧命中被清空）在真实 Lua 脚本上成立；
 * - 只操作本轮 `APP_CACHE_PREFIX` 下的唯一测试键，收尾按精确键 DEL，不执行 FLUSHDB/FLUSHALL。
 */

describe('限流共享存储：真实 Redis 多实例 / 原子性', () => {
  let app: NestExpressApplication
  let redisA: ReturnType<AppTechRedisService['getClient']>
  let redisB: RedisClientType
  let storageA: RedisThrottlerStorage
  let storageB: RedisThrottlerStorage
  const cleanupKeys: string[] = []

  function trackKeys(key: string, throttlerName = 'default'): void {
    const { metaKey, hitsKey } = buildThrottlerStorageKeys(key, throttlerName)
    cleanupKeys.push(metaKey, hitsKey)
  }

  beforeAll(async () => {
    app = await createApiApp()
    // 组合根装配确认：全局 ThrottlerStorage token 指向共享 Redis 存储（不是默认内存实现）
    expect(app.get(ThrottlerStorage)).toBeInstanceOf(RedisThrottlerStorage)

    const config = app.get(ConfigService)

    redisA = app.get(AppTechRedisService).getClient()
    redisB = createClient({
      socket: {
        host: config.get<string>('app.redis.host'),
        port: config.get<number>('app.redis.port'),
      },
      password: config.get<string>('app.redis.pass'),
      database: config.get<number>('app.redis.db') ?? 0,
    })
    await redisB.connect()

    storageA = new RedisThrottlerStorage(() => redisA)
    storageB = new RedisThrottlerStorage(() => redisB)
  })

  afterAll(async () => {
    if (cleanupKeys.length > 0 && redisB?.isOpen) {
      await redisB.del(cleanupKeys)
    }
    if (redisB?.isOpen) {
      await redisB.quit()
    }
    await app?.close()
  })

  it('两个实例两条连接共享一份配额：并发 12 发只放行 limit=5，且计数为 1..5', async () => {
    const key = `it-shared-${randomUUID()}`
    trackKeys(key)
    const limit = 5

    const results = await Promise.all(
      Array.from({ length: 12 }, async (_, index) =>
        (index % 2 === 0 ? storageA : storageB).increment(key, 10_000, limit, 10_000, 'default'),
      ),
    )

    const allowed = results.filter((record) => !record.isBlocked)
    const blocked = results.filter((record) => record.isBlocked)
    expect(allowed).toHaveLength(limit)
    expect(blocked).toHaveLength(12 - limit)
    expect(allowed.map((record) => record.totalHits).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5])

    // 另一条连接立即看到封禁状态（封禁中不再累计命中）
    const afterBlock = await storageB.increment(key, 10_000, limit, 10_000, 'default')
    expect(afterBlock).toMatchObject({ totalHits: limit + 1, isBlocked: true })

    // 键落在本轮前缀下且有 TTL（不产生永久键）
    const { metaKey, hitsKey } = buildThrottlerStorageKeys(key, 'default')
    await expect(redisB.exists([metaKey, hitsKey])).resolves.toBe(2)
    await expect(redisB.ttl(metaKey)).resolves.toBeGreaterThan(0)
    await expect(redisB.ttl(hitsKey)).resolves.toBeGreaterThan(0)
  })

  it('真实 Lua：blockDuration < ttl 封禁到期后清空旧命中，本次请求从 totalHits=1 重新计数', async () => {
    const key = `it-block-reset-${randomUUID()}`
    trackKeys(key)

    await expect(storageA.increment(key, 60_000, 2, 250, 'default')).resolves.toMatchObject({
      totalHits: 1,
      isBlocked: false,
    })
    await expect(storageB.increment(key, 60_000, 2, 250, 'default')).resolves.toMatchObject({
      totalHits: 2,
      isBlocked: false,
    })
    await expect(storageA.increment(key, 60_000, 2, 250, 'default')).resolves.toMatchObject({
      totalHits: 3,
      isBlocked: true,
    })

    // 封禁窗口（250ms）过期，但 ttl（60s）仍远未到期：缺省 resetBlockedRequest 语义要求清空 hits
    await sleep(400)
    await expect(storageB.increment(key, 60_000, 2, 250, 'default')).resolves.toMatchObject({
      totalHits: 1,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
    await expect(storageA.increment(key, 60_000, 2, 250, 'default')).resolves.toMatchObject({
      totalHits: 2,
      isBlocked: false,
    })
  })

  it('真实 Lua：blockDuration<=0 走无封禁计数（>= limit 即拒且不写封禁时间）', async () => {
    const key = `it-no-block-${randomUUID()}`
    trackKeys(key)

    await expect(storageA.increment(key, 2_000, 2, 0, 'default')).resolves.toMatchObject({
      totalHits: 1,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
    await expect(storageB.increment(key, 2_000, 2, 0, 'default')).resolves.toMatchObject({
      totalHits: 2,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
    const blocked = await storageA.increment(key, 2_000, 2, 0, 'default')
    expect(blocked).toMatchObject({ totalHits: 3, isBlocked: true })
    expect(blocked.timeToBlockExpire).toBeGreaterThan(0)
    // 继续命中仍被拒且 totalHits 不再增长（无封禁时间字段）
    await expect(storageB.increment(key, 2_000, 2, 0, 'default')).resolves.toMatchObject({
      totalHits: 3,
      isBlocked: true,
    })

    const { metaKey } = buildThrottlerStorageKeys(key, 'default')
    await expect(redisB.hGet(metaKey, 'b')).resolves.toBeNull()
  })

  it('真实 Lua + Redis TTL：ttl 到点后键自动过期，下一次请求从第 1 次重新计数', async () => {
    const key = `it-ttl-${randomUUID()}`
    trackKeys(key)
    const ttlMs = 300

    await expect(storageA.increment(key, ttlMs, 2, 0, 'default')).resolves.toMatchObject({
      totalHits: 1,
      isBlocked: false,
    })
    await expect(storageB.increment(key, ttlMs, 2, 0, 'default')).resolves.toMatchObject({
      totalHits: 2,
      isBlocked: false,
    })

    const { metaKey, hitsKey } = buildThrottlerStorageKeys(key, 'default')
    await expect(redisB.exists([metaKey, hitsKey])).resolves.toBe(2)

    await sleep(500)
    await expect(redisB.exists([metaKey, hitsKey])).resolves.toBe(0)
    await expect(storageA.increment(key, ttlMs, 2, 0, 'default')).resolves.toMatchObject({
      totalHits: 1,
      isBlocked: false,
      timeToExpire: 1,
    })
  })

  it('真实 Redis 返回畸形回复：抛错 fail-closed（不当作未封禁放行）', async () => {
    const key = `it-malformed-${randomUUID()}`
    trackKeys(key)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const storage = new RedisThrottlerStorage(() => ({
      eval: async (script, options) => {
        const reply = await redisA.eval(script, options)
        // 真实 Redis 执行后篡改形状：截断数组 / 非数字
        return Array.isArray(reply) ? [reply[0], 'not-a-number', reply[2], reply[3]] : reply
      },
    }))

    try {
      await expect(storage.increment(key, 10_000, 1, 10_000, 'default')).rejects.toThrow(
        /non-numeric Redis EVAL reply/,
      )
      expect(errorSpy).toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
    const { metaKey } = buildThrottlerStorageKeys(key, 'default')
    await redisB.del(metaKey)
  })

  it('真实 Redis 错误回复（WRONGTYPE）：fail-closed 上抛，不降级放行', async () => {
    const key = `it-error-${randomUUID()}`
    trackKeys(key)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const { metaKey } = buildThrottlerStorageKeys(key, 'default')
    // 故意把 meta 键设为 string：Lua 的 HGET 触发真实 WRONGTYPE 错误回复。
    await redisB.set(metaKey, 'wrong-type')

    try {
      await expect(storageA.increment(key, 10_000, 1, 10_000, 'default')).rejects.toThrow(
        /WRONGTYPE/,
      )
      expect(errorSpy).toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
    await redisB.del(metaKey)
  })
})
