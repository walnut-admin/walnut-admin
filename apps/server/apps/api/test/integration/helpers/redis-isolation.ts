import type { RedisClientType } from 'redis'
import { createClient } from 'redis'

import { INTEGRATION_CACHE_PREFIX_BASE } from './integration.const'

/**
 * 集成测试 Redis 隔离：1~15 里租一个逻辑库（优先 15）+ 每轮唯一键前缀（RUN_ID）。
 *
 * 旧口径与 dev 共用 DB 0，只靠 `WALNUT_CACHE_*` 的键片段清理 —— 一轮中断就会把
 * 签名握手 / 会话 / 验证码键留在 dev 缓存里，下一次 run 可能读到脏数据。现在：
 * - **逻辑库**：`APP_REDIS_DB`（app config，默认 0，生产行为不变）由 globalSetup 写租到的 index；
 *   新版 run 之间由 PG advisory lock 保证不共用，murlock / risk / Bull 键也随之隔离；
 * - **键前缀**：`APP_CACHE_PREFIX`（默认 `WALNUT_CACHE`）在测试里变成
 *   `WALNUT_CACHE_IT_<runId>`，本轮键天然可辨认；
 * - **清理**：按 run 前缀 SCAN/UNLINK；独占 index 时（没有其他活跃 run）可清该库历史残留，
 *   绝不 `FLUSHDB`（会清掉升级窗口里共用同库的旧版 run 的键）。
 *
 * dev 库（DB 0）只做**只读探针**（DBSIZE + run 键计数），用于日志/断言证明本 run 没碰它。
 */

export interface TestRedisOptions {
  host: string
  port: number
  password?: string
  /** 测试逻辑库 index（globalSetup 租到的 1~15） */
  database: number
}

export async function connectTestRedis(options: TestRedisOptions): Promise<RedisClientType> {
  const client = createClient({
    socket: { host: options.host, port: options.port },
    password: options.password,
    database: options.database,
  }) as RedisClientType

  await client.connect()
  return client
}

/** 只读探针：dev 库（DB 0）当前键数；用于证明测试 run 没写/清 dev 库 */
export async function probeDbSize(options: TestRedisOptions): Promise<number> {
  const client = await connectTestRedis(options)

  try {
    return await client.dbSize()
  } finally {
    await client.quit()
  }
}

/** 摊平 node-redis v5 `scanIterator` 的按批 `string[]` 产出 */
function flattenBatch(batch: string[] | string): string[] {
  return Array.isArray(batch) ? batch : [batch]
}

/** 统计匹配 pattern 的键数（只读） */
export async function countKeys(client: RedisClientType, pattern: string): Promise<number> {
  let count = 0

  for await (const batch of client.scanIterator({ MATCH: pattern, COUNT: 200 })) {
    count += flattenBatch(batch).length
  }

  return count
}

/**
 * dev 库（DB 0）里本 run 身份的键数 —— **必须恒为 0**。
 *
 * 只连 DB 0 做 SCAN 计数，不写不删；用来把「本 run 没碰 dev 键」从日志升级成断言。
 */
export async function countRunKeysInDevDb(
  options: Omit<TestRedisOptions, 'database'>,
  runId: string,
): Promise<number> {
  const client = await connectTestRedis({ ...options, database: 0 })

  try {
    return await countKeys(client, `*${runId}*`)
  } finally {
    await client.quit()
  }
}

/**
 * 按 pattern SCAN + UNLINK 本 run 的键。
 *
 * 用 UNLINK（异步释放）而不是 DEL：与 cache.service 的 delByPattern 同款，避免大键
 * 同步删除阻塞 Redis。pattern 必须由调用方限定到本 run（`*<runId>*`）。
 */
export async function deleteKeysByPattern(
  client: RedisClientType,
  pattern: string,
): Promise<string[]> {
  const deleted: string[] = []
  let batch: string[] = []

  for await (const keys of client.scanIterator({ MATCH: pattern, COUNT: 200 })) {
    const list = flattenBatch(keys).filter((key) => key !== '')
    batch.push(...list)

    if (batch.length >= 200) {
      await client.unlink(batch)
      deleted.push(...batch)
      batch = []
    }
  }

  if (batch.length > 0) {
    await client.unlink(batch)
    deleted.push(...batch)
  }

  return deleted
}

