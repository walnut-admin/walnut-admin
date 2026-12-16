import type { IThrottlerRedisEvalClient } from '../../redis-throttler.storage'
import { THROTTLER_INCREMENT_SCRIPT_TAG } from '../../redis-throttler.storage'

/**
 * 限流存储单测用的内存 Redis 替身：把 `THROTTLER_INCREMENT_LUA` 的语义镜像到 JS，并按 Redis
 * 单线程模型串行 `eval`（两个 storage 实例共享同一个 fake ⇒ 可验证跨实例合并配额）。
 * 局限：验证的是 storage 层与脚本契约，不是 Lua 文本本身；真实 Redis 的 EVAL 原子性由 API
 * 测试（throttle-global / throttle / cap-throttle / OTP / OPAQUE）覆盖。
 * fake 按脚本首行标记分派；Lua 语义变更时必须同步改这里（它是脚本的 JS 镜像）。
 */

type FakeEntry =
  | { kind: 'hash'; hash: Map<string, string> }
  | { kind: 'zset'; zset: Map<string, number> }

interface StoredEntry {
  entry: FakeEntry
  expireAt: number | null
}

export interface IFakeEvalCall {
  script: string
  keys: string[]
  args: string[]
}

export class FakeThrottlerRedis implements IThrottlerRedisEvalClient {
  private readonly entries = new Map<string, StoredEntry>()
  private tail: Promise<unknown> = Promise.resolve()
  private clockMs: number

  readonly calls: IFakeEvalCall[] = []

  constructor(nowMs = 1_700_000_000_000) {
    this.clockMs = nowMs
  }

  now(): number {
    return this.clockMs
  }

  advance(ms: number): void {
    this.clockMs += ms
  }

  /** 当前仍在有效期内的键（惰性过期） */
  liveKeys(): string[] {
    const keys: string[] = []
    for (const key of this.entries.keys()) {
      if (this.alive(key) !== undefined) {
        keys.push(key)
      }
    }
    return keys
  }

  getHash(key: string): Record<string, string> | null {
    const entry = this.alive(key)
    if (entry?.kind !== 'hash') return null
    return Object.fromEntries(entry.hash)
  }

  getZset(key: string): Record<string, number> | null {
    const entry = this.alive(key)
    if (entry?.kind !== 'zset') return null
    return Object.fromEntries(entry.zset)
  }

