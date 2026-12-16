import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { InjectDataSource } from '@nestjs/typeorm'
import { AppTechCacheCleanupTaskRunnerService } from '@walnut-server/cache'
import {
  resolveAuthCleanupConfigWithPolicy,
  WalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { WalnutAdminConstAppCronTaskNames } from '@walnut-server/const/app/task'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { ClientTypeList, RealmList } from '@walnut/contract'
import { DataSource } from 'typeorm'

interface IClientPolicyRow {
  realm: string
  client_type: string
  max_sessions: number | null
  absolute_ttl_seconds: number | null
}

interface IClientPolicyAuditSummary {
  total: number
  invalidRealm: number
  invalidClientType: number
  invalidMaxSessions: number
  invalidAbsoluteTtl: number
}

/**
 * `auth_client_policy` 脏行只读体检（R3-B2）：
 * 非法 client_type / max_sessions<=0 / absolute_ttl_seconds<=0。
 * **只报告，不修改**；DB CHECK 是主防线，本任务兜底「约束被临时摘掉」的脏行。
 */
@Injectable()
export class AuthClientPolicyAuditService {
  private readonly logger = new Logger(AuthClientPolicyAuditService.name)

  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
    private readonly cleanupRunner: AppTechCacheCleanupTaskRunnerService,
    @Optional()
    @Inject(WALNUT_ADMIN_POLICY_RUNTIME)
    private readonly policyRuntime?: IPolicyRuntimeResolver,
  ) {}

  @Cron('0 40 4 * * *', {
    name: WalnutAdminConstAppCronTaskNames.AUTH_AUDIT_CLIENT_POLICY,
    waitForCompletion: true,
  })
  async auditClientPolicyRows(): Promise<number | null> {
    const { config } = await resolveAuthCleanupConfigWithPolicy(this.policyRuntime)

    const result = await this.cleanupRunner.run({
      job: WalnutAdminConstAppCleanupJob.AUDIT_CLIENT_POLICY,
      // 只读任务不需要锁；runner 只负责指标记录与失败计数
      useLock: false,
      dryRun: config.dryRun,
      task: async () => this.doAuditClientPolicyRows(),
    })

    if (result === null || result.failed) {
      return null
    }

    return result.lastDeleted
  }

  private async doAuditClientPolicyRows(): Promise<number> {
    const rows: IClientPolicyRow[] = await this.dataSource.query(
      `SELECT realm, client_type, max_sessions, absolute_ttl_seconds
         FROM auth_client_policy`,
    )

    const summary: IClientPolicyAuditSummary = {
      total: 0,
      invalidRealm: 0,
      invalidClientType: 0,
      invalidMaxSessions: 0,
      invalidAbsoluteTtl: 0,
    }

    const allowedRealms = new Set<string>(RealmList)
    const allowedClientTypes = new Set<string>(ClientTypeList)

    for (const row of rows) {
      const reasons: string[] = []

      if (!allowedRealms.has(row.realm)) {
        summary.invalidRealm += 1
        reasons.push('invalid_realm')
      }

      if (!allowedClientTypes.has(row.client_type)) {
        summary.invalidClientType += 1
        reasons.push('invalid_client_type')
      }

      if (row.max_sessions !== null && row.max_sessions <= 0) {
        summary.invalidMaxSessions += 1
        reasons.push('invalid_max_sessions')
      }

      if (row.absolute_ttl_seconds !== null && row.absolute_ttl_seconds <= 0) {
        summary.invalidAbsoluteTtl += 1
        reasons.push('invalid_absolute_ttl_seconds')
      }

      if (reasons.length === 0) {
        continue
      }

      summary.total += 1
      // 只记录受控列（策略表无用户数据）；不做 UPDATE / DELETE
      this.logger.warn(
        `[CleanupTaskLog] dirty auth_client_policy row: ` +
          `realm=${row.realm} clientType=${row.client_type} ` +
          `maxSessions=${String(row.max_sessions)} ` +
          `absoluteTtlSeconds=${String(row.absolute_ttl_seconds)} reasons=${reasons.join(',')}`,
      )
    }

    this.logger.log(
      `[CleanupTaskLog] auth_client_policy audit: total=${summary.total} ` +
        `invalidRealm=${summary.invalidRealm} ` +
        `invalidClientType=${summary.invalidClientType} ` +
        `invalidMaxSessions=${summary.invalidMaxSessions} ` +
        `invalidAbsoluteTtl=${summary.invalidAbsoluteTtl}`,
    )

    return summary.total
  }
}
