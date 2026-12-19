import type { ConfigService } from '@nestjs/config'
import type { ThrottlerModuleOptions } from '@nestjs/throttler'
import type { AppTechRedisService } from '@walnut-server/cache'
import { Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildThrottlerStorageKeys,
  getThrottlerStorageKeyPrefix,
  RedisThrottlerStorage,
  THROTTLER_INCREMENT_LUA,
  THROTTLER_INCREMENT_SCRIPT_TAG,
} from '../redis-throttler.storage'
import { ThrottlerConfigService } from '../throttler.service'
import { FakeThrottlerRedis } from './helpers/fake-throttler-redis'

function createStorage(fake: FakeThrottlerRedis): RedisThrottlerStorage {
  return new RedisThrottlerStorage(() => fake)
}

const savedCachePrefix = process.env.APP_CACHE_PREFIX

afterEach(() => {
  if (savedCachePrefix === undefined) {
    Reflect.deleteProperty(process.env, 'APP_CACHE_PREFIX')
  } else {
    process.env.APP_CACHE_PREFIX = savedCachePrefix
  }
  vi.restoreAllMocks()
})

describe('限流存储键：前缀 / 哈希 / 命名空间', () => {
  it('默认落在 WALNUT_CACHE:THROTTLE: 命名空间，键名是 SHA-256 摘要，不落原始标识', () => {
    Reflect.deleteProperty(process.env, 'APP_CACHE_PREFIX')

    const rawKey = '203.0.113.7:alice@example.com'
    const keys = buildThrottlerStorageKeys(rawKey, 'default')

    expect(getThrottlerStorageKeyPrefix()).toBe('WALNUT_CACHE:THROTTLE:')
    expect(keys.metaKey).toMatch(/^WALNUT_CACHE:THROTTLE:\{[0-9a-f]{64}\}$/)
    expect(keys.hitsKey).toBe(`${keys.metaKey}:hits`)
    expect(keys.metaKey).not.toContain('203.0.113.7')
    expect(keys.metaKey).not.toContain('alice@example.com')
    expect(keys.hitsKey).not.toContain('203.0.113.7')
  })

  it('app_cache_prefix 覆盖前缀（集成测试的 run 前缀随键带 runId，可按 run 清理）', () => {
    process.env.APP_CACHE_PREFIX = 'WALNUT_CACHE_IT_run-123'

    const keys = buildThrottlerStorageKeys('tracker', 'default')

    expect(keys.metaKey).toMatch(/^WALNUT_CACHE_IT_run-123:THROTTLE:\{[0-9a-f]{64}\}$/)
    expect(keys.hitsKey.startsWith(keys.metaKey)).toBe(true)
  })

  it('meta/hits 两个键共享同一 hash tag（Redis Cluster EVAL 同 hash slot）', () => {
    const keys = buildThrottlerStorageKeys('cluster-check', 'default')
    const tagOf = (value: string) => value.match(/\{([^}]*)\}/)?.[1] ?? null

    expect(tagOf(keys.metaKey)).toMatch(/^[0-9a-f]{64}$/)
    expect(tagOf(keys.hitsKey)).toBe(tagOf(keys.metaKey))
    expect(keys.metaKey.match(/\{/g)).toHaveLength(1)
    expect(keys.hitsKey.match(/\{/g)).toHaveLength(1)
  })

  it('不同 throttlerName / 不同 tracker 得到不同键；同输入稳定', () => {
    const a = buildThrottlerStorageKeys('same-key', 'default')
    const aAgain = buildThrottlerStorageKeys('same-key', 'default')
    const b = buildThrottlerStorageKeys('same-key', 'other')
    const c = buildThrottlerStorageKeys('other-key', 'default')

    expect(a).toEqual(aAgain)
    expect(a.metaKey).not.toBe(b.metaKey)
    expect(a.metaKey).not.toBe(c.metaKey)
  })
})

describe('redisThrottlerStorage：记录语义对齐缺省内存实现', () => {
  it('limit 次放行、第 limit+1 次进入封禁；封禁期内不累计；封禁到期后重置为第 1 次', async () => {
    const fake = new FakeThrottlerRedis()
    const storage = createStorage(fake)

    await expect(storage.increment('bucket', 10_000, 2, 10_000, 'default')).resolves.toEqual({
      totalHits: 1,
      timeToExpire: 10,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
    await expect(storage.increment('bucket', 10_000, 2, 10_000, 'default')).resolves.toEqual({
      totalHits: 2,
      timeToExpire: 10,
      isBlocked: false,
      timeToBlockExpire: 0,
    })

    // 第 3 次触发封禁（totalHits 冻结在 3，不被后续拒绝请求继续累加）
    await expect(storage.increment('bucket', 10_000, 2, 10_000, 'default')).resolves.toEqual({
      totalHits: 3,
      timeToExpire: 10,
      isBlocked: true,
      timeToBlockExpire: 10,
    })

    fake.advance(5_000)
    await expect(storage.increment('bucket', 10_000, 2, 10_000, 'default')).resolves.toEqual({
      totalHits: 3,
      timeToExpire: 5,
      isBlocked: true,
      timeToBlockExpire: 5,
    })

    // 封禁到期：对齐 resetBlockedRequest —— 清空旧命中，本次请求作为新窗口第 1 次
    fake.advance(5_000)
    await expect(storage.increment('bucket', 10_000, 2, 10_000, 'default')).resolves.toEqual({
      totalHits: 1,
      timeToExpire: 10,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
  })

  it('blockDuration 短于 ttl：封禁到期也会清空旧命中（不会把封禁前的 hit 带进新窗口）', async () => {
    const fake = new FakeThrottlerRedis()
    const storage = createStorage(fake)

    await storage.increment('bucket', 60_000, 2, 5_000, 'default')
    await storage.increment('bucket', 60_000, 2, 5_000, 'default')
    await expect(storage.increment('bucket', 60_000, 2, 5_000, 'default')).resolves.toMatchObject({
      totalHits: 3,
      isBlocked: true,
      timeToBlockExpire: 5,
    })

    fake.advance(5_000)
    // 旧 hit 的 TTL 还剩 55s，但缺省 resetBlockedRequest 会显式清空 hitExpirations
    await expect(storage.increment('bucket', 60_000, 2, 5_000, 'default')).resolves.toEqual({
      totalHits: 1,
      timeToExpire: 55,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
    await expect(storage.increment('bucket', 60_000, 2, 5_000, 'default')).resolves.toMatchObject({
      totalHits: 2,
      isBlocked: false,
    })
    await expect(storage.increment('bucket', 60_000, 2, 5_000, 'default')).resolves.toMatchObject({
      totalHits: 3,
      isBlocked: true,
    })
  })

  it('滑动窗口：过期 hit 逐条淘汰（ttl 到点后旧命中不再计数）', async () => {
    const fake = new FakeThrottlerRedis()
    const storage = createStorage(fake)

    // blockDuration=0 走 incrementWithoutBlock 分支
    await expect(storage.increment('bucket', 10_000, 2, 0, 'default')).resolves.toEqual({
      totalHits: 1,
      timeToExpire: 10,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
    fake.advance(1_000)
    await expect(storage.increment('bucket', 10_000, 2, 0, 'default')).resolves.toEqual({
      totalHits: 2,
      timeToExpire: 9,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
    // >= limit ⇒ blocked，不再 fireHitCount；timeToBlockExpire 取最早命中到期时间
    await expect(storage.increment('bucket', 10_000, 2, 0, 'default')).resolves.toEqual({
      totalHits: 3,
      timeToExpire: 9,
      isBlocked: true,
      timeToBlockExpire: 9,
    })

    // 推进到 t=10.5s：第一条 hit 在 t=10s 过期，第二条（t=11s）仍存活
    fake.advance(9_500)
    await expect(storage.increment('bucket', 10_000, 2, 0, 'default')).resolves.toEqual({
      totalHits: 2,
      timeToExpire: 10,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
    await expect(storage.increment('bucket', 10_000, 2, 0, 'default')).resolves.toMatchObject({
      totalHits: 3,
      isBlocked: true,
      // 最早存活 hit 是 t=11s 那条，t=10.5s 时剩 0.5s ⇒ ceil = 1s
      timeToBlockExpire: 1,
    })
  })

  it('不同 throttlerName 共用同一 key 时各自计数（键按 name 隔离）', async () => {
    const fake = new FakeThrottlerRedis()
    const storage = createStorage(fake)

    await expect(storage.increment('shared-key', 10_000, 1, 10_000, 'a')).resolves.toMatchObject({
      totalHits: 1,
      isBlocked: false,
    })
    await expect(storage.increment('shared-key', 10_000, 1, 10_000, 'b')).resolves.toMatchObject({
      totalHits: 1,
      isBlocked: false,
    })
    await expect(storage.increment('shared-key', 10_000, 1, 10_000, 'a')).resolves.toMatchObject({
      totalHits: 2,
      isBlocked: true,
    })
    await expect(storage.increment('shared-key', 10_000, 1, 10_000, 'b')).resolves.toMatchObject({
      totalHits: 2,
      isBlocked: true,
    })

    expect(fake.calls).toHaveLength(4)
    const keyPairs = new Set(fake.calls.map((call) => call.keys.join('|')))
    expect(keyPairs.size).toBe(2)
  })

  it('键带 TTL：静置超过 ttl/封禁窗口后自动清理，下一次请求从第 1 次重新计数', async () => {
    const fake = new FakeThrottlerRedis()
    const storage = createStorage(fake)

    await storage.increment('bucket', 5_000, 1, 5_000, 'default')
    await storage.increment('bucket', 5_000, 1, 5_000, 'default')
    expect(fake.liveKeys()).toHaveLength(2)

    // 超过 ttl + blockDuration：meta 与 hits 都应按 PEXPIRE 过期
    fake.advance(10_001)
    expect(fake.liveKeys()).toEqual([])

    await expect(storage.increment('bucket', 5_000, 1, 5_000, 'default')).resolves.toEqual({
      totalHits: 1,
      timeToExpire: 5,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
  })
})

describe('redisThrottlerStorage：eval 契约 / 多实例共享 / fail-closed', () => {
  it('每次 increment 只发一次原子 EVAL：2 个键 + 3 个参数，键名已哈希', async () => {
    const fake = new FakeThrottlerRedis()
    const storage = createStorage(fake)

    await storage.increment('203.0.113.7:alice@example.com', 60_000, 4, 60_000, 'default')

    expect(fake.calls).toHaveLength(1)
    const call = fake.calls[0]
    expect(call?.script).toBe(THROTTLER_INCREMENT_LUA)
    expect(call?.script.split('\n', 1)[0]).toBe(THROTTLER_INCREMENT_SCRIPT_TAG)
    expect(call?.keys).toHaveLength(2)
    expect(call?.args).toEqual(['60000', '4', '60000'])
    expect(call?.keys.join(' ')).not.toContain('203.0.113.7')
    expect(call?.keys.join(' ')).not.toContain('alice@example.com')
  })

  it('两个 storage 实例共享同一 Redis 后端：合计只放行一个 limit 的配额', async () => {
    const fake = new FakeThrottlerRedis()
    const instanceA = createStorage(fake)
    const instanceB = createStorage(fake)

    // 顺序交替：A 两次、B 一次 = 3 次放行；B 的下一发被合并计数拦下
    await expect(
      instanceA.increment('shared', 10_000, 3, 10_000, 'default'),
    ).resolves.toMatchObject({ totalHits: 1, isBlocked: false })
    await expect(
      instanceB.increment('shared', 10_000, 3, 10_000, 'default'),
    ).resolves.toMatchObject({ totalHits: 2, isBlocked: false })
    await expect(
      instanceA.increment('shared', 10_000, 3, 10_000, 'default'),
    ).resolves.toMatchObject({ totalHits: 3, isBlocked: false })
    await expect(
      instanceB.increment('shared', 10_000, 3, 10_000, 'default'),
    ).resolves.toMatchObject({ totalHits: 4, isBlocked: true })
  })

  it('并发请求跨两个实例仍只放行 limit 个（EVAL 串行原子）', async () => {
    const fake = new FakeThrottlerRedis()
    const instanceA = createStorage(fake)
    const instanceB = createStorage(fake)
    const limit = 4

    const results = await Promise.all(
      Array.from({ length: 12 }, async (_, index) =>
        (index % 2 === 0 ? instanceA : instanceB).increment(
          'concurrent',
          10_000,
          limit,
          10_000,
          'default',
        ),
      ),
    )

    expect(results.filter((record) => !record.isBlocked)).toHaveLength(limit)
    expect(results.filter((record) => record.isBlocked)).toHaveLength(12 - limit)
    // 放行请求的 totalHits 恰好覆盖 1..limit（没有竞态丢计数 / 重复计数）
    expect(
      results
        .filter((record) => !record.isBlocked)
        .map((record) => record.totalHits)
        .sort((a, b) => a - b),
    ).toEqual([1, 2, 3, 4])
  })

  it('redis 客户端未就绪：fail-closed（抛错，不静默放行）', async () => {
    const storage = new RedisThrottlerStorage(() => undefined)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    await expect(storage.increment('k', 10_000, 1, 10_000, 'default')).rejects.toThrow(
      /Redis client is not available/,
    )
    expect(errorSpy).toHaveBeenCalled()
  })

  it('redis EVAL 抛错：fail-closed 原样上抛（不降级为内存计数/放行）', async () => {
    const storage = new RedisThrottlerStorage(() => ({
      eval: async () => {
        throw new Error('redis down')
      },
    }))
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    await expect(storage.increment('k', 10_000, 1, 10_000, 'default')).rejects.toThrow('redis down')
    expect(errorSpy).toHaveBeenCalled()
  })

  it('eval 返回畸形结果：抛错而不是当作未封禁', async () => {
    const storage = new RedisThrottlerStorage(() => ({
      eval: async () => [1],
    }))
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    await expect(storage.increment('k', 10_000, 1, 10_000, 'default')).rejects.toThrow(
      /unexpected Redis EVAL reply shape/,
    )
  })

  it('非有限 ttl/limit/blockDuration：直接拒绝（不把 NaN 传给 Lua）', async () => {
    const fake = new FakeThrottlerRedis()
    const storage = createStorage(fake)

    await expect(storage.increment('k', Number.NaN, 1, 10_000, 'default')).rejects.toThrow(
      /finite numbers/,
    )
    await expect(
      storage.increment('k', 10_000, 1, Number.POSITIVE_INFINITY, 'default'),
    ).rejects.toThrow(/finite numbers/)
    expect(fake.calls).toHaveLength(0)
  })
})

describe('throttlerConfigService：全局 ThrottlerModule 选项接入共享 Redis storage', () => {
  it('返回对象形态 options（throttlers + RedisThrottlerStorage）且秒→毫秒换算不变', async () => {
    const fake = new FakeThrottlerRedis()
    const values: Record<string, number> = { 'app.throttle.ttl': 10, 'app.throttle.limit': 120 }
    const configService = {
      get: (key: string) => values[key],
    } as unknown as ConfigService
    const redisService = {
      getClient: () => fake,
    } as unknown as AppTechRedisService

    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const service = new ThrottlerConfigService(configService, redisService)
    const options = service.createThrottlerOptions() as Exclude<
      ThrottlerModuleOptions,
      Array<unknown>
    >

    expect(Array.isArray(options)).toBe(false)
    expect(options.throttlers).toEqual([{ ttl: 10_000, limit: 120 }])
    expect(options.storage).toBeInstanceOf(RedisThrottlerStorage)

    await expect(
      options.storage?.increment('global-bucket', 10_000, 120, 10_000, 'default'),
    ).resolves.toEqual({
      totalHits: 1,
      timeToExpire: 10,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
    expect(fake.calls).toHaveLength(1)
  })
})
