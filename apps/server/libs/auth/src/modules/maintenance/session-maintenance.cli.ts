import type {
  ISessionMaintenanceApplyResult,
  ISessionMaintenanceReport,
  ISessionMaintenanceRow,
  ISessionMaintenanceStats,
  ISessionMaintenanceTarget,
} from './session-maintenance.dto'
import { normalizeMaintenanceUserId } from './session-maintenance.basic.repository'

/**
 * 存量清理 CLI 的纯参数解析与输出格式化。
 * 与入口分离是为了让单测不 bootstrap AppModule；输出只序列化白名单字段，
 * `--stats` 打 `[AuthMetrics] active_sessions`，默认 dry-run。
 */

export type SessionMaintenanceCliMode = 'preview' | 'apply' | 'stats'

export interface ISessionMaintenanceCliOptions {
  mode: SessionMaintenanceCliMode
  json: boolean
  help: boolean
  /** --apply 的显式确认（缺省 dry-run；破坏性操作没有隐式确认） */
  yes: boolean
  /** 已归一为 32 位小写 hex（无连字符） */
  userId?: string
  deviceId?: string
  /** --apply 的目标库断言 */
  expectDb?: string
  expectHost?: string
}

export const SESSION_MAINTENANCE_USAGE = [
  '本地: pnpm -C apps/server auth:sessions:maintenance:dev [--dry-run | --apply --yes | --stats] [--json] [--expect-db <name>] [--expect-host <host>]',
  '生产镜像: docker compose exec backend node dist/apps/cli/src/auth-session-maintenance.js …',
  '',
  '  --dry-run       只读预览（默认）',
  '  --apply         撤销目标 RT 行 + 删对应 Redis 会话键（不可逆，必须同时 --yes）',
  '  --yes           确认执行 --apply',
  '  --stats         打印活跃会话基线（[AuthMetrics] active_sessions）',
  '  --json          机器可读输出（仍只含白名单字段）',
  '  --user <uuid>   定向到某个用户',
  '  --device <id>   定向到某个设备',
  '  --expect-db <name>   --apply 前断言目标库名',
  '  --expect-host <host> --apply 前断言目标主机',
].join('\n')

function usageError(message: string): Error {
  return new Error(`${message}\n\n${SESSION_MAINTENANCE_USAGE}`)
}

/** 解析 argv（不含 node / 脚本路径）；非法组合 / 未知参数一律抛错，不静默降级 */
export function parseSessionMaintenanceArgv(
  argv: readonly string[],
): ISessionMaintenanceCliOptions {
  const options: ISessionMaintenanceCliOptions = {
    mode: 'preview',
    json: false,
    help: false,
    yes: false,
  }
  let dryRun = false
  let apply = false
  let stats = false
  let yes = false
  let user: string | undefined
  let device: string | undefined
  let expectDb: string | undefined
  let expectHost: string | undefined

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]

    if (arg === undefined || arg === '--') continue

    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }

    if (arg === '--json') {
      options.json = true
      continue
    }

    if (arg === '--dry-run') {
      dryRun = true
      continue
    }

    if (arg === '--apply') {
      apply = true
      continue
    }

    if (arg === '--stats') {
      stats = true
      continue
    }

    if (arg === '--yes') {
      yes = true
      continue
    }

    if (arg === '--expect-db' || arg === '--expect-host') {
      const value = argv[index + 1]
      if (value === undefined || value === '' || value.startsWith('--')) {
        throw usageError(`${arg} 缺少取值`)
      }
      index += 1
      if (arg === '--expect-db') {
        expectDb = value
      } else {
        expectHost = value
      }
      continue
    }

    if (arg === '--user' || arg === '--device') {
      const value = argv[index + 1]
      if (value === undefined || value === '' || value.startsWith('--')) {
        throw usageError(`${arg} 缺少取值`)
      }
      index += 1

      if (arg === '--user') {
        const normalized = normalizeMaintenanceUserId(value)
        if (!/^[0-9a-f]{32}$/.test(normalized)) {
          throw usageError(`--user 必须是 UUID（带连字符或 32 位 hex）: ${value}`)
        }
        user = normalized
      } else {
        device = value
      }
      continue
    }

    if (arg.startsWith('-')) {
      throw usageError(`不认识的参数: ${arg}`)
    }

    throw usageError(`不接受位置参数: ${arg}（参数请写在 -- 之后或按上面的旗标使用）`)
  }

  if (apply && dryRun) {
    throw usageError('--apply 与 --dry-run 不能同时使用（默认就是 dry-run）')
  }

  if (stats && (apply || dryRun)) {
    throw usageError('--stats 不能与 --apply / --dry-run 组合')
  }

  if (stats && (user !== undefined || device !== undefined)) {
    throw usageError('--stats 是全局活跃会话基线，不能与 --user / --device 组合')
  }

  if (apply && !yes) {
    throw usageError('--apply 必须同时传 --yes（撤销不可逆；先跑默认 dry-run 核对目标）')
  }

  if (apply) options.mode = 'apply'
  if (stats) options.mode = 'stats'

  options.yes = yes
  if (user !== undefined) options.userId = user
  if (device !== undefined) options.deviceId = device
  if (expectDb !== undefined) options.expectDb = expectDb
  if (expectHost !== undefined) options.expectHost = expectHost

  return options
}

