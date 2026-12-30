import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import {
  CAP_REDIS_MAX_TTL_MS,
  capChallengeStorageKey,
  CapRedisStorage,
  capTokenStorageKey,
  resolveCapTokenStoreMode,
} from '../cap.storage'

/** 仅实现适配器用到的 Redis 子集；TTL 以绝对时刻保存在内存里便于断言 */
class FakeRedis {
  isOpen = true
  isReady = true
  readonly entries = new Map<string, { value: string; expiresAt: number | null }>()
  readonly setCalls: Array<{ key: string; value: string; px?: number }> = []
  failWith: Error | null = null

  private ensure() {
    if (this.failWith !== null) throw this.failWith
  }

  async set(key: string, value: string, options?: { PX?: number }) {
    this.ensure()
    this.setCalls.push({ key, value, px: options?.PX })
    this.entries.set(key, {
      value,
      expiresAt: options?.PX === undefined ? null : Date.now() + options.PX,
    })
    return 'OK'
  }

  async getDel(key: string) {
    this.ensure()
    const entry = this.entries.get(key)
    this.entries.delete(key)
    if (entry === undefined) return null
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) return null
    return entry.value
  }

  async del(key: string) {
    this.ensure()
    return this.entries.delete(key) ? 1 : 0
  }
}

function createStorage(
  client: FakeRedis | undefined,
  options: { now?: () => number; timeoutMs?: number } = {},
) {
  return new CapRedisStorage(() => client, options)
}

/** 可手动 resolve 的 Promise：用于「命令挂起」用例，断言后把它 settle 掉。 */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('cap.storage：AUTH_CAP_TOKEN_STORE 模式解析', () => {
  it('默认 file；显式 redis 才启用共享存储；脏值保守回落 file（启动校验另拦）', () => {
    expect(resolveCapTokenStoreMode({})).toBe('file')
    expect(resolveCapTokenStoreMode({ AUTH_CAP_TOKEN_STORE: 'file' })).toBe('file')
    expect(resolveCapTokenStoreMode({ AUTH_CAP_TOKEN_STORE: ' REDIS ' })).toBe('redis')
    expect(resolveCapTokenStoreMode({ AUTH_CAP_TOKEN_STORE: 'memory' })).toBe('file')
  })

  it('键带缓存前缀与独立命名空间（不与校验结果缓存 SECURITY:CAP_TOKEN 混用）', () => {
    expect(capChallengeStorageKey('abc')).toMatch(/SECURITY:CAP:CHALLENGE:abc$/)
    expect(capTokenStorageKey('id:hash')).toMatch(/SECURITY:CAP:TOKEN:id:hash$/)
    expect(capTokenStorageKey('id:hash')).not.toContain('SECURITY:CAP_TOKEN')
  })
})

