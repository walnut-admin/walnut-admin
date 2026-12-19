import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { AppTechCacheCleanupTaskRunnerService } from '@walnut-server/cache'
import {
  resolveAuthCleanupConfigWithPolicy,
  WalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { WalnutAdminConstAppCronTaskNames } from '@walnut-server/const/app/task'
import { AuthRefreshRepositoryService } from './refresh.repo.service'

/**
 * legacy `auth_refresh_token.session_id IS NULL` 只读报告（R3-B2）。
 *
 * 目的：让「还剩多少 legacy 行、是否该告警」可观测；**不做任何回填 / 删除**。
 * - 刷新链已经在回填 `session_id`，绝对 TTL（admin 7 天 / app 30 天）会让 legacy 行自然过期；
 * - 批量解密 `encrypted_token` 取 sid 是敏感操作，收益仅是「提前可踢」，不在 R3 引入。
 * 每日 04:20，无需锁（只读）；指标 `last_deleted` 在这里语义是「发现数」。
 */
@Injectable()
export class AuthRefreshLegacyReportService {
  private readonly logger = new Logger(AuthRefreshLegacyReportService.name)

  constructor(
    private readonly refreshRepo: AuthRefreshRepositoryService,
    private readonly cleanupRunner: AppTechCacheCleanupTaskRunnerService,
    @Optional()
    @Inject(WALNUT_ADMIN_POLICY_RUNTIME)
    private readonly policyRuntime?: IPolicyRuntimeResolver,
  ) {}

  @Cron('0 20 4 * * *', {
    name: WalnutAdminConstAppCronTaskNames.AUTH_REPORT_LEGACY_RT,
    waitForCompletion: true,
  })
  async reportLegacyRtRows(): Promise<number | null> {
    const { config } = await resolveAuthCleanupConfigWithPolicy(this.policyRuntime)

    const result = await this.cleanupRunner.run({
      job: WalnutAdminConstAppCleanupJob.REPORT_LEGACY_RT,
      // 只读任务不需要锁；仍走 runner 以获得指标记录与失败计数
      useLock: false,
      dryRun: config.dryRun,
      task: async () => {
        const { active, expired } = await this.refreshRepo.countLegacyRows()
        const total = active + expired

        this.logger.log(
          `[CleanupTaskLog] legacy refresh token rows (session_id IS NULL): ` +
            `total=${total} active=${active} expired=${expired}`,
        )

        return total
      },
    })

    if (result === null || result.failed) {
      return null
    }

    return result.lastDeleted
  }
}
