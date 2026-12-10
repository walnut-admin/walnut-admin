import type { RedisClientType } from 'redis'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as process from 'node:process'

import { DataSource } from 'typeorm'

import {
  createIntegrationRunId,
  INTEGRATION_DATABASE_NAME_ENV,
  INTEGRATION_DB_PREFIX,
  INTEGRATION_ORPHAN_MIN_AGE_MS,
  INTEGRATION_REDIS_DB_CANDIDATES,
  INTEGRATION_REDIS_DB_PREFERRED_INDEX,
  INTEGRATION_RUN_ID_ENV,
  integrationCachePrefixOf,
  integrationDatabaseNameOf,
  integrationRedisDbLeaseLockKey,
  integrationRunIdentity,
  parseIntegrationRunTimestamp,
} from './integration.const'
import { loadRealDataIntoIntegration } from './real-data'
import {
  cleanupRunRedisKeys,
  cleanupStaleCacheKeys,
  connectTestRedis,
  countKeys,
  countRunKeysInDevDb,
  deleteKeysByPattern,
  probeDbSize,
} from './redis-isolation'
import { findRepoRoot, seedIntegrationDatabase } from './seed-layer'

/**
 * vitest globalSetup（跑在主进程，不加载 Nest DI 容器）：
 *
 * ## 每轮一套隔离资源
 *
 * - **PG**：每轮 `walnut_admin_it_<timestamp>_<pid>_<rand>`（见 `integration.const`）。
 *   本轮只 drop/create 自己的库；teardown 的 drop 目标由 run 身份反推并做前缀防呆，
 *   任何情况下都不会碰到 dev 库（`DATABASE_PG_NAME`）或别的 run。
 * - **Redis**：在 1~15 里租一个逻辑库（优先 15；租约是 PG session 级 advisory lock）+
 *   run 键前缀 `WALNUT_CACHE_IT_<runId>`。独占 index 时用 SCAN + UNLINK 清历史残留与本轮键，
 *   有活跃旧版 run 共用时只清不属于任何活跃 run 的缓存前缀；**绝不 FLUSHDB**。dev 库（DB 0）
 *   只做 DBSIZE / `*<runId>*` 只读探针（日志 + 断言）。
 *
 * 旧口径是共享库 `walnut-admin-integration` + 一把全程排他锁 —— 一次中断 run 的延迟
 * teardown 会把下一轮的库直接删掉（2026-11 实测整轮 76 文件失败）。唯一库名让延迟
 * teardown 天然无害，也让 `test:integration` / `test:e2e` 可以并发或串行地跑。
 *
 * 崩溃遗留的库由下一轮启动时回收：在独立 advisory lock 下，只 drop
 * 「名字符合本套规则 + 启动超过 `INTEGRATION_ORPHAN_MIN_AGE_MS` + 当前无活动连接」的库。
 *
 * 结构建好后灌业务数据（两条互斥腿）：
 * - 默认：seed 层（7 个参考数据集合，复用 `db:seed:pg` CLI 的映射；含幂等重放）；
 * - `TEST_DATA=real`：dev 库全量 dump/restore（含 shared_area 66 万行），供只读
 *   `real-data` suite 用。
 *
 * 读写 env 直接解析 `env-local/.env.development`：主进程没有 ConfigModule，不能依赖
 * dotenvx 之外的东西（也不引入新依赖）。
 */

function envLocalPath(): string {
  return path.resolve(process.cwd(), 'env-local', '.env.development')
}

function readEnvLocal(key: string): string {
  const envPath = envLocalPath()

  if (!fs.existsSync(envPath)) {
    throw new Error(
      `[integration globalSetup] env file not found: ${envPath} (run \`pnpm setup-env\` first)`,
    )
  }

  const line = fs
    .readFileSync(envPath, 'utf-8')
    .split(/\r?\n/)
    .find((l) => l.startsWith(`${key}=`))

  if (line === undefined) {
    throw new Error(`[integration globalSetup] missing ${key} in ${envPath}`)
  }

  return line.slice(key.length + 1).trim()
}

