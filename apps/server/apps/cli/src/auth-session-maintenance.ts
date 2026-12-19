import process from 'node:process'
import { NestFactory } from '@nestjs/core'
import { SessionMaintenanceService } from '@walnut-server/auth'
import {
  assertSessionMaintenanceTarget,
  formatSessionMaintenanceApply,
  formatSessionMaintenanceJson,
  formatSessionMaintenancePreview,
  formatSessionMaintenanceStats,
  parseSessionMaintenanceArgv,
  serializeSessionMaintenanceApplyResult,
  serializeSessionMaintenanceReport,
  serializeSessionMaintenanceResult,
  SESSION_MAINTENANCE_USAGE,
} from '@walnut-server/auth/modules/maintenance/session-maintenance.cli'
import { createSessionMaintenanceCliLogger } from '@walnut-server/auth/modules/maintenance/session-maintenance.cli.logger'
import { getProcessEnv } from '@walnut-server/const/app/env'
import { waitForQueueConnectionsReady } from '@walnut-server/queue'

/**
 * 存量跨端 / 跨域会话清理 CLI：默认 dry-run，`--apply --yes` 才在单事务撤销 RT 行并删会话键。
 * 为什么是 CLI 而不是端点：低频、一次性、破坏性运维动作不新增常驻攻击面。
 * 进程级开关必须在 AppModule 求值前落位：跳过 bootstrap 任务与 cron，避免非幂等副作用。
 */
getProcessEnv().WALNUT_ADMIN_BOOTSTRAP_TASKS = 'off'
getProcessEnv().WORKER_STANDALONE = 'true'

async function main(): Promise<void> {
  const options = parseSessionMaintenanceArgv(process.argv.slice(2))

  if (options.help) {
    console.log(SESSION_MAINTENANCE_USAGE)
    return
  }

  // 动态 import：AppScheduleModule / bootstrap 在模块定义期读 process.env，必须在上面两行之后求值
  const { AppModule } = await import('../../api/src/app/app.module')

  // 只转发 AuthAudit / SessionMaintenanceService 到 stderr：审计与 Redis 失败可见，--json 的 stdout 干净
  const app = await NestFactory.create(AppModule, {
    logger: createSessionMaintenanceCliLogger(),
  })
  await app.init()

  try {
    const service = app.get(SessionMaintenanceService)
    const target = await service.getTargetInfo()

    // host / port / database / role（不含密码）—— --apply 前人工核对，避免误连生产库
    console.error(
      `[SessionMaintenance] target pg=${target.host}:${target.port}/${target.database} role=${target.role}`,
    )

    if (options.mode === 'apply') {
      assertSessionMaintenanceTarget(options, target)
    }

    // Bull processor 的 bclient / subscriber 是惰性连接；等连接就绪再关，进程才干净退出
    await waitForQueueConnectionsReady(app)

    const filter = {
      ...(options.userId !== undefined ? { userId: options.userId } : {}),
      ...(options.deviceId !== undefined ? { deviceId: options.deviceId } : {}),
    }

    if (options.mode === 'stats') {
      const stats = await service.getStats()
      console.log(
        options.json
          ? formatSessionMaintenanceJson(serializeSessionMaintenanceResult(target, stats))
          : formatSessionMaintenanceStats(stats),
      )
      return
    }

    if (options.mode === 'apply') {
      const result = await service.apply(filter)
      console.log(
        options.json
          ? formatSessionMaintenanceJson(
              serializeSessionMaintenanceResult(
                target,
                serializeSessionMaintenanceApplyResult(result),
              ),
            )
          : formatSessionMaintenanceApply(result),
      )
      return
    }

    const report = await service.preview(filter)
    console.log(
      options.json
        ? formatSessionMaintenanceJson(
            serializeSessionMaintenanceResult(target, serializeSessionMaintenanceReport(report)),
          )
        : formatSessionMaintenancePreview(report),
    )
  } finally {
    await app.close()
  }
}

void main().catch((error: unknown) => {
  console.error(
    `[auth-session-maintenance] ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exitCode = 1
})
