import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2eAuthAdmissionMode } from './const'
import type { PgConnectionOptions } from './pg'
import type { RedisConnectionOptions, ServerE2eRedisLease } from './redis'
import type { ServerProcessHandle } from './server-process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { POLICY_FAMILY_BY_KEY } from '@walnut-server/auth'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstMigratedAppSettingKeys } from '@walnut-server/const/app/policy-setting'
import { createClient } from 'redis'
import {
  createServerE2eRunId,
  resolveServerE2eAuthAdmissionMode,
  SERVER_E2E_ADMIN_PASSWORD_ENV,
  SERVER_E2E_ADMIN_USER,
  SERVER_E2E_ADMIN_USER_ENV,
  SERVER_E2E_API_PREFIX_ENV,
  SERVER_E2E_API_VERSION_ENV,
  SERVER_E2E_AUTH_ADMISSION_MODE_ENV,
  SERVER_E2E_AUTH_ADMISSION_MODE_INPUT_ENV,
  SERVER_E2E_BASE_URL_ENV,
  SERVER_E2E_CACHE_PREFIX_ENV,
  SERVER_E2E_DATABASE_NAME_ENV,
  SERVER_E2E_DESKTOP_SUMMARY_PUBLIC_KEY_ENV,
  SERVER_E2E_DEV_DATABASE_NAME_ENV,
  SERVER_E2E_METRICS_TOKEN,
  SERVER_E2E_OPAQUE_SERVER_ENV,
  SERVER_E2E_REDIS_DB_ENV,
  SERVER_E2E_RUN_ID_ENV,
  SERVER_E2E_SERVER_PID_ENV,
  SERVER_E2E_STARTUP_LOG_ENV,
  serverE2eCachePrefixOf,
  serverE2eDatabaseNameOf,
  serverE2eIdentity,
} from './const'
import { buildServerChildEnv, collectSecretValues, readServerEnvFile, requireEnvValue } from './env'
import { assertServerDistFresh } from './freshness'
import {
  assertAppRoleConnection,
  cleanupOrphanServerE2eDatabases,
  createPgDatabaseClient,
  createServerE2eDatabase,
  dropServerE2eDatabase,
  findRepoRoot,
  runServerE2eMigrations,
  seedServerE2eDatabase,
} from './pg'
import {
  acquireServerE2eRedis,
  cleanupServerE2eRedis,
  closeServerE2eRedisLease,
  countDevRedisKeys,
} from './redis'
import { assertServerE2eSuiteEnv, readServerE2eExpectedMode } from './sentinels'
import {
  allocateFreePort,
  resolveServerRoot,
  serverLogSummary,
  startServerProcess,
} from './server-process'

/**
 * `setupServerE2E` / `teardownServerE2E`：一轮真实进程 e2e 的完整生命周期。
 * setup：判 dist 新鲜度 → 读 env → 租 Redis 逻辑库 → 回收孤儿库 / 建库 / 迁移 / seed
 * （含 admin 口令身份）→ 运行时角色连通性预检 → 启动 `dist/apps/api/src/main.js`
 * → 等 `/health/ready` 200 → 身份写回 `process.env`。teardown：停进程 → 清 Redis 本 run 键
 * → drop 本轮库（防呆断言）→ 释放租约 → 断言 DB 0 无本 run 键；任一步失败都抛错判红。
 */

export interface ServerE2EState {
  runId: string
  databaseName: string
  baseUrl: string
  port: number
  socketPort: number
  redisDbIndex: number
  cachePrefix: string
  adminUserName: string
  adminPassword: string
  devDatabaseName: string
  apiPrefix: string
  apiVersion: string
  opaqueServerIdentifier: string
  /** 子进程实际生效的 `AUTH_ADMISSION_MODE`（observe / entry / all / default-deny） */
  authAdmissionMode: ServerE2eAuthAdmissionMode
  serverPid: number | undefined
  pg: PgConnectionOptions
  redis: RedisConnectionOptions
  /** globalSetup 进程内的句柄；worker 用 createHarness* 自建 */
  pgClient: Client
  redisClient: RedisClientType
  /** globalSetup 内部持有，teardown 用；worker 不要读取 */
  processHandle?: ServerProcessHandle
  redisLease?: ServerE2eRedisLease
}

