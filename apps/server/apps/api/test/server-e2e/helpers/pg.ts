import type { SpawnSyncReturns } from 'node:child_process'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { Client } from 'pg'
import { DataSource } from 'typeorm'

import { findRepoRoot, INTEGRATION_SEED_COLLECTIONS } from '../../integration/helpers/seed-layer'
import {
  parseServerE2eRunTimestamp,
  SERVER_E2E_DB_PREFIX,
  SERVER_E2E_ORPHAN_GC_LOCK_KEY,
  SERVER_E2E_ORPHAN_MIN_AGE_MS,
  serverE2eDatabaseNameOf,
} from './const'
import { redactText } from './env'

/**
 * 真实 server e2e 的 PG 生命周期：建库 → 迁移 → seed（含 admin 口令身份）→ teardown drop。
 *
 * 与集成套的差异：**不做** migration 可逆性验证（那是 `test:integration` 的职责），
 * 少一轮 undo/rebuild，让真实进程启动前的准备更快。迁移完成后的库结构与生产同源。
 */

export interface PgConnectionOptions {
  host: string
  port: number
  user: string
  pass: string
}

/** 标识符转义（库名来自 run 生成器/环境变量，仍按不可信输入处理） */
function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * teardown / drop 的最终防呆：只允许本轮生成器命名的库，且绝不能等于 dev 库名。
 * 这一层独立于流程 —— 即使延迟 teardown 的上下文传错，也不会有「删到共享库」的路径。
 */
export function assertSafeServerE2eDropTarget(
  databaseName: string,
  runId: string,
  devDatabaseName: string,
): void {
  const expected = serverE2eDatabaseNameOf(runId)

  if (databaseName !== expected) {
    throw new Error(
      `[server-e2e] 拒绝 drop "${databaseName}"：本轮库名应为 "${expected}"（run 身份不匹配）`,
    )
  }

  if (!databaseName.startsWith(SERVER_E2E_DB_PREFIX)) {
    throw new Error(
      `[server-e2e] 拒绝 drop "${databaseName}"：不是 ${SERVER_E2E_DB_PREFIX}* 测试库`,
    )
  }

  if (databaseName === devDatabaseName) {
    throw new Error(
      `[server-e2e] 拒绝 drop dev 库 "${databaseName}"：测试库名与 DATABASE_PG_NAME 相同`,
    )
  }
}

/** 管理通道连维护库 postgres（不能 drop / create 自己正连着的库） */
export function createPgAdminClient(options: PgConnectionOptions): Client {
  return new Client({
    host: options.host,
    port: options.port,
    user: options.user,
    password: options.pass,
    database: 'postgres',
  })
}

/** 连本轮测试库（管理角色；teardown 断言 / spec 数据检查用） */
export function createPgDatabaseClient(options: PgConnectionOptions, database: string): Client {
  return new Client({
    host: options.host,
    port: options.port,
    user: options.user,
    password: options.pass,
    database,
  })
}

/** 迁移只读 env-local 的 PG 管理通道；与集成套同约定 synchronize 锁死 false */
function createMigrationDataSource(
  options: PgConnectionOptions,
  database: string,
  migrationsGlob: string,
): DataSource {
  return new DataSource({
    type: 'postgres',
    host: options.host,
    port: options.port,
    username: options.user,
    password: options.pass,
    database,
    synchronize: false,
    migrations: [migrationsGlob],
    logging: ['error'],
  })
}

/**
 * 单连接 DS：PG advisory lock 是**会话级**的，连接一关锁就没了，所以 pool 必须锁死在
 * 1 条连接上（`max: 1` + `min: 1` + 关掉 idle 回收）。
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

async function dropDatabase(admin: Client, databaseName: string): Promise<void> {
  await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(databaseName)} WITH (FORCE)`)
}

/**
 * 回收崩溃 run 留下的测试库：满足**全部**条件才 drop ——
 * 名字匹配本套前缀 + 启动超过阈值（6h）+ 当前没有活动连接。
 */