export interface StaleCacheCleanupResult {
  deleted: number
  keptActive: number
}

/**
 * 清租到的逻辑库里**已死亡 run** 的缓存键（按 `WALNUT_CACHE_IT_<runId>` 前缀识别）。
 *
 * 为什么不能无脑清空：升级窗口里可能有旧版 run 仍在共用这个 index（它没有租约），
 * 清空会删掉对方的 nonce / 会话键。这里只删前缀不属于任何活跃 run 的键；活跃 run 的
 * 键原样保留（各自前缀不同，逻辑上也不冲突）。risk / murlock / Bull 键有 TTL，不动。
 */
export async function cleanupStaleCacheKeys(
  client: RedisClientType,
  activeCachePrefixes: readonly string[],
): Promise<StaleCacheCleanupResult> {
  let deleted = 0
  let keptActive = 0
  let batch: string[] = []

  for await (const keys of client.scanIterator({
    MATCH: `${INTEGRATION_CACHE_PREFIX_BASE}*`,
    COUNT: 200,
  })) {
    for (const key of flattenBatch(keys)) {
      if (key === '') continue

      if (activeCachePrefixes.some((prefix) => key.startsWith(prefix))) {
        keptActive++
        continue
      }

      batch.push(key)
      if (batch.length >= 200) {
        await client.unlink(batch)
        deleted += batch.length
        batch = []
      }
    }
  }

  if (batch.length > 0) {
    await client.unlink(batch)
    deleted += batch.length
  }

  return { deleted, keptActive }
}

/**
 * 已知测试共享前缀（不含 `*` 全库）：只在**没有任何其他测试 run 活动**时调用。
 *
 * `risk:*` / `APP:MURLOCK:*` / `WALNUT_CACHE_BULL*` / `AUTH:DATA_SCOPE:*` 都是
 * 旧版 run 或另一轮新版 run 也会写入的键；有活跃 run 时清它们会误删对方的登录失败
 * 计数 / 锁 / 世代。等所有 run 空闲后由下一次 run 收口。
 */
const KNOWN_TEST_KEY_PATTERNS = [
  'risk:*',
  'APP:MURLOCK:*',
  'WALNUT_CACHE_BULL*',
  // data-scope epoch / 描述符刻意裸键（不走 WALNUT_CACHE_ 前缀，避免被监控台清掉）
  'AUTH:DATA_SCOPE:*',
] as const

export async function cleanupKnownTestNamespaces(client: RedisClientType): Promise<number> {
  let deleted = 0

  for (const pattern of KNOWN_TEST_KEY_PATTERNS) {
    deleted += (await deleteKeysByPattern(client, pattern)).length
  }

  return deleted
}

export interface RunRedisCleanupResult {
  deleted: number
  remaining: number
  devDbSizeBefore: number
  devDbSizeAfter: number
}

/**
 * 一轮的 Redis 收口：删本 run 前缀的键，断言无残留，并记录 dev 库键数前后值。
 *
 * 只对测试逻辑库执行；dev 库只读 DBSIZE。任何情况下都不调用 FLUSHDB / FLUSHALL。
 */
export async function cleanupRunRedisKeys(options: {
  client: RedisClientType
  runId: string
  devDbProbe: TestRedisOptions
  devDbSizeBefore: number
}): Promise<RunRedisCleanupResult> {
  const runPattern = `*${options.runId}*`

  const deleted = await deleteKeysByPattern(options.client, runPattern)
  const remaining = await countKeys(options.client, runPattern)
  const devDbSizeAfter = await probeDbSize(options.devDbProbe)

  if (remaining > 0) {
    throw new Error(
      `[integration][redis] 清理后仍有 ${remaining} 个本 run 键残留（pattern=${runPattern}）`,
    )
  }

  return {
    deleted: deleted.length,
    remaining,
    devDbSizeBefore: options.devDbSizeBefore,
    devDbSizeAfter,
  }
}
