import { randomBytes } from 'node:crypto'
import * as process from 'node:process'

/**
 * 集成测试 run 身份 —— 每轮 `test:integration` / `test:e2e` 一个独立命名空间。
 *
 * ## 为什么不再用一个共享库名
 *
 * 旧口径是所有 run 共用 `walnut-admin-integration`，globalSetup 一进来就
 * `DROP DATABASE ... WITH (FORCE)`。一次中断 run 的**延迟 teardown** 会把下一轮
 * （甚至用户手动在跑的另一轮）的库从脚下删掉 —— 2026-11 实测整轮 76 个文件失败。
 * 现在每轮生成 `walnut_admin_it_<timestamp>_<pid>_<rand>`：
 * - 数据库名唯一 ⇒ teardown 只会 drop 自己那一轮；延迟 teardown 删不到新 run 的库；
 * - 同一台 PG 上可并发跑 `test:integration` 与 `test:e2e`（各自一套库）；
 * - 崩溃留下的库由下一轮 globalSetup 在 advisory lock 下按「超过时限 + 无活动连接」回收。
 *
 * ## 一致性传递
 *
 * run 身份由 **globalSetup（vitest 主进程）** 生成并写入 `process.env`：
 * `WALNUT_IT_RUN_ID` / `WALNUT_IT_DATABASE_NAME` / `APP_REDIS_DB` / `APP_CACHE_PREFIX`。
 * `setupFiles`（worker 进程）只读取，不再自行生成 —— 两个进程各自生成会指向不同的库。
 * 缺失时 fail-fast（见 `integrationRunIdentity`），绝不回退到 dev 库名。
 */

/** PG 库名前缀（孤儿扫描与 teardown 防呆的唯一判据） */
export const INTEGRATION_DB_PREFIX = 'walnut_admin_it_'

/**
 * 旧版共享集成库名（升级窗口兼容）：它没有 Redis 租约，也不会匹配新前缀。
 * 检测到它仍有活动连接时，新 run 避开 15 号库且不清理 risk/murlock 等共享前缀。
 */
export const LEGACY_INTEGRATION_DATABASE_NAME = 'walnut-admin-integration'

/**
 * 测试专用 Redis 逻辑库（与 dev 的 DB 0 分离；run 内键再带 RUN_ID 前缀）。
 *
 * 首选 15；并发 run（两个 worktree / `test:integration` 与 `test:e2e`）会按
 * `INTEGRATION_REDIS_DB_CANDIDATES` 顺序在 1~15 里租一个空闲库 —— 这样 murlock /
 * risk / Bull 这些**不经过缓存前缀**的键也跨 run 隔离。租约是 PG session 级
 * advisory lock，进程退出自动释放。
 */
export const INTEGRATION_REDIS_DB_PREFERRED_INDEX = 15

/** 逻辑库候选顺序：15 优先，其余从高到低（0 留给 dev，永不使用） */
export const INTEGRATION_REDIS_DB_CANDIDATES: readonly number[] = [
  15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1,
]

/**
 * 与旧版共享库 / 其他测试 run 共存时的候选：**完全排除 15**，只允许 1~14。
 *
 * 旧版 run 没有 Redis 租约且惯用 15；只把它降为「首选 14」不够 —— 14 被占用时
 * 仍会回落到 15 与旧版共用。这里从候选里删掉，保证升级窗口内新 run 不落 15。
 */
export const INTEGRATION_REDIS_DB_LEGACY_SAFE_CANDIDATES: readonly number[] =
  INTEGRATION_REDIS_DB_CANDIDATES.filter((index) => index !== INTEGRATION_REDIS_DB_PREFERRED_INDEX)

/** Redis 逻辑库租约的 PG advisory lock 键基址（index 1~15 → base+index） */
export const INTEGRATION_REDIS_DB_LEASE_LOCK_BASE = 730_942_100

/** index → 租约锁键 */
export function integrationRedisDbLeaseLockKey(index: number): number {
  return INTEGRATION_REDIS_DB_LEASE_LOCK_BASE + index
}

