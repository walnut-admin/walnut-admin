import { randomBytes } from 'node:crypto'
import process from 'node:process'

/**
 * 真实 server e2e（外部进程 + 真实 HTTP）的 run 身份常量。
 *
 * 与 in-process integration 的分工：`test:integration` 在进程内装 AppModule（supertest，
 * 快、用于矩阵）；本套起独立 Node 子进程跑 dist 产物（真实 TCP/HTTP、启动配置与健康探针）。
 * 库名前缀刻意不同（`walnut_admin_it_*` / `walnut_admin_e2e_*`），Redis 复用集成套的逻辑库
 * 租约（1~15），因此两套同时跑也不会落到同一个逻辑库。
 */

/** PG 库名前缀 —— 孤儿扫描与 teardown 防呆的唯一判据 */
export const SERVER_E2E_DB_PREFIX = 'walnut_admin_e2e_'

/** run 内 Redis 键前缀基串（与生产 `WALNUT_CACHE_`、集成 `WALNUT_CACHE_IT_` 区分） */
export const SERVER_E2E_CACHE_PREFIX_BASE = 'WALNUT_CACHE_SE2E_'

/** 孤儿库回收阈值：超过 6 小时且无活动连接才 drop */
export const SERVER_E2E_ORPHAN_MIN_AGE_MS = 6 * 60 * 60 * 1000

/** 孤儿库回收锁（与集成套的 730942002 不同，避免互相等待；都只保护扫描 + drop 这段） */
export const SERVER_E2E_ORPHAN_GC_LOCK_KEY = 730_942_300

/** run 身份在进程间的传递键（globalSetup 写、worker 只读） */
export const SERVER_E2E_RUN_ID_ENV = 'WALNUT_SE2E_RUN_ID'
export const SERVER_E2E_DATABASE_NAME_ENV = 'WALNUT_SE2E_DATABASE_NAME'
export const SERVER_E2E_BASE_URL_ENV = 'WALNUT_SE2E_BASE_URL'
export const SERVER_E2E_REDIS_DB_ENV = 'WALNUT_SE2E_REDIS_DB'
export const SERVER_E2E_CACHE_PREFIX_ENV = 'WALNUT_SE2E_CACHE_PREFIX'
export const SERVER_E2E_ADMIN_USER_ENV = 'WALNUT_SE2E_ADMIN_USER'
export const SERVER_E2E_ADMIN_PASSWORD_ENV = 'WALNUT_SE2E_ADMIN_PASSWORD'
export const SERVER_E2E_DEV_DATABASE_NAME_ENV = 'WALNUT_SE2E_DEV_DATABASE_NAME'
export const SERVER_E2E_API_PREFIX_ENV = 'WALNUT_SE2E_API_PREFIX'
export const SERVER_E2E_API_VERSION_ENV = 'WALNUT_SE2E_API_VERSION'
export const SERVER_E2E_OPAQUE_SERVER_ENV = 'WALNUT_SE2E_OPAQUE_SERVER'
export const SERVER_E2E_SERVER_PID_ENV = 'WALNUT_SE2E_SERVER_PID'
/** 子进程实际生效的准入模式（spec 读；observe / entry / all / default-deny） */
export const SERVER_E2E_AUTH_ADMISSION_MODE_ENV = 'WALNUT_SE2E_AUTH_ADMISSION_MODE'
/** 子进程实际生效的义务决策模式（K3；legacy / policy） */
export const SERVER_E2E_AUTH_ADMISSION_OBLIGATIONS_ENV = 'WALNUT_SE2E_AUTH_ADMISSION_OBLIGATIONS'

/** setup 从外部读取的模式开关（`test:server:e2e:entry` 由 cross-env 注入） */
export const SERVER_E2E_AUTH_ADMISSION_MODE_INPUT_ENV = 'SERVER_E2E_AUTH_ADMISSION_MODE'
/** setup 从外部读取的义务模式开关（`test:server:e2e:policy` 由 cross-env 注入） */
export const SERVER_E2E_AUTH_ADMISSION_OBLIGATIONS_INPUT_ENV =
  'SERVER_E2E_AUTH_ADMISSION_OBLIGATIONS'