export async function cleanupOrphanServerE2eDatabases(
  options: PgConnectionOptions,
  currentDatabase: string,
): Promise<{ dropped: string[]; skippedActive: string[]; skippedYoung: string[] }> {
  const lock = createSingleConnectionDataSource(options)
  await lock.initialize()

  try {
    const locked: Array<{ locked: boolean }> = await lock.query(
      'SELECT pg_try_advisory_lock($1::bigint) AS locked',
      [SERVER_E2E_ORPHAN_GC_LOCK_KEY],
    )

    if (locked[0]?.locked !== true) {
      process.stdout.write('[server-e2e] 另一个 run 正在回收孤儿测试库，本轮跳过孤儿回收\n')
      return { dropped: [], skippedActive: [], skippedYoung: [] }
    }

    try {
      const rows: Array<{ datname: string }> = await lock.query(
        `SELECT datname
           FROM pg_database
          WHERE left(datname, length($1)) = $1
          ORDER BY datname`,
        [SERVER_E2E_DB_PREFIX],
      )

      const dropped: string[] = []
      const skippedActive: string[] = []
      const skippedYoung: string[] = []

      for (const row of rows) {
        if (row.datname === currentDatabase) {
          continue
        }

        const startedAt = parseServerE2eRunTimestamp(row.datname)
        if (startedAt === null) {
          continue
        }

        if (Date.now() - startedAt < SERVER_E2E_ORPHAN_MIN_AGE_MS) {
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
    } finally {
      await lock.query('SELECT pg_advisory_unlock($1::bigint)', [SERVER_E2E_ORPHAN_GC_LOCK_KEY])
    }
  } finally {
    await lock.destroy()
  }
}

export async function createServerE2eDatabase(
  options: PgConnectionOptions,
  databaseName: string,
): Promise<void> {
  const admin = createPgAdminClient(options)
  await admin.connect()

  try {
    // 不先 DROP：库名由随机 run 身份生成，已存在即代表撞名/串轮，宁可失败
    await admin.query(`CREATE DATABASE ${quoteIdent(databaseName)}`)
  } finally {
    await admin.end()
  }
}

export async function runServerE2eMigrations(
  options: PgConnectionOptions,
  databaseName: string,
  serverRoot: string,
): Promise<void> {
  const migrationsGlob = path.resolve(serverRoot, 'apps/api/migrations/*.ts')
  const dataSource = createMigrationDataSource(options, databaseName, migrationsGlob)
  await dataSource.initialize()

  try {
    await dataSource.runMigrations({ transaction: 'each' })
  } finally {
    await dataSource.destroy()
  }
}

/**
 * 运行时角色（`walnut_app`，NOBYPASSRLS）连通性预检：迁移对已存在角色跳过
 * CREATE ROLE，口令沿用集群既有值；这里用 env-local 的 `DATABASE_PG_APP_*` 真连一次，
 * 连不上就在准备阶段失败，而不是让子进程启动后健康检查永远 503。
 */
export async function assertAppRoleConnection(
  appOptions: PgConnectionOptions,
  databaseName: string,
): Promise<void> {
  const client = new Client({
    host: appOptions.host,
    port: appOptions.port,
    user: appOptions.user,
    password: appOptions.pass,
    database: databaseName,
  })

  await client.connect()
  try {
    // 显式给 pg 的 QueryResult 泛型：默认 `any` 行会让 no-unsafe-assignment 误以为是 any 泄漏。
    const rows = (await client.query<{ ok: number }>('SELECT 1 AS ok')).rows
    if (rows[0]?.ok !== 1) {
      throw new Error('[server-e2e] 运行时角色连通性预检返回了非预期结果')
    }
  } finally {
    await client.end().catch(() => undefined)
  }
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex -- CLI 的 ANSI 颜色码在非 TTY 下通常不输出，但兜底
  return text.replace(/\u001B\[\d+(?:;\d+)*m/g, '')
}

export interface SeedServerE2eDatabaseOptions {
  repoRoot: string
  serverRoot: string
  envFile: string
  database: string
  adminUserName: string
  adminPassword: string
  secretValues: readonly string[]
}

export interface SeedServerE2eDatabaseResult {
  seedMs: number
  upserted: Record<string, number>
  adminVerified: boolean
}

/** 解析 CLI 每行 ` <collection> 文档 N / upsert M` */
function parseSeedCounts(output: string): Record<string, number> {
  const counts: Record<string, number> = {}
  const pattern = /^\s{2}(\w+)\s+文档\s+\d+\s+\/\s+upsert\s+(\d+)/gm
  for (const match of output.matchAll(pattern)) {
    const [, collection = '', upserted = ''] = match
    counts[collection] = Number.parseInt(upserted, 10)
  }
  return counts
}

/**
 * 走与部署同一条 seed CLI 通道：7 个参考数据集合 + `--admin` 生成 OPAQUE 口令身份
 * （CLI 会做完整登录握手自验，密钥与后端不同源会当场失败）。
 * 不写 env 副本：`--env-file` 直接指向 env-local/.env.development，`--pg-db` 只覆盖库名。
 */
export function seedServerE2eDatabase(
  options: SeedServerE2eDatabaseOptions,
): SeedServerE2eDatabaseResult {
  const bin = path.join(options.repoRoot, 'tooling/scripts/bin/db-seed-pg.ts')
  if (!existsSync(bin)) {
    throw new Error(`[server-e2e] 找不到 seed CLI：${bin}`)
  }

  const seedDir = path.join(options.repoRoot, 'apps/server/db/seed')
  const args = [
    bin,
    '--skip-app-keys',
    '--pg-db',
    options.database,
    '--env-file',
    options.envFile,
    '--seed-dir',
    seedDir,
    '--only',
    INTEGRATION_SEED_COLLECTIONS.join(','),
    '--admin',
    options.adminUserName,
    '--password',
    options.adminPassword,
  ]

  const startedAt = Date.now()
  const result: SpawnSyncReturns<string> = spawnSync(process.execPath, args, {
    cwd: options.repoRoot,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  })
  const seedMs = Date.now() - startedAt
  const stdout = redactText(stripAnsi(result.stdout ?? ''), options.secretValues)
  const stderr = redactText(stripAnsi(result.stderr ?? ''), options.secretValues)

  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      '[server-e2e][seed] 种子 CLI 失败' +
        `（exit=${String(result.status)}${result.error === undefined ? '' : `, ${result.error.message}`}）\n` +
        `--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`,
    )
  }

  const upserted = parseSeedCounts(stdout)
  const missing = INTEGRATION_SEED_COLLECTIONS.filter((name) => !(name in upserted))
  if (missing.length > 0) {
    throw new Error(
      `[server-e2e][seed] CLI 输出里缺少集合的 upsert 统计：${missing.join(', ')}\n--- stdout ---\n${stdout}`,
    )
  }

  const adminVerified = stdout.includes(`口令已验证：${options.adminUserName}`)
  if (!adminVerified) {
    throw new Error(
      '[server-e2e][seed] CLI 没有确认 admin 口令握手通过（AUTH_OPAQUE_SECRET 可能与后端不一致）\n' +
        `--- stdout ---\n${stdout}`,
    )
  }

  return { seedMs, upserted, adminVerified }
}

export async function dropServerE2eDatabase(
  options: PgConnectionOptions,
  databaseName: string,
  runId: string,
  devDatabaseName: string,
): Promise<void> {
  assertSafeServerE2eDropTarget(databaseName, runId, devDatabaseName)

  const admin = createPgAdminClient(options)
  await admin.connect()
  try {
    await dropDatabase(admin, databaseName)
    const result = await admin.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM pg_database WHERE datname = $1',
      [databaseName],
    )
    if ((result.rows[0]?.count ?? 0) !== 0) {
      throw new Error(`[server-e2e] drop 之后库 "${databaseName}" 仍然存在`)
    }
  } finally {
    await admin.end()
  }
}

export { findRepoRoot }