/** run 身份在进程间的传递键 */
export const INTEGRATION_RUN_ID_ENV = 'WALNUT_IT_RUN_ID'
export const INTEGRATION_DATABASE_NAME_ENV = 'WALNUT_IT_DATABASE_NAME'

/** 孤儿库回收阈值：超过 6 小时且无活动连接才 drop（长跑轮次不会被误收） */
export const INTEGRATION_ORPHAN_MIN_AGE_MS = 6 * 60 * 60 * 1000

/** run 内 Redis 键前缀基串（`WALNUT_CACHE_` + run 身份；与生产默认前缀区分） */
export const INTEGRATION_CACHE_PREFIX_BASE = 'WALNUT_CACHE_IT_'

/**
 * 生成 run 身份：`<UTC 14 位时间戳>_<pid>_<6 位随机 hex>`。
 *
 * 时间戳在最前是为了孤儿回收能**不依赖进程存活**地判断年龄（杀掉进程后仍可解析）；
 * pid + 随机后缀保证同一毫秒内两次启动也不会撞名。
 */
export function createIntegrationRunId(now = new Date()): string {
  const timestamp = now
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14)

  return `${timestamp}_${process.pid}_${randomBytes(3).toString('hex')}`
}

/** run id → PG 库名（长度 ≤ 63，PG 标识符上限） */
export function integrationDatabaseNameOf(runId: string): string {
  const databaseName = `${INTEGRATION_DB_PREFIX}${runId}`.toLowerCase()

  if (databaseName.length > 63) {
    throw new Error(`[integration] 测试库名超过 PG 63 字符上限：${databaseName}`)
  }

  return databaseName
}

/** run id → Redis 键前缀（`WALNUT_CACHE_IT_<runId>`） */
export function integrationCachePrefixOf(runId: string): string {
  return `${INTEGRATION_CACHE_PREFIX_BASE}${runId}`
}

/**
 * 从库名解析 run 时间戳（毫秒）；不是本套命名时返回 null。
 * 孤儿回收只看时间戳 —— 库名存在即代表「这一轮曾经启动过」。
 */
export function parseIntegrationRunTimestamp(databaseName: string): number | null {
  if (!databaseName.startsWith(INTEGRATION_DB_PREFIX)) {
    return null
  }

  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_/.exec(
    databaseName.slice(INTEGRATION_DB_PREFIX.length),
  )
  if (match === null) {
    return null
  }

  const [, yyyy, mm, dd, hh, mi, ss] = match
  return Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss))
}

export interface IntegrationRunIdentity {
  runId: string
  databaseName: string
  cachePrefix: string
  redisDbIndex: number
}

/**
 * 读取本轮 run 身份（globalSetup 已写入）。只在 vitest worker / globalSetup 内调用：
 * 缺失即抛 —— 宁可整轮失败，也不允许任何进程「猜一个库名」连到 dev 库。
 */
export function integrationRunIdentity(): IntegrationRunIdentity {
  const runId = process.env[INTEGRATION_RUN_ID_ENV]
  const databaseName = process.env[INTEGRATION_DATABASE_NAME_ENV]

  if (runId === undefined || runId === '' || databaseName === undefined || databaseName === '') {
    throw new Error(
      `[integration] 缺少 run 身份（${INTEGRATION_RUN_ID_ENV} / ${INTEGRATION_DATABASE_NAME_ENV}）。` +
        '这两项由 vitest globalSetup 写入；直接 import 测试 helper 跑脚本不在此支持范围。',
    )
  }

  if (!databaseName.startsWith(INTEGRATION_DB_PREFIX)) {
    throw new Error(
      `[integration] 拒绝使用非测试库名 "${databaseName}"（必须是 ${INTEGRATION_DB_PREFIX}*）`,
    )
  }

  return {
    runId,
    databaseName,
    cachePrefix: integrationCachePrefixOf(runId),
    redisDbIndex: Number.parseInt(process.env.APP_REDIS_DB ?? '', 10),
  }
}

/** 本轮集成库名（helper 与断言统一入口） */
export function integrationDatabaseName(): string {
  return integrationRunIdentity().databaseName
}