describe('cap.storage：challenge hooks', () => {
  it('store → read 原子消费一次（GETDEL），TTL 有界；deleteExpired 为空实现', async () => {
    const redis = new FakeRedis()
    const now = 1_700_000_000_000
    const storage = createStorage(redis, { now: () => now })
    const data = { challenge: { c: 3, s: 8, d: 2 }, expires: now + 60_000 }

    await storage.challenges.store('ch-1', data)
    const key = capChallengeStorageKey('ch-1')
    expect(redis.setCalls[0]).toMatchObject({ key, px: 60_000 })
    expect(redis.setCalls[0]?.px).toBeLessThanOrEqual(CAP_REDIS_MAX_TTL_MS)

    await expect(storage.challenges.read('ch-1')).resolves.toEqual(data)
    // 二次读取失败（一次性消费，防止并发 redeem 双发 token）
    await expect(storage.challenges.read('ch-1')).resolves.toBeNull()

    await storage.challenges.store('ch-2', data)
    await storage.challenges.delete('ch-2')
    await expect(storage.challenges.read('ch-2')).resolves.toBeNull()

    await expect(storage.challenges.deleteExpired()).resolves.toBeUndefined()
  })

  it('已过期 / 畸形 challenge 读取返回 null（fail-closed）；过期 store 拒绝而非静默丢弃', async () => {
    const redis = new FakeRedis()
    const now = 1_700_000_000_000
    const storage = createStorage(redis, { now: () => now })

    // 过期数据：store 直接抛错（ttl<=0），不写入
    await expect(
      storage.challenges.store('expired', {
        challenge: { c: 1, s: 1, d: 1 },
        expires: now - 1,
      }),
    ).rejects.toThrow('ttl <= 0')
    await expect(
      storage.challenges.store('expired-now', {
        challenge: { c: 1, s: 1, d: 1 },
        expires: now,
      }),
    ).rejects.toThrow('ttl <= 0')
    expect(redis.entries.size).toBe(0)

    // 手工塞入过期 JSON（模拟时钟偏差 / 残留值）
    await redis.set(capChallengeStorageKey('stale'), JSON.stringify({ expires: now - 1 }), {
      PX: 60_000,
    })
    await expect(storage.challenges.read('stale')).resolves.toBeNull()

    await redis.set(capChallengeStorageKey('bad'), '{bad-json', { PX: 60_000 })
    await expect(storage.challenges.read('bad')).resolves.toBeNull()
  })

  it('并发 redeem：两个并发 read 只有一个拿到 challenge（GETDEL 原子消费）', async () => {
    const redis = new FakeRedis()
    const now = 1_700_000_000_000
    const storage = createStorage(redis, { now: () => now })
    const data = { challenge: { c: 3, s: 8, d: 2 }, expires: now + 60_000 }

    await storage.challenges.store('ch-concurrent', data)
    const results = await Promise.all([
      storage.challenges.read('ch-concurrent'),
      storage.challenges.read('ch-concurrent'),
    ])

    expect(results.filter((value) => value !== null)).toEqual([data])
    expect(results.filter((value) => value === null)).toHaveLength(1)
  })

  it('tTL 上限有界（畸形远期 expires 不得写长期键）', async () => {
    const redis = new FakeRedis()
    const now = 1_700_000_000_000
    const storage = createStorage(redis, { now: () => now })
    const farFuture = now + 365 * 24 * 60 * 60 * 1000

    await storage.tokens.store('t-far', farFuture)
    expect(redis.setCalls[0]?.px).toBe(CAP_REDIS_MAX_TTL_MS)
  })

  it('storeChallenge：非法 / 缺失 expires 抛 TypeError；已过期抛 RangeError', async () => {
    const redis = new FakeRedis()
    const now = 1_700_000_000_000
    const storage = createStorage(redis, { now: () => now })

    await expect(
      storage.challenges.store('bad-expiry', {
        challenge: { c: 1, s: 1, d: 1 },
        expires: Number.NaN,
      }),
    ).rejects.toBeInstanceOf(TypeError)
    await expect(
      storage.challenges.store('expired', {
        challenge: { c: 1, s: 1, d: 1 },
        expires: now - 1,
      }),
    ).rejects.toBeInstanceOf(RangeError)
    await expect(
      storage.challenges.store('', { challenge: { c: 1, s: 1, d: 1 }, expires: now + 1 }),
    ).rejects.toThrow('invalid challenge token')
    expect(redis.setCalls).toHaveLength(0)
  })
})

describe('cap.storage：token hooks', () => {
  it('store → get 原子消费一次（GETDEL），二次校验失败；delete 幂等', async () => {
    const redis = new FakeRedis()
    const now = 1_700_000_000_000
    const storage = createStorage(redis, { now: () => now })
    const expires = now + 20 * 60_000

    await storage.tokens.store('id:hash', expires)
    await expect(storage.tokens.get('id:hash')).resolves.toBe(expires)
    await expect(storage.tokens.get('id:hash')).resolves.toBeNull()

    await storage.tokens.store('id:hash-2', expires)
    await storage.tokens.delete('id:hash-2')
    await expect(storage.tokens.get('id:hash-2')).resolves.toBeNull()
    await expect(storage.tokens.delete('missing')).resolves.toBeUndefined()
    await expect(storage.tokens.deleteExpired()).resolves.toBeUndefined()
  })

  it('过期 token / 非法值返回 null（即便键仍在）', async () => {
    const redis = new FakeRedis()
    const now = 1_700_000_000_000
    const storage = createStorage(redis, { now: () => now })

    await redis.set(capTokenStorageKey('stale'), String(now - 1), { PX: 60_000 })
    await expect(storage.tokens.get('stale')).resolves.toBeNull()

    await redis.set(capTokenStorageKey('nan'), 'not-a-number', { PX: 60_000 })
    await expect(storage.tokens.get('nan')).resolves.toBeNull()
  })

  it('并发 validate：两个并发 get 只有一个拿到 token（GETDEL 原子消费）', async () => {
    const redis = new FakeRedis()
    const now = 1_700_000_000_000
    const storage = createStorage(redis, { now: () => now })
    const expires = now + 20 * 60_000

    await storage.tokens.store('id:concurrent', expires)
    const results = await Promise.all([
      storage.tokens.get('id:concurrent'),
      storage.tokens.get('id:concurrent'),
    ])

    expect(results.filter((value) => value === expires)).toHaveLength(1)
    expect(results.filter((value) => value === null)).toHaveLength(1)
  })

  it('storeToken：已过期 / 非法 expiration 抛错而非静默丢弃', async () => {
    const redis = new FakeRedis()
    const now = 1_700_000_000_000
    const storage = createStorage(redis, { now: () => now })

    await expect(storage.tokens.store('expired', now - 1)).rejects.toBeInstanceOf(RangeError)
    await expect(storage.tokens.store('now', now)).rejects.toThrow('ttl <= 0')
    await expect(storage.tokens.store('bad', Number.POSITIVE_INFINITY)).rejects.toBeInstanceOf(
      TypeError,
    )
    await expect(storage.tokens.store('', now + 1)).rejects.toThrow('invalid token key')
    expect(redis.setCalls).toHaveLength(0)
  })
})