interface PartialState {
  runId: string
  databaseName: string
  cachePrefix: string
  devDatabaseName: string
  adminUserName: string
  adminPassword: string
  pg: PgConnectionOptions
  redis: RedisConnectionOptions
  redisLease?: ServerE2eRedisLease
  databaseCreated: boolean
  processHandle?: ServerProcessHandle
}

export interface SetupServerE2EOptions {
  serverRoot?: string
  readyTimeoutMs?: number
  verbose?: boolean
}

function log(message: string): void {
  process.stdout.write(`[server-e2e] ${message}\n`)
}

/**
 * 夹具预热 APP:SETTING（模拟 worker bootstrap 的 `extractAppSettingIntoCache`）：
 * 新库 `sys_policy_value` / `app_setting` 均空，迁移键有效值即 Policy Center descriptor
 * 默认值；按 `AppTechCacheService` 的 `{ v, ttl, start, t }` 包装写本轮隔离 Redis 键。
 */
async function warmServerE2eAppSettings(
  client: RedisClientType,
  cachePrefix: string,
): Promise<void> {
  const projection: Record<string, string> = {}
  for (const key of WalnutAdminConstMigratedAppSettingKeys) {
    const family = POLICY_FAMILY_BY_KEY.get(key)
    projection[key] = JSON.stringify(family?.descriptor.defaultValue ?? null)
  }
  const cacheKey = `${cachePrefix}_${WalnutAdminConstAppCacheKeys.APP_SETTING}`
  const payload = JSON.stringify({
    v: projection,
    ttl: 0,
    start: Date.now(),
    t: WalnutAdminConstAppCacheType.BUILT_IN,
  })
  await client.set(cacheKey, payload)
}

function buildPgOptions(values: Record<string, string>): PgConnectionOptions {
  return {
    host: requireEnvValue(values, 'DATABASE_PG_HOST'),
    port: Number.parseInt(requireEnvValue(values, 'DATABASE_PG_PORT'), 10),
    user: requireEnvValue(values, 'DATABASE_PG_USER'),
    pass: requireEnvValue(values, 'DATABASE_PG_PASS'),
  }
}

function buildAppRoleOptions(values: Record<string, string>): PgConnectionOptions {
  return {
    host: requireEnvValue(values, 'DATABASE_PG_HOST'),
    port: Number.parseInt(requireEnvValue(values, 'DATABASE_PG_PORT'), 10),
    user: requireEnvValue(values, 'DATABASE_PG_APP_USER'),
    pass: requireEnvValue(values, 'DATABASE_PG_APP_PASS'),
  }
}

function buildRedisOptions(values: Record<string, string>): RedisConnectionOptions {
  return {
    host: requireEnvValue(values, 'APP_REDIS_HOST'),
    port: Number.parseInt(requireEnvValue(values, 'APP_REDIS_PORT'), 10),
    pass: requireEnvValue(values, 'APP_REDIS_PASS'),
  }
}