  async eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown> {
    this.calls.push({
      script,
      keys: [...options.keys],
      args: [...options.arguments],
    })

    const run = () => this.execute(script, options.keys, options.arguments)
    const result = this.tail.then(run, run)
    this.tail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  // ── Redis 子集（与 Lua 用到的命令一一对应）──────────────────────────────────

  private alive(key: string): FakeEntry | undefined {
    const stored = this.entries.get(key)
    if (stored === undefined) return undefined
    if (stored.expireAt !== null && stored.expireAt <= this.clockMs) {
      this.entries.delete(key)
      return undefined
    }
    return stored.entry
  }

  private hashOf(key: string, create: true): Map<string, string>
  private hashOf(key: string, create?: false): Map<string, string> | undefined
  private hashOf(key: string, create = false): Map<string, string> | undefined {
    const existing = this.alive(key)
    if (existing !== undefined) {
      if (existing.kind !== 'hash') throw new Error(`WRONGTYPE hash expected: ${key}`)
      return existing.hash
    }
    if (!create) return undefined
    const hash = new Map<string, string>()
    this.entries.set(key, { entry: { kind: 'hash', hash }, expireAt: null })
    return hash
  }

  private zsetOf(key: string, create: true): Map<string, number>
  private zsetOf(key: string, create?: false): Map<string, number> | undefined
  private zsetOf(key: string, create = false): Map<string, number> | undefined {
    const existing = this.alive(key)
    if (existing !== undefined) {
      if (existing.kind !== 'zset') throw new Error(`WRONGTYPE zset expected: ${key}`)
      return existing.zset
    }
    if (!create) return undefined
    const zset = new Map<string, number>()
    this.entries.set(key, { entry: { kind: 'zset', zset }, expireAt: null })
    return zset
  }

  private hget(key: string, field: string): string | null {
    return this.hashOf(key)?.get(field) ?? null
  }

  private hset(key: string, field: string, value: string): void {
    this.hashOf(key, true).set(field, value)
  }

  private hincrby(key: string, field: string, increment: number): number {
    const hash = this.hashOf(key, true)
    const next = Number(hash.get(field) ?? '0') + increment
    hash.set(field, String(next))
    return next
  }

  private hdel(key: string, field: string): number {
    const hash = this.hashOf(key)
    if (hash === undefined) return 0
    const deleted = hash.delete(field) ? 1 : 0
    if (hash.size === 0) this.entries.delete(key)
    return deleted
  }

  private del(key: string): number {
    return this.entries.delete(key) ? 1 : 0
  }

  private pexpire(key: string, ms: number): number {
    const stored = this.entries.get(key)
    if (stored === undefined) return 0
    const entry = this.alive(key)
    if (entry === undefined) return 0
    stored.expireAt = this.clockMs + Math.max(1, ms)
    return 1
  }

  private zcard(key: string): number {
    return this.zsetOf(key)?.size ?? 0
  }

  private zadd(key: string, score: number, member: string): void {
    this.zsetOf(key, true).set(member, score)
  }

  private zremRangeByScore(key: string, min: number, max: number): number {
    const zset = this.zsetOf(key)
    if (zset === undefined) return 0
    let removed = 0
    for (const [member, score] of zset) {
      if (score >= min && score <= max) {
        zset.delete(member)
        removed += 1
      }
    }
    if (zset.size === 0) this.entries.delete(key)
    return removed
  }

  private zrange(key: string, start: number, stop: number, withScores: boolean): string[] {
    const zset = this.zsetOf(key)
    if (zset === undefined) return []
    const sorted = [...zset.entries()].sort(([memberA, scoreA], [memberB, scoreB]) => {
      if (scoreA !== scoreB) return scoreA - scoreB
      return memberA < memberB ? -1 : memberA > memberB ? 1 : 0
    })
    const length = sorted.length
    const from = start < 0 ? Math.max(length + start, 0) : start
    const to = stop < 0 ? length + stop : stop
    if (to < from || from >= length) return []
    const slice = sorted.slice(from, Math.min(to + 1, length))
    if (!withScores) return slice.map(([member]) => member)
    return slice.flatMap(([member, score]) => [member, String(score)])
  }

  private time(): [number, number] {
    return [Math.floor(this.clockMs / 1000), (this.clockMs % 1000) * 1000]
  }

  // ── 脚本镜像 ──────────────────────────────────────────────────────────────────

  private execute(script: string, keys: string[], args: string[]): number[] {
    const tag = script.split('\n', 1)[0] ?? ''
    if (tag !== THROTTLER_INCREMENT_SCRIPT_TAG) {
      throw new Error(`FakeThrottlerRedis: unknown script "${tag}"`)
    }

    const metaKey = keys[0] ?? ''
    const hitsKey = keys[1] ?? ''
    const ttl = Number(args[0])
    const limit = Number(args[1])
    const blockDuration = Number(args[2])
    const [nowSeconds, nowMicros] = this.time()
    const nowMs = nowSeconds * 1000 + Math.floor(nowMicros / 1000)

    // 过期命中（expiry <= now）先淘汰
    this.zremRangeByScore(hitsKey, Number.NEGATIVE_INFINITY, nowMs)

    let expiresAt = Number(this.hget(metaKey, 'e') ?? '0')
    if (!Number.isFinite(expiresAt) || expiresAt === 0) {
      expiresAt = nowMs + ttl
      this.hset(metaKey, 'e', String(expiresAt))
    }
    let timeToExpire = Math.ceil((expiresAt - nowMs) / 1000)
    if (timeToExpire <= 0) {
      expiresAt = nowMs + ttl
      this.hset(metaKey, 'e', String(expiresAt))
      timeToExpire = Math.ceil((expiresAt - nowMs) / 1000)
    }

    const addHit = (): void => {
      const seq = this.hincrby(metaKey, 'seq', 1)
      this.zadd(hitsKey, nowMs + ttl, String(seq))
    }

    let totalHits = this.zcard(hitsKey)
    let isBlocked = false
    let blockExpiresAt = 0
    let timeToBlockExpire = 0

    if (blockDuration <= 0) {
      const blocked = totalHits >= limit
      if (!blocked) addHit()
      totalHits += 1
      if (blocked) {
        isBlocked = true
        const earliest = this.zrange(hitsKey, 0, 0, true)
        timeToBlockExpire =
          earliest.length >= 2 ? Math.ceil((Number(earliest[1]) - nowMs) / 1000) : timeToExpire
      }
    } else {
      blockExpiresAt = Number(this.hget(metaKey, 'b') ?? '0') || 0
      if (blockExpiresAt > 0 && blockExpiresAt <= nowMs) {
        this.del(hitsKey)
        this.hdel(metaKey, 'b')
        blockExpiresAt = 0
        addHit()
        totalHits = 1
        isBlocked = false
        timeToBlockExpire = 0
      } else if (blockExpiresAt > nowMs) {
        isBlocked = true
        timeToBlockExpire = Math.ceil((blockExpiresAt - nowMs) / 1000)
      } else {
        addHit()
        totalHits += 1
        if (totalHits > limit) {
          isBlocked = true
          blockExpiresAt = nowMs + blockDuration
          this.hset(metaKey, 'b', String(blockExpiresAt))
          timeToBlockExpire = Math.ceil((blockExpiresAt - nowMs) / 1000)
        }
      }
    }

    let maxHitExpiry = nowMs
    const latest = this.zrange(hitsKey, -1, -1, true)
    if (latest.length >= 2) {
      maxHitExpiry = Number(latest[1])
    }
    let stateTtl = ttl
    if (maxHitExpiry - nowMs > stateTtl) stateTtl = maxHitExpiry - nowMs
    if (blockExpiresAt > nowMs && blockExpiresAt - nowMs > stateTtl) {
      stateTtl = blockExpiresAt - nowMs
    }
    if (stateTtl < 1) stateTtl = 1
    this.pexpire(metaKey, stateTtl)
    if (this.zcard(hitsKey) > 0) {
      let hitsTtl = maxHitExpiry - nowMs
      if (hitsTtl < 1) hitsTtl = 1
      this.pexpire(hitsKey, hitsTtl)
    } else {
      this.del(hitsKey)
    }

    return [totalHits, timeToExpire, isBlocked ? 1 : 0, timeToBlockExpire]
  }
}
