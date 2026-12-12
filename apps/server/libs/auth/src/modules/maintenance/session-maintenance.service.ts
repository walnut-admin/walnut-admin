import type { IWalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'
import type {
  ISessionMaintenanceApplyResult,
  ISessionMaintenanceFilter,
  ISessionMaintenanceRawRow,
  ISessionMaintenanceReport,
  ISessionMaintenanceRow,
  ISessionMaintenanceStats,
  SessionMaintenanceAnomalyReason,
} from './session-maintenance.dto'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { getRealmByClientType, isWalnutAdminClientType, isWalnutAdminRealm } from '@walnut/contract'
import {
  WalnutAdminAuthAuditEvent as AuthAuditEvent,
  AuthAuditService,
} from '../audit/auth-audit.service'
import { AuthSessionService } from '../session/session.service'
import { SessionMaintenanceBasicRepository } from './session-maintenance.basic.repository'

/** 审计事件里的机器原因（与 `sys_log_operate` 的 operation 不同层，只进 [AuthAudit]） */
const CLEANUP_REASON = 'legacy-cross-realm-cleanup'

/**
 * 存量跨端 / 跨域会话维护：
 * - preview：只读预览（CLI 默认 dry-run），不写；
 * - apply：单事务撤销 RT 行，随后删 Redis 会话键（失败只 warn），撤销不可逆；
 * - getStats：活跃会话基线（现役行总数 + 按端 / 域分组）。
 */
@Injectable()
export class SessionMaintenanceService {
  private readonly logger = new Logger(SessionMaintenanceService.name)

  constructor(
    private readonly repository: SessionMaintenanceBasicRepository,
    // 显式 @Inject：构造参数是 Pick<...> 类型，SWC 元数据拿不到可注入 token
    @Inject(AuthSessionService)
    private readonly authSessionService: Pick<AuthSessionService, 'revokeSession'>,
    @Inject(AuthAuditService)
    private readonly authAuditService: Pick<AuthAuditService, 'emit'>,
  ) {}

  /** 清理目标（host / port / database / role，不含密码） */
  async getTargetInfo() {
    return this.repository.getTargetInfo()
  }

  /** 只读预览：分类 + 汇总，不写任何数据 */
  async preview(filter: ISessionMaintenanceFilter): Promise<ISessionMaintenanceReport> {
    return buildReport(await this.repository.listLegacy(filter))
  }

  /** 撤销目标行 + 删会话键 + 审计；重复调用幂等（第二次撤不到现役行） */
  async apply(filter: ISessionMaintenanceFilter): Promise<ISessionMaintenanceApplyResult> {
    const revokedRows = await this.repository.revokeLegacy(filter)
    const report = buildReport(revokedRows)

    let sessionKeysRevoked = 0
    let sessionKeyDeleteFailures = 0

    for (const row of revokedRows) {
      if (row.sessionId === null || row.sessionId === '') {
        continue
      }

      try {
        await this.authSessionService.revokeSession(row.userId, row.deviceId, row.sessionId)
        sessionKeysRevoked += 1
      } catch (error) {
        sessionKeyDeleteFailures += 1
        this.logger.warn(
          `Failed to revoke auth session key during legacy cleanup: user=${row.userId}, ` +
            `device=${row.deviceId}, error=${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    this.emitAuditEvents(report.rows)

    this.logger.log(
      `[SessionMaintenance] apply revoked=${report.total} ` +
        `sessionKeysRevoked=${sessionKeysRevoked} failures=${sessionKeyDeleteFailures}`,
    )

    return {
      ...report,
      revoked: revokedRows.length,
      sessionKeysRevoked,
      sessionKeyDeleteFailures,
    }
  }

  /** 活跃会话基线（现役行 SQL 计数）；日志行前缀固定，便于采集器按指标检索 */
  async getStats(): Promise<ISessionMaintenanceStats> {
    const stats = await this.repository.getActiveStats()

    this.logger.log(
      `[AuthMetrics] active_sessions ${JSON.stringify({
        total: stats.total,
        byClientType: stats.byClientType,
        byRealm: stats.byRealm,
      })}`,
    )

    return stats
  }

  /** 每个受影响用户一条 `security_policy` 事件（actor=运维 CLI，target=userId） */
  private emitAuditEvents(rows: ISessionMaintenanceRow[]): void {
    const byUser = new Map<string, ISessionMaintenanceRow[]>()

    for (const row of rows) {
      const group = byUser.get(row.userId) ?? []
      group.push(row)
      byUser.set(row.userId, group)
    }

    for (const [userId, userRows] of byUser) {
      const first = userRows[0]
      if (first === undefined) continue

      const reasons = [...new Set(userRows.flatMap((row) => row.reasons))]
      const clientTypes = [...new Set(userRows.map((row) => row.clientType))]
      const clientType = clientTypes.length === 1 ? clientTypes[0] : undefined

      this.authAuditService.emit({
        type: AuthAuditEvent.SECURITY_POLICY,
        outcome: 'success',
        userId,
        realm: isWalnutAdminRealm(first.realm) ? first.realm : null,
        clientType:
          clientType !== undefined && isWalnutAdminClientType(clientType) ? clientType : null,
        deviceId: first.deviceId,
        reason: CLEANUP_REASON,
        meta: {
          operation: 'legacy-session-cleanup',
          revoked: userRows.length,
          reasons,
          clientTypes,
        },
      } satisfies IWalnutAdminAuthAuditEvent)
    }
  }
}

/**
 * 行级分类：unknown 端只记 `unknown_client_type`（映射会回落 admin，不再重复报
 * `client_realm_mismatch`）；已知端再比对推导 realm；最后比对用户实体 realm。
 */
function classifyRow(row: ISessionMaintenanceRawRow): SessionMaintenanceAnomalyReason[] {
  const reasons: SessionMaintenanceAnomalyReason[] = []

  if (!isWalnutAdminClientType(row.clientType)) {
    reasons.push('unknown_client_type')
  } else if (getRealmByClientType(row.clientType) !== row.realm) {
    reasons.push('client_realm_mismatch')
  }

  if (row.realm !== row.userRealm) {
    reasons.push('user_realm_mismatch')
  }

  return reasons
}

function buildReport(rows: ISessionMaintenanceRawRow[]): ISessionMaintenanceReport {
  const report: ISessionMaintenanceReport = {
    total: 0,
    byClientType: {},
    byRealm: {},
    byReason: {},
    userIds: [],
    deviceIds: [],
    rows: [],
  }
  const userIds = new Set<string>()
  const deviceIds = new Set<string>()

  for (const row of rows) {
    const reasons = classifyRow(row)

    report.total += 1
    report.byClientType[row.clientType] = (report.byClientType[row.clientType] ?? 0) + 1
    report.byRealm[row.realm] = (report.byRealm[row.realm] ?? 0) + 1
    for (const reason of reasons) {
      report.byReason[reason] = (report.byReason[reason] ?? 0) + 1
    }
    userIds.add(row.userId)
    deviceIds.add(row.deviceId)

    // 白名单字段：上游即使把 jti / encrypted_token 混进行对象，也不会进报告 / CLI 输出
    report.rows.push({
      id: row.id,
      userId: row.userId,
      deviceId: row.deviceId,
      clientType: row.clientType,
      realm: row.realm,
      userRealm: row.userRealm,
      sessionId: row.sessionId,
      expiredAt: row.expiredAt,
      createdAt: row.createdAt,
      reasons,
    })
  }

  report.userIds = [...userIds]
  report.deviceIds = [...deviceIds]

  return report
}
