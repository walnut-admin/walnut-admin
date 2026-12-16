import process from 'node:process'
import { NestFactory } from '@nestjs/core'
import { PolicyCenterObservationService } from '@walnut-server/auth'
import { createSessionMaintenanceCliLogger } from '@walnut-server/auth/modules/maintenance/session-maintenance.cli.logger'
import {
  evaluateObservationReport,
  formatObservationReport,
  formatObservationReportJson,
  OBSERVATION_REPORT_USAGE,
  observationInputOf,
  parseObservationReportArgv,
} from '@walnut-server/auth/modules/policy-center/policy-center.observation-cli'
import { getProcessEnv } from '@walnut-server/const/app/env'
import { waitForQueueConnectionsReady } from '@walnut-server/queue'

/**
 * Policy Center 只读观察报告 / 评估器 CLI（AU-30）。
 * 只读：不写库、不改 mode、不自动晋升 enforce；晋升仍需显式 Policy Center mode 变更。
 * 与维护 CLI 同口径：启动前关掉 bootstrap / cron，避免只读命令触发副作用。
 */
getProcessEnv().WALNUT_ADMIN_BOOTSTRAP_TASKS = 'off'
getProcessEnv().WORKER_STANDALONE = 'true'

async function main(): Promise<void> {
  const options = parseObservationReportArgv(process.argv.slice(2))

  if (options.help) {
    console.log(OBSERVATION_REPORT_USAGE)
    return
  }

  const input = observationInputOf(options)

  // 动态 import：AppScheduleModule / bootstrap 在模块定义期读 process.env，必须在上面两行之后求值
  const { AppModule } = await import('../../api/src/app/app.module')

  // 只转发错误 / 告警到 stderr，保证 --json 的 stdout 干净
  const app = await NestFactory.create(AppModule, {
    logger: createSessionMaintenanceCliLogger(),
  })
  await app.init()

  try {
    // 与 openapi / maintenance CLI 同款：等 Bull 惰性连接就绪再关，进程才干净退出
    await waitForQueueConnectionsReady(app)

    const service = app.get(PolicyCenterObservationService)
    const resolution = await service.resolveThresholds()
    const result = evaluateObservationReport(input, resolution)

    console.log(
      options.json ? formatObservationReportJson(result) : formatObservationReport(result),
    )
  } finally {
    await app.close()
  }
}

void main().catch((error: unknown) => {
  console.error(
    `[auth-observation-report] ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exitCode = 1
})
