import type { SpawnSyncReturns } from 'node:child_process'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as process from 'node:process'

import { DataSource } from 'typeorm'
import { integrationRunIdentity } from './integration.const'
import { findRepoRoot } from './seed-layer'

/**
 * v0.4.2 legacy realm 真实 fixture：schema.sql / ledger.sql / policy-data.sql + 原始 seed JSON。
 * schema/ledger/policy 是旧链跑完后导出的真实快照；seed 由当前 CLI 按部署通道装载。
 * 旧 seed README 有意不复制（历史夹具不是现役文档），来源与用途只留在本 helper/测试注释。
 */

export interface PgConnectionOptions {
  host: string
  port: number
  user: string
  pass: string
}

export interface LegacyRealmDatabase {
  databaseName: string
  pg: PgConnectionOptions
}

const FIXTURE_ROOT = path.resolve(process.cwd(), 'apps/api/test/fixtures/legacy-realm-v042')

const MIGRATIONS_GLOB = path.resolve(process.cwd(), 'apps/api/migrations/*.ts')

function envFile(): string {
  return path.resolve(process.cwd(), 'env-local', '.env.development')
}

export function readLegacyFixtureEnv(): PgConnectionOptions {
  const text = fs.readFileSync(envFile(), 'utf8')
  const value = (key: string): string => {
    const line = text.split(/\r?\n/).find((item) => item.startsWith(`${key}=`))
    if (line === undefined) throw new Error(`[legacy-realm-fixture] env 缺少 ${key}`)
    return line.slice(key.length + 1).trim()
  }

  return {
    host: value('DATABASE_PG_HOST'),
    port: Number.parseInt(value('DATABASE_PG_PORT'), 10),
    user: value('DATABASE_PG_USER'),
    pass: value('DATABASE_PG_PASS'),
  }
}

export function createPgDataSource(
  pgConnection: PgConnectionOptions,
  database: string,
  options: { migrations?: string[]; logging?: boolean } = {},
): DataSource {
  return new DataSource({
    type: 'postgres',
    host: pgConnection.host,
    port: pgConnection.port,
    username: pgConnection.user,
    password: pgConnection.pass,
    database,
    entities: [],
    migrations: options.migrations ?? [],
    synchronize: false,
    logging: options.logging === true ? ['error'] : false,
  })
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

function assertSafeFixtureDatabase(name: string, mainDatabase: string): void {
  if (name === mainDatabase || !name.startsWith(`${mainDatabase}_legacy_`)) {
    throw new Error(`[legacy-realm-fixture] 拒绝操作非本轮 fixture 库 "${name}"`)
  }
}

function runSeedCli(input: { database: string; seedDir: string }): string {
  const repoRoot = findRepoRoot(process.cwd())
  const bin = path.join(repoRoot, 'tooling/scripts/bin/db-seed-pg.ts')
  const args = [
    bin,
    '--skip-app-keys',
    '--pg-db',
    input.database,
    '--env-file',
    envFile(),
    '--seed-dir',
    input.seedDir,
  ]

  const result: SpawnSyncReturns<string> = spawnSync(process.execPath, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 32 * 16 * 1024 * 1024,
  })
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `[legacy-realm-fixture] seed CLI 失败（exit=${String(result.status)}）\n` +
        `--- stdout ---\n${result.stdout ?? ''}\n--- stderr ---\n${result.stderr ?? ''}`,
    )
  }
  return result.stdout ?? ''
}

/**
 * 建一个 `<本轮集成库>_legacy_<tag>` 临时库，灌入 v0.4.2 真实 schema + 36 条旧迁移账本。
 * 只允许操作本轮 run 身份派生的 fixture 库，绝不会碰 dev 库 / 主集成库 / 其他 run。
 */
export async function createLegacyRealmDatabase(tag: string): Promise<LegacyRealmDatabase> {
  const identity = integrationRunIdentity()
  const databaseName = `${identity.databaseName}_legacy_${tag}`.toLowerCase()
  assertSafeFixtureDatabase(databaseName, identity.databaseName)
  const pgConnection = readLegacyFixtureEnv()

  const admin = createPgDataSource(pgConnection, 'postgres')
  await admin.initialize()
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(databaseName)} WITH (FORCE)`)
    await admin.query(`CREATE DATABASE ${quoteIdent(databaseName)}`)
  } finally {
    await admin.destroy()
  }

  const fixtureDb = createPgDataSource(pgConnection, databaseName)
  await fixtureDb.initialize()
  try {
    const schema = fs.readFileSync(path.join(FIXTURE_ROOT, 'schema.sql'), 'utf8')
    const ledger = fs.readFileSync(path.join(FIXTURE_ROOT, 'ledger.sql'), 'utf8')
    const policyData = fs.readFileSync(path.join(FIXTURE_ROOT, 'policy-data.sql'), 'utf8')
    await fixtureDb.query(schema)
    await fixtureDb.query(ledger)
    await fixtureDb.query(policyData)
  } finally {
    await fixtureDb.destroy()
  }

  return { databaseName, pg: pgConnection }
}

export async function dropLegacyRealmDatabase(fixture: LegacyRealmDatabase): Promise<void> {
  const identity = integrationRunIdentity()
  assertSafeFixtureDatabase(fixture.databaseName, identity.databaseName)
  const admin = createPgDataSource(fixture.pg, 'postgres')
  await admin.initialize()
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(fixture.databaseName)} WITH (FORCE)`)
  } finally {
    await admin.destroy()
  }
}

export function seedLegacyRealmFixture(database: string): string {
  return runSeedCli({ database, seedDir: path.join(FIXTURE_ROOT, 'seed') })
}

export function seedCurrentRealmFixture(database: string): string {
  const repoRoot = findRepoRoot(process.cwd())
  return runSeedCli({ database, seedDir: path.join(repoRoot, 'apps/server/db/seed') })
}

export function currentMigrationsGlob(): string[] {
  return [MIGRATIONS_GLOB]
}

export function legacyFixtureRoot(): string {
  return FIXTURE_ROOT
}