/**
 * 本轮子进程的 metrics Bearer token（K3.5 抽样 observe 用）。
 * 只存在于测试进程与子进程 env：>= 32 字符满足挂载下限，不是生产凭据，也不写日志。
 */
export const SERVER_E2E_METRICS_TOKEN = 'server-e2e-metrics-token-0123456789abcdef'

export type ServerE2eAuthAdmissionMode = 'observe' | 'entry' | 'all' | 'default-deny'
export type ServerE2eAuthAdmissionObligations = 'legacy' | 'policy'

/**
 * 解析本套允许注入的准入模式。接受 observe / entry / all / default-deny：
 * all 是 K4 的全量 enforce（`test:server:e2e:all`）；default-deny 是 K5 的运行期
 * 缺元数据 40122（`test:server:e2e:default-deny`）。
 * 未设置 / 空串 = observe（服务端默认，不显式写 `AUTH_ADMISSION_MODE` 也等价）。
 */
export function resolveServerE2eAuthAdmissionMode(
  raw: string | undefined,
): ServerE2eAuthAdmissionMode {
  if (raw === undefined || raw.trim() === '') {
    return 'observe'
  }

  const mode = raw.trim().toLowerCase()
  if (mode === 'observe' || mode === 'entry' || mode === 'all' || mode === 'default-deny') {
    return mode
  }

  throw new Error(
    `[server-e2e] ${SERVER_E2E_AUTH_ADMISSION_MODE_INPUT_ENV}="${raw}" 非法：` +
      '本套只接受 observe / entry / all / default-deny',
  )
}

/**
 * 解析义务决策模式（K3）。只接受 legacy / policy；未设置 / 空串 = legacy
 * （与生产默认一致，不显式写 `AUTH_ADMISSION_OBLIGATIONS` 也等价）。
 */
export function resolveServerE2eAuthAdmissionObligations(
  raw: string | undefined,
): ServerE2eAuthAdmissionObligations {
  if (raw === undefined || raw.trim() === '') {
    return 'legacy'
  }

  const mode = raw.trim().toLowerCase()
  if (mode === 'legacy' || mode === 'policy') {
    return mode
  }

  throw new Error(
    `[server-e2e] ${SERVER_E2E_AUTH_ADMISSION_OBLIGATIONS_INPUT_ENV}="${raw}" 非法：` +
      '本套只接受 legacy / policy',
  )
}

/** 默认等待 health/ready 的上限（首次启动含 Nest 全量装配；慢机器留足） */
export const SERVER_E2E_READY_TIMEOUT_MS = 120_000

/** 停止子进程的优雅窗口；超时后强制 kill */
export const SERVER_E2E_SHUTDOWN_TIMEOUT_MS = 15_000

/** 子进程日志环缓冲上限（只保留尾部，失败时打印摘要） */
export const SERVER_E2E_LOG_TAIL_BYTES = 64 * 1024

/** 测试账号（seed 里的演示账号；口令由本 run 随机生成并写入 sys_user_identity） */
export const SERVER_E2E_ADMIN_USER = 'admin'

/**
 * 生成 run 身份：`<UTC 14 位时间戳>_<pid>_<8 位随机 hex>`。
 *
 * 时间戳在最前，孤儿回收可以在进程已退出时只凭库名判断年龄。
 */
export function createServerE2eRunId(now = new Date()): string {
  const timestamp = now
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14)

  return `${timestamp}_${process.pid}_${randomBytes(4).toString('hex')}`
}

/** run id → PG 库名（长度 ≤ 63，PG 标识符上限） */
export function serverE2eDatabaseNameOf(runId: string): string {
  const databaseName = `${SERVER_E2E_DB_PREFIX}${runId}`.toLowerCase()

  if (databaseName.length > 63) {
    throw new Error(`[server-e2e] 测试库名超过 PG 63 字符上限：${databaseName}`)
  }

  return databaseName
}