interface PgConnectionOptions {
  host: string
  port: number
  user: string
  pass: string
}

interface RedisConnectionOptions {
  redisHost: string
  redisPort: number
  redisPass: string
}

interface RunState {
  runId: string
  databaseName: string
  cachePrefix: string
  redisDbIndex: number
  pg: PgConnectionOptions & RedisConnectionOptions
  redisClient: RedisClientType
  /** Redis 逻辑库租约（session 级 advisory lock，跟随整个 run） */
  redisDbLease: RedisDbLease
  devRedisDbSizeBefore: number
}

/** migration 目录：与 data-source.cli.ts 同源（migration 属于应用部署物，跟 api app 走） */
const MIGRATIONS_GLOB = path.resolve(process.cwd(), 'apps/api/migrations/*.ts')

function createAdminDataSource(options: PgConnectionOptions): DataSource {
  // 管理通道连维护库 postgres（不能 drop / create 自己正连着的库）
  return new DataSource({
    type: 'postgres',
    host: options.host,
    port: options.port,
    username: options.user,
    password: options.pass,
    database: 'postgres',
  })
}

function createPgIntegrationDataSource(options: PgConnectionOptions, database: string): DataSource {
  return new DataSource({
    type: 'postgres',
    host: options.host,
    port: options.port,
    username: options.user,
    password: options.pass,
    database,

    // 迁移只管结构：与 data-source.cli.ts 同约定，synchronize 锁死 false
    synchronize: false,
    migrations: [MIGRATIONS_GLOB],
    logging: ['error'],
  })
}

/** 标识符转义（库名来自 run 生成器/环境变量，仍按不可信输入处理） */
function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * teardown / drop 的最终防呆：只允许本轮生成器命名的库，且绝不能等于 dev 库名。
 *
 * 这一层独立于 globalSetup 的流程 —— 即使未来有人把延迟 teardown 的上下文传错，
 * 也不会出现「删到共享库」的路径。
 */
function assertSafeDropTarget(databaseName: string, devDatabaseName: string): void {
  const expected = integrationDatabaseNameOf(integrationRunIdentity().runId)

  if (databaseName !== expected) {
    throw new Error(
      `[integration] 拒绝 drop "${databaseName}"：本轮库名应为 "${expected}"（run 身份不匹配）`,
    )
  }

  if (databaseName === devDatabaseName) {
    throw new Error(
      `[integration] 拒绝 drop dev 库 "${databaseName}"：测试库名与 DATABASE_PG_NAME 相同`,
    )
  }
}

