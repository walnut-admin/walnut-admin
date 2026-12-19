import type { IPolicyRuntimeDecision, IPolicyRuntimeResolver } from './policy-runtime'

/**
 * Auth 清理任务的受控值真源：任务名、保留窗口默认值、dry-run 解析、Redis 指标记录形状。
 * 为什么在 const 而不是 config：auth / system / observability / cache 四层共用同一份口径。
 * 保留窗口 / dry-run 的唯一策略来源是 Policy Center `auth.cleanup.retention`；
 * 本文件的默认值 / 下限是 fail-closed 基准（读策略失败 / 非法值回落，不读任何 env）。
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

interface IAuthCleanupConfigBounds {
  min: number
  max: number
  fallback: number
}

const AUTH_CLEANUP_BOUNDS: Readonly<
  Record<'rtRetentionDays' | 'logRetentionDays' | 'orphanMinAgeMs', IAuthCleanupConfigBounds>
> = {
  rtRetentionDays: {
    min: 1,
    max: 3650,
    fallback: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.rtRetentionDays,
  },
  logRetentionDays: {
    min: 30,
    max: 3650,
    fallback: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.logRetentionDays,
  },
  orphanMinAgeMs: {
    min: 60_000,
    max: 604_800_000,
    fallback: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.orphanMinAgeMs,
  },
}

function readBoundedInteger(value: unknown, bounds: IAuthCleanupConfigBounds): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return bounds.fallback
  if (value < bounds.min || value > bounds.max) return bounds.fallback
  return value
}

/**
 * 归一清理任务配置（纯函数）：接受 Policy Center 提供的候选值；任何缺失 / 非整数 /
 * 越界值都回落代码默认（fail-closed，不静默放宽保留期）。dry-run 只接受布尔值。
 */
export function resolveAuthCleanupConfig(
  overrides?: Partial<IWalnutAdminAuthCleanupConfig> | null,
): IWalnutAdminAuthCleanupConfig {
  const input = overrides ?? {}
  return {
    rtRetentionDays: readBoundedInteger(input.rtRetentionDays, AUTH_CLEANUP_BOUNDS.rtRetentionDays),
    logRetentionDays: readBoundedInteger(
      input.logRetentionDays,
      AUTH_CLEANUP_BOUNDS.logRetentionDays,
    ),
    orphanMinAgeMs: readBoundedInteger(input.orphanMinAgeMs, AUTH_CLEANUP_BOUNDS.orphanMinAgeMs),
    dryRun:
      typeof input.dryRun === 'boolean' ? input.dryRun : WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.dryRun,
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

export type IAuthCleanupPolicyValue = Partial<IWalnutAdminAuthCleanupConfig>

export interface IAuthCleanupConfigResolution {
  config: IWalnutAdminAuthCleanupConfig
  decision: IPolicyRuntimeDecision<IAuthCleanupPolicyValue>
}

/**
 * 读取 Policy Center `auth.cleanup.retention` 并归一成生效清理配置：
 * - enforce：应用策略值（仍受 bounded 校验约束）；
 * - observe：记录 would_apply，实际使用 WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS；
 * - 读取失败 / 非法 / 未注入运行时：回落默认值（fail-closed，不读 env）。
 */
export async function resolveAuthCleanupConfigWithPolicy(
  runtime?: IPolicyRuntimeResolver,
): Promise<IAuthCleanupConfigResolution> {
  const baseline: IAuthCleanupPolicyValue = { ...WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS }
  if (runtime === undefined) {
    const decision: IPolicyRuntimeDecision<IAuthCleanupPolicyValue> = {
      key: 'auth.cleanup.retention',
      value: baseline,
      candidate: null,
      mode: 'enforce',
      configuredMode: 'enforce',
      expired: false,
      source: 'default',
      version: 0,
      readFailed: false,
      decision: 'default',
      reason: 'no_candidate_default',
      changed: false,
      note: null,
    }
    return { config: resolveAuthCleanupConfig(), decision }
  }

  const decision = await runtime.resolveRuntimePolicy<IAuthCleanupPolicyValue>(
    'auth.cleanup.retention',
    { baseline },
  )
  return {
    config: resolveAuthCleanupConfig(decision.value),
    decision,
  }
}