describe('cap.storage：fail-closed（不静默回退本地/文件）', () => {
  it('未注入 client / client 未连接 / 未就绪 → 抛错', async () => {
    await expect(createStorage(undefined).tokens.store('k', Date.now() + 60_000)).rejects.toThrow(
      'client not connected',
    )

    const closed = new FakeRedis()
    closed.isOpen = false
    await expect(createStorage(closed).challenges.read('ch')).rejects.toThrow(
      'client not connected',
    )

    const notReady = new FakeRedis()
    notReady.isReady = false
    await expect(createStorage(notReady).tokens.get('k')).rejects.toThrow('client not connected')
  })

  it('redis 命令异常向上抛（由 guard 转 40116/40117，不回落）', async () => {
    const redis = new FakeRedis()
    redis.failWith = new Error('READONLY')
    const storage = createStorage(redis)

    await expect(storage.tokens.store('k', Date.now() + 60_000)).rejects.toThrow('READONLY')
    await expect(storage.tokens.get('k')).rejects.toThrow('READONLY')
    await expect(
      storage.challenges.store('c', {
        challenge: { c: 1, s: 1, d: 1 },
        expires: Date.now() + 1000,
      }),
    ).rejects.toThrow('READONLY')
  })

  it('操作超时 → 拒绝（不无限等待重连中的连接）', async () => {
    const pendingGetDel = deferred<string | null>()
    const pending = {
      isOpen: true,
      isReady: true,
      set: vi.fn(async () => new Promise<never>(() => undefined)),
      getDel: vi.fn(async () => pendingGetDel.promise),
      del: vi.fn(async (): Promise<number> => new Promise(() => undefined)),
    }
    const storage = new CapRedisStorage(() => pending, { timeoutMs: 15 })

    await expect(storage.tokens.get('k')).rejects.toThrow('timeout')
    await sleep(25)

    // 超时后迟到的 GETDEL 结果被丢弃；settle 掉假 Promise 以释放泄漏检测里的 pending 资源。
    pendingGetDel.resolve(null)
    await pendingGetDel.promise
  })

  it('超时后迟到完成的 GETDEL 仍可能消费 state（withTimeout 不取消命令，重试看到缺失）', async () => {
    const redis = new FakeRedis()
    const now = 1_700_000_000_000
    const storage = new CapRedisStorage(() => redis, { now: () => now, timeoutMs: 10 })
    const expires = now + 60_000
    await storage.tokens.store('late', expires)

    // 让首次 getDel 先等 30ms 再真正消费（模拟命令在客户端超时之后才在服务端执行）
    const original = redis.getDel.bind(redis)
    let calls = 0
    const getDelSpy = vi.spyOn(redis, 'getDel').mockImplementation(async (key: string) => {
      calls += 1
      if (calls === 1) await sleep(30)
      return original(key)
    })

    await expect(storage.tokens.get('late')).rejects.toThrow('timeout')
    await sleep(50)

    // 非幂等消费：迟到完成已删除键 → 重试返回 null（fail-closed），不是「超时=未消费」
    await expect(storage.tokens.get('late')).resolves.toBeNull()
    expect(getDelSpy).toHaveBeenCalledTimes(2)
  })

  it('命令拒绝（含连接层错误）一路向上抛，不伪装成缺失', async () => {
    const redis = new FakeRedis()
    const storage = new CapRedisStorage(() => redis)
    redis.failWith = new Error('ECONNRESET')
    await expect(storage.challenges.read('c')).rejects.toThrow('ECONNRESET')
    await expect(storage.tokens.delete('t')).rejects.toThrow('ECONNRESET')
  })
})