async function dropIntegrationDatabase(admin: DataSource, databaseName: string): Promise<void> {
  // WITH (FORCE) 杀掉残留连接后删库（PG 13+），兜底被测进程异常退出留下的连接
  await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(databaseName)} WITH (FORCE)`)
}

/**
 * 当前仍在跑的集成 run（按 PG 活动连接反查库名）。
 *
 * 只用于「租到的 Redis index 里有旧版 run 的键」时保留对方键（升级窗口的兼容），
 * 不参与任何 drop 决策。
 */
async function listActiveIntegrationRunIds(options: PgConnectionOptions): Promise<string[]> {
  const admin = createAdminDataSource(options)
  await admin.initialize()
  try {
    const rows: Array<{ datname: string }> = await admin.query(
      `SELECT DISTINCT datname
         FROM pg_stat_activity
        WHERE left(datname, length($1)) = $1`,
      [INTEGRATION_DB_PREFIX],
    )
    return rows
      .map((row) => row.datname.slice(INTEGRATION_DB_PREFIX.length))
      .filter((runId) => runId !== '')
  } finally {
    await admin.destroy()
  }
}

async function createIntegrationDatabase(admin: DataSource, databaseName: string): Promise<void> {
  // 不先 DROP：本轮库名由随机 run 身份生成，已存在即代表撞名/串轮，宁可失败
  await admin.query(`CREATE DATABASE ${quoteIdent(databaseName)}`)
}

/** 孤儿回收锁：只保护「扫描 + drop 旧库」这段，不保护正常 run 的建库/跑测 */
const ORPHAN_GC_LOCK_KEY = 730_942_002

/**
 * 单连接 DS：advisory lock 是**会话级**的，连接一关锁就没了，所以 pool 必须锁死在
 * 1 条连接上（`max: 1` + `min: 1` + 关掉 idle 回收），否则 acquire/unlock 可能落到
 * 不同连接上。
 */
function createSingleConnectionDataSource(options: PgConnectionOptions): DataSource {
  return new DataSource({
    type: 'postgres',
    host: options.host,
    port: options.port,
    username: options.user,
    password: options.pass,
    database: 'postgres',
    extra: { max: 1, min: 1, idleTimeoutMillis: 0, keepAlive: true },
  })
}

interface RedisDbLease {
  index: number
  dataSource: DataSource
}

/**
 * 租一个测试 Redis 逻辑库（PG session 级 advisory lock，进程退出自动释放）。
 *
 * 为什么不能固定用 15：murlock / risk / Bull 的键**不经过** `APP_CACHE_PREFIX`，
 * 两个并发 run 共用同一个逻辑库时会在固定 deviceId 上撞锁（实测 device-guard 的
 * IP 变化并发用例报 “Failed to release lock”）。按 index 租约让每个 run 独占一个
 * 逻辑库，缓存前缀仍然负责「同库内本 run 键」的清理。
 *
 * `APP_REDIS_DB` 只作为**首选**索引（默认 15）；被占用时按候选顺序回落到其他空闲库。
 */
async function acquireRedisDbLease(
  options: PgConnectionOptions,
  preferredIndex?: number,
): Promise<RedisDbLease> {
  const preferred = preferredIndex ?? INTEGRATION_REDIS_DB_PREFERRED_INDEX
  const candidates = [
    preferred,
    ...INTEGRATION_REDIS_DB_CANDIDATES.filter((index) => index !== preferred),
  ]

  const dataSource = createSingleConnectionDataSource(options)
  await dataSource.initialize()

  try {
    for (const index of candidates) {
      const rows: Array<{ locked: boolean }> = await dataSource.query(
        'SELECT pg_try_advisory_lock($1::bigint) AS locked',
        [integrationRedisDbLeaseLockKey(index)],
      )
      if (rows[0]?.locked === true) {
        return { index, dataSource }
      }
    }
  } catch (error) {
    await dataSource.destroy().catch(() => undefined)
    throw error
  }

  await dataSource.destroy()
  throw new Error(
    '[integration] 1~15 号 Redis 逻辑库全被其他 run 租用 —— ' +
      '并发 run 数超过逻辑库上限；等一轮结束或调大 Redis databases',
  )
}

async function releaseRedisDbLease(lease: RedisDbLease): Promise<void> {
  try {
    await lease.dataSource.query('SELECT pg_advisory_unlock($1::bigint)', [
      integrationRedisDbLeaseLockKey(lease.index),
    ])
  } finally {
    await lease.dataSource.destroy()
  }
}

async function withOrphanGcLock<T>(
  options: PgConnectionOptions,
  fn: (lock: DataSource) => Promise<T>,
): Promise<T | null> {
  const lock = createSingleConnectionDataSource(options)
  await lock.initialize()

  try {
    const rows: Array<{ locked: boolean }> = await lock.query(
      'SELECT pg_try_advisory_lock($1::bigint) AS locked',
      [ORPHAN_GC_LOCK_KEY],
    )

    if (rows[0]?.locked !== true) {
      process.stdout.write('[integration] 另一个 run 正在回收孤儿测试库，本轮跳过孤儿回收\n')
      return null
    }

    try {
      return await fn(lock)
    } finally {
      await lock.query('SELECT pg_advisory_unlock($1::bigint)', [ORPHAN_GC_LOCK_KEY])
    }
  } finally {
    await lock.destroy()
  }
}

/**
 * 回收崩溃 run 留下的测试库：满足**全部**条件才 drop ——
 * 1. 名字匹配 `walnut_admin_it_<14位时间戳>_…`（能解析出年龄）；
 * 2. 启动时间早于阈值（默认 6 小时，长跑轮次不会被误收）；
 * 3. 当前没有任何活动连接（活着的 run 必有一条应用/管理连接）。
 *
 * 整个过程在 advisory lock 下，避免两个新 run 同时扫描时重复 drop 同一个孤儿。
 */
async function cleanupOrphanDatabases(
  options: PgConnectionOptions,
  currentDatabase: string,
): Promise<void> {
  const result = await withOrphanGcLock(options, async (lock) => {
    const rows: Array<{ datname: string }> = await lock.query(
      `SELECT datname
         FROM pg_database
        WHERE left(datname, length($1)) = $1
        ORDER BY datname`,
      [INTEGRATION_DB_PREFIX],
    )

    const dropped: string[] = []
    const skippedActive: string[] = []
    const skippedYoung: string[] = []

    for (const row of rows) {
      if (row.datname === currentDatabase) {
        continue
      }

      const startedAt = parseIntegrationRunTimestamp(row.datname)
      if (startedAt === null) {
        continue
      }

      if (Date.now() - startedAt < INTEGRATION_ORPHAN_MIN_AGE_MS) {
        skippedYoung.push(row.datname)
        continue
      }

      const active: Array<{ count: number }> = await lock.query(
        'SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = $1',
        [row.datname],
      )
      if ((active[0]?.count ?? 0) > 0) {
        skippedActive.push(row.datname)
        continue
      }

      await lock.query(`DROP DATABASE IF EXISTS ${quoteIdent(row.datname)} WITH (FORCE)`)
      dropped.push(row.datname)
    }

    return { dropped, skippedActive, skippedYoung }
  })

  if (result === null) {
    return
  }

  if (result.dropped.length > 0) {
    process.stdout.write(
      `[integration] 回收孤儿测试库 ${result.dropped.length} 个：${result.dropped.join(', ')}\n`,
    )
  }
  if (result.skippedActive.length > 0) {
    process.stdout.write(
      `[integration] 跳过（仍有活动连接）的测试库：${result.skippedActive.join(', ')}\n`,
    )
  }
  if (result.skippedYoung.length > 0) {
    process.stdout.write(
      `[integration] 保留（未超过 ${INTEGRATION_ORPHAN_MIN_AGE_MS / 3_600_000}h 阈值）的测试库 ${result.skippedYoung.length} 个\n`,
    )
  }
}

/** undo 全部已执行 migration（undoLastMigration 每次回退一条，循环到 migrations 表为空） */
async function undoAllMigrations(ds: DataSource): Promise<void> {
  const safetyCap = 100
  for (let i = 0; i < safetyCap; i++) {
    const rows: Array<{ count: number }> = await ds.query(
      'SELECT count(*)::int AS count FROM public.migrations',
    )
    if (rows[0] === undefined || rows[0].count === 0) {
      return
    }
    await ds.undoLastMigration({ transaction: 'each' })
  }
  throw new Error('[integration globalSetup] undoAllMigrations exceeded safety cap')
}

/**
 * 建本轮库 + 跑 migration，并做一轮「undo 全部 → drop → 重跑」的可逆性验证
 * （等价 CI 里 `migration:run` + `migration:revert` 双向验证，phase2 第 6 节）。
 */
async function runPgMigrationsRound(
  options: PgConnectionOptions,
  databaseName: string,
): Promise<void> {
  const admin = createAdminDataSource(options)
  await admin.initialize()
  try {
    await createIntegrationDatabase(admin, databaseName)

    const ds = createPgIntegrationDataSource(options, databaseName)
    await ds.initialize()
    try {
      await ds.runMigrations({ transaction: 'each' })
      // 可逆性验证：undo 全部，剩给下一轮的必须是空库
      await undoAllMigrations(ds)
    } finally {
      await ds.destroy()
    }

    // 验证完再重建一次干净库（只动本轮库）
    await dropIntegrationDatabase(admin, databaseName)
    await createIntegrationDatabase(admin, databaseName)

    const finalDs = createPgIntegrationDataSource(options, databaseName)
    await finalDs.initialize()
    try {
      await finalDs.runMigrations({ transaction: 'each' })
    } finally {
      await finalDs.destroy()
    }
  } finally {
    await admin.destroy()
  }
}

async function setupPgIntegrationDatabase(state: RunState, devDatabaseName: string): Promise<void> {
  await cleanupOrphanDatabases(state.pg, state.databaseName)
  await runPgMigrationsRound(state.pg, state.databaseName)

  const repoRoot = findRepoRoot(process.cwd())

  if (process.env.TEST_DATA === 'real') {
    await loadRealDataIntoIntegration({
      repoRoot,
      host: state.pg.host,
      port: state.pg.port,
      adminUser: state.pg.user,
      adminPass: state.pg.pass,
      sourceDatabase: devDatabaseName,
      targetDatabase: state.databaseName,
    })
    return
  }

  await seedIntegrationDatabase({
    repoRoot,
    envFile: envLocalPath(),
    database: state.databaseName,
  })
}

async function teardownPgIntegrationDatabase(
  state: RunState,
  devDatabaseName: string,
): Promise<void> {
  assertSafeDropTarget(state.databaseName, devDatabaseName)

  const admin = createAdminDataSource(state.pg)
  await admin.initialize()
  try {
    await dropIntegrationDatabase(admin, state.databaseName)
  } finally {
    await admin.destroy()
  }
}

async function setupRedis(state: RunState): Promise<void> {
  const devProbe = {
    host: state.pg.redisHost,
    port: state.pg.redisPort,
    password: state.pg.redisPass,
    database: 0,
  }

  const devDbSizeBefore = await probeDbSize(devProbe)
  const devRunKeysBefore = await countRunKeysInDevDb(
    { host: devProbe.host, port: devProbe.port, password: devProbe.password },
    state.runId,
  )

  if (devRunKeysBefore > 0) {
    throw new Error(
      `[integration][redis] dev 库 DB 0 里已有 ${devRunKeysBefore} 个本 run 键 —— ` +
        '说明有进程把测试写进了 DB 0，拒绝继续',
    )
  }

  const client = await connectTestRedis({
    host: state.pg.redisHost,
    port: state.pg.redisPort,
    password: state.pg.redisPass,
    database: state.redisDbIndex,
  })

  // 本 run 独占该逻辑库（PG advisory lock 租约）。库里已有的键分两种情况：
  //   · 没有其他活跃 run —— 全部是崩溃/上一轮残留，SCAN + UNLINK 全清（不是 FLUSHDB）；
  //   · 有活跃旧版 run（升级窗口没有租约）—— 只清不属于任何活跃 run 的缓存前缀，保留对方的键。
  // 这样 risk / murlock / Bull 等不带 run 前缀的残留也能在独占时收干净。
  const activeRunIds = await listActiveIntegrationRunIds(state.pg)
  if (activeRunIds.length === 0) {
    const staleAll = await deleteKeysByPattern(client, '*')
    if (staleAll.length > 0) {
      process.stdout.write(
        `[integration][redis] DB ${state.redisDbIndex} 无其他活跃 run，清掉历史残留键 ${staleAll.length} 个\n`,
      )
    }
  } else {
    const stale = await cleanupStaleCacheKeys(
      client,
      activeRunIds.map((runId) => integrationCachePrefixOf(runId)),
    )
    if (stale.deleted > 0 || stale.keptActive > 0) {
      process.stdout.write(
        `[integration][redis] DB ${state.redisDbIndex} 残留缓存键：清理已死亡 run ${stale.deleted} 个` +
          `${stale.keptActive > 0 ? `，保留活跃 run ${stale.keptActive} 个（旧版共用同库）` : ''}\n`,
      )
    }
  }

  state.redisClient = client
  state.devRedisDbSizeBefore = devDbSizeBefore

  process.stdout.write(
    `[integration][redis] 使用逻辑库 DB ${state.redisDbIndex}，键前缀 "${state.cachePrefix}"；` +
      `dev 库 DB 0 当前 ${devDbSizeBefore} 键（只读探针，本 run 不写/不清 DB 0）\n`,
  )
}

async function teardownRedis(state: RunState): Promise<void> {
  try {
    if (state.redisClient === undefined) {
      return
    }

    const result = await cleanupRunRedisKeys({
      client: state.redisClient,
      runId: state.runId,
      devDbProbe: {
        host: state.pg.redisHost,
        port: state.pg.redisPort,
        password: state.pg.redisPass,
        database: 0,
      },
      devDbSizeBefore: state.devRedisDbSizeBefore,
    })

    process.stdout.write(
      `[integration][redis] 清理本 run 键 ${result.deleted} 个，残留 ${result.remaining} 个；` +
        `dev 库 DB 0 ${result.devDbSizeBefore} → ${result.devDbSizeAfter} 键（未执行 FLUSHDB/FLUSHALL）\n`,
    )

    const devRunKeysAfter = await countRunKeysInDevDb(
      { host: state.pg.redisHost, port: state.pg.redisPort, password: state.pg.redisPass },
      state.runId,
    )
    if (devRunKeysAfter > 0) {
      throw new Error(
        `[integration][redis] dev 库 DB 0 里出现了 ${devRunKeysAfter} 个本 run 键（应为 0）—— 隔离被破坏`,
      )
    }

    // 没有其他活跃 run 时，本 index 由本轮独占：把 risk / murlock / Bull 等不带前缀的
    // 残留也 SCAN + UNLINK 收干净（不是 FLUSHDB），保证下一轮租到的是空库。
    const activeOthers = (await listActiveIntegrationRunIds(state.pg)).filter(
      (runId) => runId !== state.runId,
    )
    if (activeOthers.length === 0) {
      const leftover = await deleteKeysByPattern(state.redisClient, '*')
      const remaining = await countKeys(state.redisClient, '*')
      if (remaining > 0) {
        throw new Error(
          `[integration][redis] DB ${state.redisDbIndex} 收口后仍有 ${remaining} 个键残留`,
        )
      }
      if (leftover.length > 0) {
        process.stdout.write(
          `[integration][redis] DB ${state.redisDbIndex} 无其他活跃 run，清掉非前缀残留 ${leftover.length} 个\n`,
        )
      }
    }
  } finally {
    // 不断开会让 vitest worker 挂住（主进程 Redis 连接没有 Nest 生命周期托管）
    await state.redisClient?.quit().catch(() => undefined)

    if (state.redisDbLease !== undefined) {
      await releaseRedisDbLease(state.redisDbLease).catch(() => undefined)
    }

    // 清掉 run 身份：watch 模式同一进程重跑时不会复用旧库名/旧租约
    Reflect.deleteProperty(process.env, INTEGRATION_RUN_ID_ENV)
    Reflect.deleteProperty(process.env, INTEGRATION_DATABASE_NAME_ENV)
    Reflect.deleteProperty(process.env, 'APP_REDIS_DB')
    Reflect.deleteProperty(process.env, 'APP_CACHE_PREFIX')
  }
}

/**
 * 读 env-local 并生成 run 身份。PG/Redis 连接串只来自 env-local；run 身份写回
 * `process.env` 供 worker 的 setupFiles / app config 消费。
 */
function resolveRunState(): RunState {
  const pg: PgConnectionOptions & {
    redisHost: string
    redisPort: number
    redisPass: string
  } = {
    host: readEnvLocal('DATABASE_PG_HOST'),
    port: Number.parseInt(readEnvLocal('DATABASE_PG_PORT'), 10),
    user: readEnvLocal('DATABASE_PG_USER'),
    pass: readEnvLocal('DATABASE_PG_PASS'),
    redisHost: readEnvLocal('APP_REDIS_HOST'),
    redisPort: Number.parseInt(readEnvLocal('APP_REDIS_PORT'), 10),
    redisPass: readEnvLocal('APP_REDIS_PASS'),
  }

  // 允许外部显式注入（调试/复跑同一轮）；否则每轮新生成
  const injectedRunId = process.env[INTEGRATION_RUN_ID_ENV]
  const runId =
    injectedRunId === undefined || injectedRunId === '' ? createIntegrationRunId() : injectedRunId
  const databaseName = integrationDatabaseNameOf(runId)
  const cachePrefix = integrationCachePrefixOf(runId)

  // 写回 process.env：worker（setupFiles / AppConfig）必须看到同一套身份
  process.env[INTEGRATION_RUN_ID_ENV] = runId
  process.env[INTEGRATION_DATABASE_NAME_ENV] = databaseName
  process.env.APP_CACHE_PREFIX = cachePrefix

  return {
    runId,
    databaseName,
    cachePrefix,
    redisDbIndex: -1,
    pg,
    // 下面两个字段在 lease/Redis 初始化时补
    redisClient: undefined as never,
    redisDbLease: undefined as never,
    devRedisDbSizeBefore: -1,
  }
}

/** `APP_REDIS_DB`（若外部设置）= 首选逻辑库；必须是 1~15（0 会写进 dev 缓存） */
function resolvePreferredRedisDbIndex(): number | undefined {
  const rawRedisDb = process.env.APP_REDIS_DB
  if (rawRedisDb === undefined || rawRedisDb === '') {
    return undefined
  }

  const index = Number.parseInt(rawRedisDb, 10)
  if (!Number.isInteger(index) || index <= 0 || index > 15) {
    throw new Error(
      `[integration] APP_REDIS_DB="${rawRedisDb}" 不可用：测试必须使用 1~15 的逻辑库（默认 15）；` +
        '0 会把测试键写进 dev 缓存',
    )
  }

  return index
}

export default async function globalIntegrationSetup(): Promise<() => Promise<void>> {
  const state = resolveRunState()
  const devDatabaseName = readEnvLocal('DATABASE_PG_NAME')
  const preferredRedisDbIndex = resolvePreferredRedisDbIndex()

  // 已有活跃 run（升级窗口里的旧版进程没有 Redis 租约）时，先避开它们惯用的 15 号库；
  // 新版 run 之间仍由 advisory lock 分配，不会共用。
  const activeRunsBeforeLease = await listActiveIntegrationRunIds(state.pg)
  const preferred = preferredRedisDbIndex ?? (activeRunsBeforeLease.length > 0 ? 14 : undefined)

  // 先租 Redis 逻辑库（PG advisory lock，跟随整个 run），再写 env 给 worker
  const lease = await acquireRedisDbLease(state.pg, preferred)
  state.redisDbLease = lease
  state.redisDbIndex = lease.index
  process.env.APP_REDIS_DB = String(lease.index)

  process.stdout.write(
    `[integration] run 开始：runId=${state.runId}，PG 库 "${state.databaseName}"，` +
      `Redis DB ${state.redisDbIndex} / 前缀 "${state.cachePrefix}"\n`,
  )

  try {
    await setupRedis(state)
    await setupPgIntegrationDatabase(state, devDatabaseName)
  } catch (error) {
    // 建库/灌数失败：清掉本轮库与本轮 Redis 键，不给下一轮留孤儿（也绝不碰共享库）
    await teardownPgIntegrationDatabase(state, devDatabaseName).catch(() => undefined)
    await teardownRedis(state).catch(() => undefined)
    throw error
  }

  process.stdout.write(
    `[integration] run 就绪：PG "${state.databaseName}" + Redis DB ${state.redisDbIndex}\n`,
  )

  return async () => {
    try {
      await teardownPgIntegrationDatabase(state, devDatabaseName)
      process.stdout.write(`[integration] 已 drop 本轮库 "${state.databaseName}"\n`)
    } finally {
      await teardownRedis(state)
    }
  }
}