/** 失败路径的清理：尽力而为，不掩盖原始错误 */
async function cleanupPartialState(state: PartialState, cause: unknown): Promise<never> {
  const failures: string[] = []

  if (state.processHandle !== undefined) {
    try {
      await state.processHandle.stop()
    } catch (error) {
      failures.push(`停止子进程失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (state.redisLease !== undefined) {
    try {
      if (state.databaseCreated) {
        // 子进程可能已写入 Redis；按 run 前缀收口
        await cleanupServerE2eRedis({
          runId: state.runId,
          client: state.redisLease.client,
          redis: state.redis,
          devDbSizeBefore: state.redisLease.devDbSizeBefore,
        })
      }
    } catch (error) {
      failures.push(`清理 Redis 失败：${error instanceof Error ? error.message : String(error)}`)
    }

    try {
      await closeServerE2eRedisLease(state.redisLease)
    } catch (error) {
      failures.push(
        `释放 Redis 租约失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  if (state.databaseCreated) {
    try {
      await dropServerE2eDatabase(state.pg, state.databaseName, state.runId, state.devDatabaseName)
    } catch (error) {
      failures.push(`drop 测试库失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const suffix = failures.length === 0 ? '' : `\n清理阶段另有失败：\n- ${failures.join('\n- ')}`

  throw cause instanceof Error
    ? new Error(`${cause.message}${suffix}`, { cause })
    : new Error(`${String(cause)}${suffix}`)
}

export async function setupServerE2E(options: SetupServerE2EOptions = {}): Promise<ServerE2EState> {
  const serverRoot = options.serverRoot ?? resolveServerRoot()
  // 在碰 PG/Redis 之前先判 dist：产物过期时整轮直接 fail，不浪费一次建库 + 迁移 + seed，
  // 也不会因为「准备到一半才发现」留下需要回收的库。
  assertServerDistFresh({ serverRoot })

  const envFile = readServerEnvFile(serverRoot)
  const values = envFile.values

  const runId = createServerE2eRunId()
  const databaseName = serverE2eDatabaseNameOf(runId)
  const cachePrefix = serverE2eCachePrefixOf(runId)
  const devDatabaseName = requireEnvValue(values, 'DATABASE_PG_NAME')
  const adminUserName = SERVER_E2E_ADMIN_USER
  const adminPassword = `Se2e-${randomBytes(12).toString('hex')}`
  const authAdmissionMode = resolveServerE2eAuthAdmissionMode(
    process.env[SERVER_E2E_AUTH_ADMISSION_MODE_INPUT_ENV],
  )

  // 专用 run 的两半必须成对注入：只写 EXPECT_MODE 而漏了真实模式，专用 spec 会整组
  // skipIf 成「0 个用例、全绿」。这里在创建任何资源之前先 fail-fast。
  const expectedMode = readServerE2eExpectedMode()
  if (expectedMode !== null && expectedMode !== authAdmissionMode) {
    throw new Error(
      `[server-e2e] 专用 run 期望 AUTH_ADMISSION_MODE=${expectedMode}，` +
        `但本轮解析出的实际模式是 ${authAdmissionMode}。` +
        `检查脚本是否同时注入了 SERVER_E2E_EXPECT_MODE 与 ` +
        `${SERVER_E2E_AUTH_ADMISSION_MODE_INPUT_ENV}；不允许整组 skip 冒充绿。`,
    )
  }
  // 专用套件的配套开关同理：在创建资源前 fail，而不是让 it.skipIf / describe.skipIf 静默跳过。
  assertServerE2eSuiteEnv()

  /**
   * 桌面一键登录的摘要签名密钥：每轮临时生成 Ed25519（PKCS#8 DER → base64url），
   * 只注入本轮子进程 env；私钥不落盘、不打日志、不回传 worker，公钥写回 process.env
   * 供 spec 验签。已有 env-local 值一律覆盖，避免环境里的旧 key 让断言不可复现。
   */
  const desktopSummaryKeyPair = generateKeyPairSync('ed25519')
  const desktopSummaryPrivateKey = desktopSummaryKeyPair.privateKey
    .export({ format: 'der', type: 'pkcs8' })
    .toString('base64url')
  const desktopSummaryPublicKey = (
    desktopSummaryKeyPair.publicKey.export({ format: 'jwk' }) as { x?: string }
  ).x

  if (typeof desktopSummaryPublicKey !== 'string' || desktopSummaryPublicKey === '') {
    throw new Error('[server-e2e] 生成摘要签名公钥失败（Ed25519 JWK 缺少 x）')
  }

  const pg = buildPgOptions(values)
  const appPg = buildAppRoleOptions(values)
  const redis = buildRedisOptions(values)

  const partial: PartialState = {
    runId,
    databaseName,
    cachePrefix,
    devDatabaseName,
    adminUserName,
    adminPassword,
    pg,
    redis,
    databaseCreated: false,
  }

  const secretValues = collectSecretValues(values, [adminPassword, desktopSummaryPrivateKey])
  const repoRoot = findRepoRoot(serverRoot)
  const serverEntryHint = 'dist/apps/api/src/main.js'

  log(
    `run 开始：runId=${runId}，PG 库 "${databaseName}"，Redis 逻辑库待租，` +
      `AUTH_ADMISSION_MODE=${authAdmissionMode}，入口 apps/server/${serverEntryHint}`,
  )

  try {
    partial.redisLease = await acquireServerE2eRedis(pg, redis)
    log(
      `Redis 逻辑库 DB ${partial.redisLease.index}（PG advisory lock 租约），` +
        `键前缀 "${cachePrefix}"；DB 0 当前 ${partial.redisLease.devDbSizeBefore} 键（只读探针）`,
    )

    await cleanupOrphanServerE2eDatabases(pg, databaseName)
    await createServerE2eDatabase(pg, databaseName)
    partial.databaseCreated = true
    log(`已创建测试库 "${databaseName}"`)

    await runServerE2eMigrations(pg, databaseName, serverRoot)
    log('迁移完成')

    const seed = seedServerE2eDatabase({
      repoRoot,
      serverRoot,
      envFile: envFile.path,
      database: databaseName,
      adminUserName,
      adminPassword,
      secretValues,
    })
    log(
      `seed 完成 ${seed.seedMs}ms：${Object.entries(seed.upserted)
        .map(([name, count]) => `${name}=${count}`)
        .join(' ')}；admin 口令身份已通过 OPAQUE 握手自验`,
    )

    await assertAppRoleConnection(appPg, databaseName)
    log('运行时角色 walnut_app 连通性预检通过')

    const port = await allocateFreePort()
    const socketPort = await allocateFreePort()
    const baseUrl = `http://127.0.0.1:${port}`

    const env = buildServerChildEnv({
      values,
      databaseName,
      port,
      socketPort,
      redisDbIndex: partial.redisLease.index,
      cachePrefix,
      // 准入模式显式注入（observe 也显式写，避免 env-local 里的同名值影响测试口径）
      extra: {
        AUTH_ADMISSION_MODE: authAdmissionMode,
        // 本轮临时摘要私钥（只进子进程 env；不落盘 / 不打日志，公钥供 spec 验签）
        DESKTOP_SUMMARY_PRIVATE_KEY: desktopSummaryPrivateKey,
        // K3.5 抽样：只开本轮子进程的只读指标面（Bearer 保护；token 不落日志）
        METRICS_ENABLED: 'true',
        METRICS_TOKEN: SERVER_E2E_METRICS_TOKEN,
      },
      base: process.env,
    })

    partial.processHandle = startServerProcess({
      serverRoot,
      env,
      baseUrl,
      secretValues,
      verbose: options.verbose,
      readyTimeoutMs: options.readyTimeoutMs,
    })

    try {
      await partial.processHandle.waitForReady()
    } catch (error) {
      const summary = serverLogSummary(partial.processHandle, secretValues)
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n` +
          `--- server 输出摘要（已脱敏）---\n${summary}`,
        { cause: error },
      )
    }

    // AU-25：新库首启日志快照（ready 时点，含 onModuleInit / onApplicationBootstrap 输出），
    // 供 server-e2e 回归断言启动期无 settings 缓存缺失告警 / undefined JSON.parse 错误。
    const startupLogPath = startupLogPathOf(runId)
    writeFileSync(startupLogPath, partial.processHandle.logs.tail(), 'utf8')

    // 子进程以 WORKER_STANDALONE + bootstrap off 启动（模拟 worker 未起的最坏启动态），
    // 但新 fail-closed 默认值要求 APP:SETTING 投影必须在首个请求前就位。快照采集之后
    // 由夹具按 worker bootstrap 同口径预热默认投影（仅本轮隔离 Redis 前缀）。
    await warmServerE2eAppSettings(partial.redisLease.client, cachePrefix)

    const pgClient = createPgDatabaseClient(pg, databaseName)
    await pgClient.connect()

    const state: ServerE2EState = {
      runId,
      databaseName,
      baseUrl,
      port,
      socketPort,
      redisDbIndex: partial.redisLease.index,
      cachePrefix,
      adminUserName,
      adminPassword,
      devDatabaseName,
      apiPrefix: requireEnvValue(values, 'APP_API_PREFIX'),
      apiVersion: requireEnvValue(values, 'APP_API_VERSION'),
      opaqueServerIdentifier: requireEnvValue(values, 'APP_NAME'),
      authAdmissionMode,
      serverPid: partial.processHandle.child.pid,
      pg,
      redis,
      pgClient,
      redisClient: partial.redisLease.client,
      processHandle: partial.processHandle,
      redisLease: partial.redisLease,
    }

    // 身份写回 process.env：vitest worker 继承同一套值（只含非敏感身份 + 本轮随机口令）
    process.env[SERVER_E2E_RUN_ID_ENV] = state.runId
    process.env[SERVER_E2E_DATABASE_NAME_ENV] = state.databaseName
    process.env[SERVER_E2E_BASE_URL_ENV] = state.baseUrl
    process.env[SERVER_E2E_REDIS_DB_ENV] = String(state.redisDbIndex)
    process.env[SERVER_E2E_CACHE_PREFIX_ENV] = state.cachePrefix
    process.env[SERVER_E2E_ADMIN_USER_ENV] = state.adminUserName
    process.env[SERVER_E2E_ADMIN_PASSWORD_ENV] = state.adminPassword
    process.env[SERVER_E2E_DEV_DATABASE_NAME_ENV] = state.devDatabaseName
    process.env[SERVER_E2E_API_PREFIX_ENV] = state.apiPrefix
    process.env[SERVER_E2E_API_VERSION_ENV] = state.apiVersion
    process.env[SERVER_E2E_OPAQUE_SERVER_ENV] = state.opaqueServerIdentifier
    process.env[SERVER_E2E_AUTH_ADMISSION_MODE_ENV] = state.authAdmissionMode
    process.env[SERVER_E2E_DESKTOP_SUMMARY_PUBLIC_KEY_ENV] = desktopSummaryPublicKey
    process.env[SERVER_E2E_SERVER_PID_ENV] = String(state.serverPid ?? '')
    process.env[SERVER_E2E_STARTUP_LOG_ENV] = startupLogPath

    log(
      `就绪：${baseUrl}（pid ${String(state.serverPid)}，socket 端口 ${socketPort}）；` +
        `health/ready 已确认 PG + Redis up`,
    )

    return state
  } catch (error) {
    log(`准备失败：${error instanceof Error ? error.message : String(error)}`)
    return cleanupPartialState(partial, error)
  }
}

function startupLogPathOf(runId: string): string {
  return join(tmpdir(), `walnut-server-e2e-startup-${runId}.log`)
}

/** 读取 globalSetup 在 ready 时点落下的新库首启日志快照（仅 server-e2e worker 用） */
export function readServerE2eStartupLog(): string {
  const path = process.env[SERVER_E2E_STARTUP_LOG_ENV]
  if (path === undefined || path === '') {
    throw new Error(
      `[server-e2e] 缺少 ${SERVER_E2E_STARTUP_LOG_ENV}：请通过 globalSetup 跑 server-e2e 套件`,
    )
  }
  return readFileSync(path, 'utf8')
}

function clearIdentityEnv(): void {
  for (const key of [
    SERVER_E2E_RUN_ID_ENV,
    SERVER_E2E_DATABASE_NAME_ENV,
    SERVER_E2E_BASE_URL_ENV,
    SERVER_E2E_REDIS_DB_ENV,
    SERVER_E2E_CACHE_PREFIX_ENV,
    SERVER_E2E_ADMIN_USER_ENV,
    SERVER_E2E_ADMIN_PASSWORD_ENV,
    SERVER_E2E_DEV_DATABASE_NAME_ENV,
    SERVER_E2E_API_PREFIX_ENV,
    SERVER_E2E_API_VERSION_ENV,
    SERVER_E2E_OPAQUE_SERVER_ENV,
    SERVER_E2E_AUTH_ADMISSION_MODE_ENV,
    SERVER_E2E_DESKTOP_SUMMARY_PUBLIC_KEY_ENV,
    SERVER_E2E_SERVER_PID_ENV,
    SERVER_E2E_STARTUP_LOG_ENV,
  ]) {
    Reflect.deleteProperty(process.env, key)
  }
}

/**
 * teardown：停进程 → 清 Redis → drop 库 → 释放租约 → 断言 DB 0 无残留。
 * 每步都单独收集错误，最后统一抛 —— 一个失败不会掩盖后面的清理结果。
 */
export async function teardownServerE2E(state: ServerE2EState): Promise<void> {
  const failures: string[] = []
  const devDbSizeBefore = state.redisLease?.devDbSizeBefore ?? -1

  // 先停子进程：让它停止写 Redis / PG，再收口
  if (state.processHandle !== undefined) {
    try {
      const exit = await state.processHandle.stop()
      log(`server 子进程已停止（code=${String(exit.code)}, signal=${String(exit.signal)}）`)
    } catch (error) {
      failures.push(`停止子进程失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  try {
    await state.pgClient.end()
  } catch (error) {
    failures.push(`关闭 PG 句柄失败：${error instanceof Error ? error.message : String(error)}`)
  }

  try {
    const result = await cleanupServerE2eRedis({
      runId: state.runId,
      client: state.redisClient,
      redis: state.redis,
      devDbSizeBefore,
    })
    log(
      `Redis 收口：删除本 run 键 ${result.deleted} 个，残留 ${result.remaining} 个；` +
        `DB 0 ${result.devDbSizeBefore} → ${result.devDbSizeAfter} 键，本 run 键 ${result.devRunKeys} 个（未执行 FLUSHDB/FLUSHALL）`,
    )
  } catch (error) {
    failures.push(`清理 Redis 失败：${error instanceof Error ? error.message : String(error)}`)
  }

  try {
    await dropServerE2eDatabase(state.pg, state.databaseName, state.runId, state.devDatabaseName)
    log(`已 drop 本轮测试库 "${state.databaseName}"（防呆断言通过）`)
  } catch (error) {
    failures.push(`drop 测试库失败：${error instanceof Error ? error.message : String(error)}`)
  }

  await closeServerE2eRedisLease(state.redisLease)

  rmSync(startupLogPathOf(state.runId), { force: true })
  clearIdentityEnv()

  if (failures.length > 0) {
    throw new Error(
      `[server-e2e] teardown 失败（${failures.length} 项）：\n- ${failures.join('\n- ')}`,
    )
  }

  log('teardown 完成：测试库已删除、Redis 本 run 键已清零、DB 0 无本 run 键')
}

/**
 * worker 侧的句柄工厂：globalSetup 的句柄不跨进程，spec 需要自己连。
 * 凭据从 env-local 重新读（DB 名 / Redis index 从环境身份取）。
 */
export async function createHarnessPgClient(): Promise<Client> {
  const identity = serverE2eIdentity()
  const envFile = readServerEnvFile(resolveServerRoot())
  const client = createPgDatabaseClient(
    {
      host: requireEnvValue(envFile.values, 'DATABASE_PG_HOST'),
      port: Number.parseInt(requireEnvValue(envFile.values, 'DATABASE_PG_PORT'), 10),
      user: requireEnvValue(envFile.values, 'DATABASE_PG_USER'),
      pass: requireEnvValue(envFile.values, 'DATABASE_PG_PASS'),
    },
    identity.databaseName,
  )
  await client.connect()
  return client
}

export async function createHarnessRedisClient(): Promise<RedisClientType> {
  const identity = serverE2eIdentity()
  const envFile = readServerEnvFile(resolveServerRoot())
  const client = createClient({
    socket: {
      host: requireEnvValue(envFile.values, 'APP_REDIS_HOST'),
      port: Number.parseInt(requireEnvValue(envFile.values, 'APP_REDIS_PORT'), 10),
    },
    password: requireEnvValue(envFile.values, 'APP_REDIS_PASS'),
    database: identity.redisDbIndex,
  }) as RedisClientType
  client.on('error', () => undefined)
  await client.connect()
  return client
}

/** 只读探针：dev 缓存（DB 0）里本 run 键的数量 —— spec 收尾断言必须为 0 */
export async function countDevDbRunKeys(runId: string): Promise<number> {
  const envFile = readServerEnvFile(resolveServerRoot())
  return countDevRedisKeys(
    {
      host: requireEnvValue(envFile.values, 'APP_REDIS_HOST'),
      port: Number.parseInt(requireEnvValue(envFile.values, 'APP_REDIS_PORT'), 10),
      pass: requireEnvValue(envFile.values, 'APP_REDIS_PASS'),
    },
    runId,
  )
}
