import type { RedisClientType } from 'redis'

/**
 * 清掉本轮 server-e2e Redis 前缀下的限流键（`<cachePrefix>:THROTTLE:*`）。
 * v3-only 后每次新登录都要登记 sk1（challenge/register 各 20 次/60s/IP）；跨用例复用少数
 * forwardedFor IP 时桶会打满 → 42900 → 退 v3-pre → 非 pending 会话 40126 `mfa_not_pending`。
 * 与 integration 的 `clearThrottlerState(app)` 同口径：只按本轮前缀 SCAN + DEL，不 FLUSHDB。
 */
export async function clearServerE2eThrottlerState(
  redis: RedisClientType,
  cachePrefix: string,
): Promise<void> {
  const pattern = `${cachePrefix}:THROTTLE:*`
  const keys: string[] = []
  for await (const batch of redis.scanIterator({ MATCH: pattern, COUNT: 200 })) {
    const list = Array.isArray(batch) ? batch : [batch]
    for (const key of list) {
      if (typeof key === 'string' && key !== '') keys.push(key)
    }
    if (keys.length >= 200) {
      await redis.del(keys.splice(0, keys.length))
    }
  }
  if (keys.length > 0) {
    await redis.del(keys)
  }
}