function serializeRows(rows: ISessionMaintenanceRow[]): ISessionMaintenanceRow[] {
  return rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    deviceId: row.deviceId,
    clientType: row.clientType,
    realm: row.realm,
    userRealm: row.userRealm,
    sessionId: row.sessionId,
    expiredAt: row.expiredAt,
    createdAt: row.createdAt,
    reasons: [...row.reasons],
  }))
}

/** JSON 输出的白名单序列化（行级字段逐个挑，不透传上游对象） */
export function serializeSessionMaintenanceReport(
  report: ISessionMaintenanceReport,
): ISessionMaintenanceReport {
  return {
    total: report.total,
    byClientType: { ...report.byClientType },
    byRealm: { ...report.byRealm },
    byReason: { ...report.byReason },
    userIds: [...report.userIds],
    deviceIds: [...report.deviceIds],
    rows: serializeRows(report.rows),
  }
}

export function serializeSessionMaintenanceApplyResult(
  result: ISessionMaintenanceApplyResult,
): ISessionMaintenanceApplyResult {
  return {
    ...serializeSessionMaintenanceReport(result),
    revoked: result.revoked,
    sessionKeysRevoked: result.sessionKeysRevoked,
    sessionKeysRetried: result.sessionKeysRetried,
    sessionKeyDeleteFailures: result.sessionKeyDeleteFailures,
    failedSessionKeys: result.failedSessionKeys.map((item) => ({
      userId: item.userId,
      deviceId: item.deviceId,
      sessionId: item.sessionId,
    })),
  }
}

/** --apply 前的目标断言：不匹配即拒绝执行（不做任何写操作） */
export function assertSessionMaintenanceTarget(
  options: ISessionMaintenanceCliOptions,
  target: ISessionMaintenanceTarget,
): void {
  if (options.expectDb !== undefined && options.expectDb !== target.database) {
    throw new Error(
      `[SessionMaintenance] --expect-db 不匹配：期望 ${options.expectDb}，实际 ${target.database}`,
    )
  }

  if (options.expectHost !== undefined && options.expectHost !== target.host) {
    throw new Error(
      `[SessionMaintenance] --expect-host 不匹配：期望 ${options.expectHost}，实际 ${target.host}`,
    )
  }
}

/** JSON 报告带 target（host / port / database / role，不含密码） */
export function serializeSessionMaintenanceResult<T extends object>(
  target: ISessionMaintenanceTarget,
  payload: T,
): T & { target: ISessionMaintenanceTarget } {
  return { ...payload, target }
}

export function formatSessionMaintenanceJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

function formatCounts(counts: Record<string, number>): string {
  return JSON.stringify(counts)
}

/** dry-run 人读摘要：明确写「未写入」，避免运维把预览当执行 */
export function formatSessionMaintenancePreview(report: ISessionMaintenanceReport): string {
  const header =
    `[SessionMaintenance] dry-run total=${report.total} ` +
    `users=${report.userIds.length} devices=${report.deviceIds.length}\n` +
    `  byClientType=${formatCounts(report.byClientType)}\n` +
    `  byRealm=${formatCounts(report.byRealm)}\n` +
    `  byReason=${formatCounts(report.byReason)}`
  const rows = report.rows
    .map(
      (row) =>
        `  - id=${row.id} user=${row.userId} device=${row.deviceId} ` +
        `clientType=${row.clientType} realm=${row.realm} userRealm=${row.userRealm} ` +
        `sessionId=${row.sessionId ?? 'null'} reasons=${row.reasons.join(',') || 'none'}`,
    )
    .join('\n')

  return (
    `${header}${rows.length > 0 ? `\n${rows}` : ''}\n` +
    '[SessionMaintenance] 未写入任何数据；加 --apply 才撤销（撤销不可逆，先核对上面每一行）。'
  )
}

/** apply 人读摘要 */
export function formatSessionMaintenanceApply(result: ISessionMaintenanceApplyResult): string {
  const failed =
    result.failedSessionKeys.length === 0
      ? ''
      : `\n  failedSessionKeys=${JSON.stringify(result.failedSessionKeys)}` +
        '\n[SessionMaintenance] 仍有会话键删除失败；再次 `--apply --yes` 会按 forceQuitOnline 自动重试。'
  return (
    `[SessionMaintenance] apply revoked=${result.revoked} ` +
    `sessionKeysRevoked=${result.sessionKeysRevoked} ` +
    `sessionKeysRetried=${result.sessionKeysRetried} ` +
    `sessionKeyDeleteFailures=${result.sessionKeyDeleteFailures}\n` +
    `  byClientType=${formatCounts(result.byClientType)}\n` +
    `  byRealm=${formatCounts(result.byRealm)}\n` +
    `  byReason=${formatCounts(result.byReason)}${failed}\n` +
    '[SessionMaintenance] 撤销不可逆；审计事件见 [AuthAudit] security_policy / legacy-cross-realm-cleanup。'
  )
}

/** 活跃会话基线行（指标前缀固定） */
export function formatSessionMaintenanceStats(stats: ISessionMaintenanceStats): string {
  return (
    `[AuthMetrics] active_sessions total=${stats.total} ` +
    `byClientType=${formatCounts(stats.byClientType)} ` +
    `byRealm=${formatCounts(stats.byRealm)}`
  )
}