/** run id → Redis 键前缀（`WALNUT_CACHE_SE2E_<runId>`） */
export function serverE2eCachePrefixOf(runId: string): string {
  return `${SERVER_E2E_CACHE_PREFIX_BASE}${runId}`
}

/**
 * 从库名解析 run 时间戳（毫秒）；不是本套命名时返回 null。
 * 孤儿回收只看时间戳 —— 库名存在即代表「这一轮曾经启动过」。
 */
export function parseServerE2eRunTimestamp(databaseName: string): number | null {
  if (!databaseName.startsWith(SERVER_E2E_DB_PREFIX)) {
    return null
  }

  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_/.exec(
    databaseName.slice(SERVER_E2E_DB_PREFIX.length),
  )
  if (match === null) {
    return null
  }

  const [, yyyy, mm, dd, hh, mi, ss] = match
  return Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss))
}

export interface ServerE2EIdentity {
  runId: string
  databaseName: string
  cachePrefix: string
  baseUrl: string
  redisDbIndex: number
  adminUserName: string
  adminPassword: string
  devDatabaseName: string
  apiPrefix: string
  apiVersion: string
  opaqueServerIdentifier: string
  /** 子进程实际生效的 `AUTH_ADMISSION_MODE`（observe / entry / all / default-deny） */
  authAdmissionMode: ServerE2eAuthAdmissionMode
  /** 子进程实际生效的 `AUTH_ADMISSION_OBLIGATIONS`（K3：legacy / policy） */
  authAdmissionObligations: ServerE2eAuthAdmissionObligations
}

/**
 * 读取本轮身份（globalSetup 已写入 `process.env`）。worker 缺失即抛 ——
 * 宁可整轮失败，也不允许任何进程「猜一个库名」连到 dev 库。
 */
export function serverE2eIdentity(): ServerE2EIdentity {
  const read = (key: string): string => {
    const value = process.env[key]
    if (value === undefined || value === '') {
      throw new Error(
        `[server-e2e] 缺少 ${key}：该值由 vitest globalSetup 写入，` +
          '请通过 `pnpm --filter @walnut/server test:server:e2e` 运行，不要直接跑 spec。',
      )
    }
    return value
  }

  const databaseName = read(SERVER_E2E_DATABASE_NAME_ENV)
  if (!databaseName.startsWith(SERVER_E2E_DB_PREFIX)) {
    throw new Error(
      `[server-e2e] 拒绝使用非测试库名 "${databaseName}"（必须是 ${SERVER_E2E_DB_PREFIX}*）`,
    )
  }

  return {
    runId: read(SERVER_E2E_RUN_ID_ENV),
    databaseName,
    cachePrefix: read(SERVER_E2E_CACHE_PREFIX_ENV),
    baseUrl: read(SERVER_E2E_BASE_URL_ENV),
    redisDbIndex: Number.parseInt(read(SERVER_E2E_REDIS_DB_ENV), 10),
    adminUserName: read(SERVER_E2E_ADMIN_USER_ENV),
    adminPassword: read(SERVER_E2E_ADMIN_PASSWORD_ENV),
    devDatabaseName: read(SERVER_E2E_DEV_DATABASE_NAME_ENV),
    apiPrefix: read(SERVER_E2E_API_PREFIX_ENV),
    apiVersion: read(SERVER_E2E_API_VERSION_ENV),
    opaqueServerIdentifier: read(SERVER_E2E_OPAQUE_SERVER_ENV),
    authAdmissionMode: resolveServerE2eAuthAdmissionMode(
      process.env[SERVER_E2E_AUTH_ADMISSION_MODE_ENV],
    ),
    authAdmissionObligations: resolveServerE2eAuthAdmissionObligations(
      process.env[SERVER_E2E_AUTH_ADMISSION_OBLIGATIONS_ENV],
    ),
  }
}
