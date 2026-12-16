import type { ThrottlerStorage } from '@nestjs/throttler'
import { createHash } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { getWalnutAdminCachePrefix } from '@walnut-server/cache'

/** `@nestjs/throttler` 的 barrel 未导出该类型，从 storage 契约反推以保证逐字段一致 */
type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>

/**
 * 多副本共享的限流存储（ThrottlerStorage 契约）：Redis + 原子 Lua，键前缀 `<cachePrefix>:THROTTLE:`。
 * 语义对齐缺省 ThrottlerStorageService（滑动窗口 / blockDuration / 封禁到期重置），时间基准用 Redis TIME。
 * 键名对 `throttlerName + key` 做 SHA-256，不落原始标识；元数据 HASH + 命中 ZSET，键带 TTL 自清理。
 * 故障语义 fail-closed：客户端未就绪 / EVAL 报错或返回畸形时记录日志并上抛，不降级为进程内放行。
 * 集成测试前缀含 runId，收口按 `*runId*` 清理，不执行 FLUSHDB。
 */
export interface IThrottlerRedisEvalClient {
  eval: (script: string, options: { keys: string[]; arguments: string[] }) => Promise<unknown>
}

/** 脚本首行标记（单测的 fake Redis 按它分派；改脚本语义时同步 fake 镜像） */
export const THROTTLER_INCREMENT_SCRIPT_TAG = '-- THROTTLER:INCREMENT'

/**
 * 原子 `increment` 脚本。
 * KEYS[1] = meta HASH，KEYS[2] = hits ZSET；
 * ARGV[1] = ttl(ms)，ARGV[2] = limit，ARGV[3] = blockDuration(ms)。
 * 返回 `{ totalHits, timeToExpire, isBlocked(0/1), timeToBlockExpire }`（秒，向上取整）。
 */
export const THROTTLER_INCREMENT_LUA = `${THROTTLER_INCREMENT_SCRIPT_TAG}
local metaKey = KEYS[1]
local hitsKey = KEYS[2]
local ttl = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local blockDuration = tonumber(ARGV[3])

local time = redis.call('TIME')
local nowMs = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

-- 过期命中（expiry <= now）先淘汰：缺省实现里 pruneExpiredHits 同样是严格 > now 才存活
redis.call('ZREMRANGEBYSCORE', hitsKey, '-inf', nowMs)

local expiresAt = tonumber(redis.call('HGET', metaKey, 'e') or '0')
if expiresAt == nil or expiresAt == 0 then
  expiresAt = nowMs + ttl
  redis.call('HSET', metaKey, 'e', expiresAt)
end
local timeToExpire = math.ceil((expiresAt - nowMs) / 1000)
if timeToExpire <= 0 then
  expiresAt = nowMs + ttl
  redis.call('HSET', metaKey, 'e', expiresAt)
  timeToExpire = math.ceil((expiresAt - nowMs) / 1000)
end

local function addHit()
  local seq = redis.call('HINCRBY', metaKey, 'seq', 1)
  redis.call('ZADD', hitsKey, nowMs + ttl, tostring(seq))
end

local totalHits = redis.call('ZCARD', hitsKey)
local isBlocked = false
local blockExpiresAt = 0
local timeToBlockExpire = 0

if blockDuration <= 0 then
  -- 缺省 incrementWithoutBlock：>= limit 即拒绝且不再计命中（返回 live + 1）
  local blocked = totalHits >= limit
  if not blocked then
    addHit()
  end
  totalHits = totalHits + 1
  if blocked then
    isBlocked = true
    local earliest = redis.call('ZRANGE', hitsKey, 0, 0, 'WITHSCORES')
    if earliest and #earliest >= 2 then
      timeToBlockExpire = math.ceil((tonumber(earliest[2]) - nowMs) / 1000)
    else
      timeToBlockExpire = timeToExpire
    end
  end
else
  blockExpiresAt = tonumber(redis.call('HGET', metaKey, 'b') or '0')
  if blockExpiresAt == nil then
    blockExpiresAt = 0
  end
  if blockExpiresAt > 0 and blockExpiresAt <= nowMs then
    -- 封禁到期：对齐缺省 resetBlockedRequest（清空命中/封禁）再计入本次请求
    redis.call('DEL', hitsKey)
    redis.call('HDEL', metaKey, 'b')
    blockExpiresAt = 0
    addHit()
    totalHits = 1
    isBlocked = false
    timeToBlockExpire = 0
  elseif blockExpiresAt > nowMs then
    -- 封禁中：不计命中，totalHits 保持封禁前的累计值
    isBlocked = true
    timeToBlockExpire = math.ceil((blockExpiresAt - nowMs) / 1000)
  else
    addHit()
    totalHits = totalHits + 1
    if totalHits > limit then
      isBlocked = true
      blockExpiresAt = nowMs + blockDuration
      redis.call('HSET', metaKey, 'b', blockExpiresAt)
      timeToBlockExpire = math.ceil((blockExpiresAt - nowMs) / 1000)
    end
  end
end

-- 键 TTL：覆盖窗口、命中过期与封禁窗口三者中最长的那个（干净自清理，避免永久键）
local maxHitExpiry = nowMs
local latest = redis.call('ZRANGE', hitsKey, -1, -1, 'WITHSCORES')
if latest and #latest >= 2 then
  maxHitExpiry = tonumber(latest[2])
end
local stateTtl = ttl
if maxHitExpiry - nowMs > stateTtl then
  stateTtl = maxHitExpiry - nowMs
end
if blockExpiresAt > nowMs and blockExpiresAt - nowMs > stateTtl then
  stateTtl = blockExpiresAt - nowMs
end
if stateTtl < 1 then
  stateTtl = 1
end
redis.call('PEXPIRE', metaKey, stateTtl)
if redis.call('ZCARD', hitsKey) > 0 then
  local hitsTtl = maxHitExpiry - nowMs
  if hitsTtl < 1 then
    hitsTtl = 1
  end
  redis.call('PEXPIRE', hitsKey, hitsTtl)
else
  redis.call('DEL', hitsKey)
end

return { totalHits, timeToExpire, isBlocked and 1 or 0, timeToBlockExpire }
`

