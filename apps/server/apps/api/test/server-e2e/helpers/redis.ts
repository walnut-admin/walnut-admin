import type { RedisClientType } from 'redis'
import type { PgConnectionOptions, RedisDbLease } from '../../integration/helpers/global-setup'
import { acquireRedisDbLease, releaseRedisDbLease } from '../../integration/helpers/global-setup'
import {
  INTEGRATION_REDIS_DB_CANDIDATES,
  INTEGRATION_REDIS_DB_PREFERRED_INDEX,
} from '../../integration/helpers/integration.const'
import {
  cleanupRunRedisKeys,
  connectTestRedis,
  countRunKeysInDevDb,
  probeDbSize,
} from '../../integration/helpers/redis-isolation'

/**
 * 真实 server e2e 的 Redis 隔离：**复用集成套的逻辑库租约**（PG session advisory lock，
 * 1~15 里租一个；首选 15），再加本轮唯一键前缀。
 *
 * 为什么不另起一套 independent 逻辑库：租约键是跨套共享的 —— `test:integration` 与
 * `test:server:e2e` 同时跑时会各自拿到不同 index，murlock / risk / Bull 这些不经过缓存
 * 前缀的键也随之隔离。绝不用 DB 0（dev 缓存），也绝不 FLUSHDB。
 */

export interface RedisConnectionOptions {
  host: string
  port: number
  pass: string
}

export interface ServerE2eRedisLease {
  index: number
  lease: RedisDbLease
  client: RedisClientType
  /** DB 0 的只读快照（证明本套没写 dev 缓存） */
  devDbSizeBefore: number
}

export async function acquireServerE2eRedis(
  pg: PgConnectionOptions,
  redis: RedisConnectionOptions,
): Promise<ServerE2eRedisLease> {
  const lease = await acquireRedisDbLease(
    pg,
    INTEGRATION_REDIS_DB_PREFERRED_INDEX,
    INTEGRATION_REDIS_DB_CANDIDATES,
  )

  const devDbSizeBefore = await probeDbSize({
    host: redis.host,
    port: redis.port,
    password: redis.pass,
    database: 0,
  })

  const client = await connectTestRedis({
    host: redis.host,
    port: redis.port,
    password: redis.pass,
    database: lease.index,
  })

  return { index: lease.index, lease, client, devDbSizeBefore }
}

export interface ServerE2eRedisCleanup {
  deleted: number
  remaining: number
  devDbSizeBefore: number
  devDbSizeAfter: number
  devRunKeys: number
}

/**
 * 收口：按 `*<runId>*` 清理本 run 键（SCAN + UNLINK），断言无残留；
 * 并对 dev 库（DB 0）做只读探针，断言 DB 0 里没有本 run 的键。
 */
export async function cleanupServerE2eRedis(options: {
  runId: string
  client: RedisClientType
  redis: RedisConnectionOptions
  devDbSizeBefore: number
}): Promise<ServerE2eRedisCleanup> {
  const result = await cleanupRunRedisKeys({
    client: options.client,
    runId: options.runId,
    devDbProbe: {
      host: options.redis.host,
      port: options.redis.port,
      password: options.redis.pass,
      database: 0,
    },
    devDbSizeBefore: options.devDbSizeBefore,
  })

  const devRunKeys = await countRunKeysInDevDb(
    { host: options.redis.host, port: options.redis.port, password: options.redis.pass },
    options.runId,
  )

  if (devRunKeys > 0) {
    throw new Error(
      `[server-e2e][redis] dev 库 DB 0 里出现了 ${devRunKeys} 个本 run 键（应为 0）—— 隔离被破坏`,
    )
  }

  return { ...result, devRunKeys }
}

export async function closeServerE2eRedisLease(
  lease: ServerE2eRedisLease | undefined,
): Promise<void> {
  if (lease === undefined) {
    return
  }

  await lease.client.quit().catch(() => undefined)
  await releaseRedisDbLease(lease.lease).catch(() => undefined)
}

/** 只读探针：dev 缓存（DB 0）里本 run 键的数量 */
export async function countDevRedisKeys(
  redis: RedisConnectionOptions,
  runId: string,
): Promise<number> {
  return countRunKeysInDevDb({ host: redis.host, port: redis.port, password: redis.pass }, runId)
}
