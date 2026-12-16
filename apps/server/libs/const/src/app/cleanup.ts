import { getProcessEnv } from './env'

/**
 * Auth 清理任务的受控值真源：任务名、保留窗口默认值、dry-run 解析、Redis 指标记录形状。
 * 为什么在 const 而不是 config：auth / system / observability / cache 四层共用同一份口径。
 * 保留窗口 / dry-run 目标迁往 Policy Center `auth.cleanup.retention`；store 读腿落地前保留
 * `AUTH_*_RETENTION_DAYS` / `AUTH_CLEANUP_DRY_RUN` 为内部过渡 env，默认值仍是本文件常量。
 * // LINK: apps/docs/src/zh-CN/content/plans/backend-env-config-governance-plan.md
 */

/** 清理任务名（与 `@Cron` 方法名 / 锁键保持一致，进 Prometheus `job` 标签） */
export const WalnutAdminConstAppCleanupJob = {
  /** 过期 RT 物理回收（保留窗口） */
  PURGE_EXPIRED_RT: 'purgeExpiredRefreshTokens',
  /** 过期 RT 标撤销（批处理；沿用既有锁键名） */
  DELETE_EXPIRED_RT: 'deleteExpiredRefreshToken',
  /** Redis 孤儿会话清扫 */
  PURGE_ORPHAN_SESSIONS: 'purgeOrphanAuthSessions',
  /** legacy `session_id IS NULL` 只读报告 */
  REPORT_LEGACY_RT: 'reportLegacyRtRows',
  /** `sys_log_auth` 保留期 */
  PURGE_AUTH_LOGS: 'purgeAuthLogs',
  /** `auth_client_policy` 脏行只读体检 */
  AUDIT_CLIENT_POLICY: 'auditClientPolicyRows',
} as const

export type IWalnutAdminConstAppCleanupJob =
  (typeof WalnutAdminConstAppCleanupJob)[keyof typeof WalnutAdminConstAppCleanupJob]

/** 固定任务集合（指标 `job` 标签的白名单） */
export const AUTH_CLEANUP_JOB_LIST: readonly IWalnutAdminConstAppCleanupJob[] = Object.values(
  WalnutAdminConstAppCleanupJob,
)

/** 清理保留窗口 / dry-run 的默认值与下限（env 脏值一律回落默认值） */
export const WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS = {
  /** 过期 RT 物理保留天数（给「过期撤销 + 监控更新」留出至少一个 2 小时周期） */
  rtRetentionDays: 7,
  /** `sys_log_auth` 保留天数 */
  logRetentionDays: 180,
  /** 孤儿会话最小存活时间：小于 1 小时的会话视为「可能仍在登录补偿中」，不扫 */
  orphanMinAgeMs: 60 * 60 * 1000,
  /** 新增清理任务默认不 dry-run；上线首周由部署 env 打开 */
  dryRun: false,
} as const

export interface IWalnutAdminAuthCleanupConfig {
  rtRetentionDays: number
  logRetentionDays: number
  orphanMinAgeMs: number
  dryRun: boolean
}

function readIntegerAtLeast(value: string | undefined, fallback: number, minimum: number): number {
  const parsed = Number.parseInt((value ?? '').trim(), 10)
  if (!Number.isInteger(parsed) || parsed < minimum) {
    return fallback
  }
  return parsed
}

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  const normalized = (value ?? '').trim().toLowerCase()
  if (normalized === '1' || normalized === 'true') return true
  if (normalized === '0' || normalized === 'false') return false
  return fallback
}

/**
 * 解析清理任务配置（纯函数，测试可直接传 env）。
 * RT 保留 >=1 天（默认 7）；日志保留 >=30 天（默认 180）；dry-run 接受 1/true/0/false。
 */
export function resolveAuthCleanupConfig(
  env: Record<string, string | undefined> = getProcessEnv(),
): IWalnutAdminAuthCleanupConfig {
  return {
    rtRetentionDays: readIntegerAtLeast(
      env.AUTH_RT_RETENTION_DAYS,
      WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.rtRetentionDays,
      1,
    ),
    logRetentionDays: readIntegerAtLeast(
      env.AUTH_LOG_RETENTION_DAYS,
      WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.logRetentionDays,
      30,
    ),
    orphanMinAgeMs: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.orphanMinAgeMs,
    dryRun: readBoolean(env.AUTH_CLEANUP_DRY_RUN, WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.dryRun),
  }
}

/** 清理指标记录键前缀（裸键，不走 `WALNUT_CACHE_` 前缀） */
export const AUTH_CLEANUP_METRIC_KEY_PREFIX = 'AUTH:CLEANUP:'

/** 指标记录 TTL：30 天（运维排查 / 告警恢复窗口） */
export const AUTH_CLEANUP_METRIC_TTL_SECONDS = 30 * 24 * 60 * 60

/** 构建 `AUTH:CLEANUP:<job>` 键 */
export function buildAuthCleanupMetricKey(job: string): string {
  return `${AUTH_CLEANUP_METRIC_KEY_PREFIX}${job}`
}

/**
 * worker 侧每次任务结束写入 Redis 的记录；api 在 scrape 时读回并映射为 Gauge。
 * 数值单位：时间戳为毫秒（Prometheus 导出时再转秒）。
 */
export interface IAuthCleanupMetricRecord {
  lastRunAt: number | null
  lastSuccessAt: number | null
  lastDeleted: number
  lastDurationMs: number
  consecutiveFailures: number
  dryRun: boolean
}

/** 空记录（从未跑过 / 记录损坏 / Redis 读失败时的保守形态） */
export function createEmptyAuthCleanupMetricRecord(): IAuthCleanupMetricRecord {
  return {
    lastRunAt: null,
    lastSuccessAt: null,
    lastDeleted: 0,
    lastDurationMs: 0,
    consecutiveFailures: 0,
    dryRun: false,
  }
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

/**
 * 解析 Redis 中的记录（防脏）：非法 JSON / 字段类型不对 / 负数一律回落空记录。
 * `null` 输入返回 `null`（区分「没有记录」与「记录里是 0」）。
 */
export function parseAuthCleanupMetricRecord(
  raw: string | null | undefined,
): IAuthCleanupMetricRecord | null {
  if (raw === null || raw === undefined || raw === '') {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }

  const record = parsed as Record<string, unknown>
  const empty = createEmptyAuthCleanupMetricRecord()

  return {
    lastRunAt:
      typeof record.lastRunAt === 'number' && Number.isFinite(record.lastRunAt)
        ? record.lastRunAt
        : null,
    lastSuccessAt:
      typeof record.lastSuccessAt === 'number' && Number.isFinite(record.lastSuccessAt)
        ? record.lastSuccessAt
        : null,
    lastDeleted: asFiniteNumber(record.lastDeleted, empty.lastDeleted),
    lastDurationMs: asFiniteNumber(record.lastDurationMs, empty.lastDurationMs),
    consecutiveFailures: asFiniteNumber(record.consecutiveFailures, empty.consecutiveFailures),
    dryRun: record.dryRun === true,
  }
}