/** 限流键命名空间前缀：`<cachePrefix>:THROTTLE:`（每次读 env，与缓存服务同口径） */
export function getThrottlerStorageKeyPrefix(): string {
  return `${getWalnutAdminCachePrefix()}:THROTTLE:`
}

/**
 * 由 (key, throttlerName) 派生实际 Redis 键。key / throttlerName 只参与 SHA-256，不落盘。
 * 两个键共用 `{digest}` hash tag → Redis Cluster 下落在同一 hash slot，EVAL 多键操作不会
 * 触发 CROSSSLOT（独立 Redis 部署同样可用）。
 */
export function buildThrottlerStorageKeys(
  key: string,
  throttlerName: string,
  prefix: string = getThrottlerStorageKeyPrefix(),
): { metaKey: string; hitsKey: string } {
  const digest = createHash('sha256').update(`${throttlerName}\u0000${key}`).digest('hex')
  const base = `${prefix}{${digest}}`

  return { metaKey: base, hitsKey: `${base}:hits` }
}

function parseStorageRecord(result: unknown): ThrottlerStorageRecord {
  if (!Array.isArray(result) || result.length < 4) {
    throw new TypeError('ThrottlerStorage: unexpected Redis EVAL reply shape')
  }

  const rawTotalHits: unknown = result[0]
  const rawTimeToExpire: unknown = result[1]
  const rawIsBlocked: unknown = result[2]
  const rawTimeToBlockExpire: unknown = result[3]
  const totalHits = Number(rawTotalHits)
  const timeToExpire = Number(rawTimeToExpire)
  const blocked = Number(rawIsBlocked)
  const timeToBlockExpire = Number(rawTimeToBlockExpire)

  if (
    !Number.isFinite(totalHits) ||
    !Number.isFinite(timeToExpire) ||
    !Number.isFinite(blocked) ||
    !Number.isFinite(timeToBlockExpire)
  ) {
    throw new TypeError('ThrottlerStorage: non-numeric Redis EVAL reply')
  }

  return {
    totalHits,
    timeToExpire,
    isBlocked: blocked === 1,
    timeToBlockExpire,
  }
}

export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name)

  constructor(
    /** 延迟取 client：ThrottlerModule 在 Redis onModuleInit 之前就会构造本实例 */
    private readonly getClient: () => IThrottlerRedisEvalClient | undefined,
    private readonly getKeyPrefix: () => string = getThrottlerStorageKeyPrefix,
  ) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    if (!Number.isFinite(ttl) || !Number.isFinite(limit) || !Number.isFinite(blockDuration)) {
      throw new TypeError('ThrottlerStorage: ttl, limit and blockDuration must be finite numbers')
    }

    const { metaKey, hitsKey } = buildThrottlerStorageKeys(key, throttlerName, this.getKeyPrefix())
    const client = this.getClient()

    if (client === undefined) {
      // fail-closed：Redis 客户端未就绪（启动早期/连接失败）不放行限流检查
      const error = new Error('ThrottlerStorage: Redis client is not available')
      this.logger.error(error.message)
      throw error
    }

    try {
      const result = await client.eval(THROTTLER_INCREMENT_LUA, {
        keys: [metaKey, hitsKey],
        arguments: [String(ttl), String(limit), String(blockDuration)],
      })

      return parseStorageRecord(result)
    } catch (error) {
      // fail-closed：不降级为进程内放行，也不记录原始 key / tracker（键名已哈希）
      this.logger.error('ThrottlerStorage: Redis increment failed (fail-closed)', error)
      throw error
    }
  }
}
