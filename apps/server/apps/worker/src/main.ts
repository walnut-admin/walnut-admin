import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { NestFactory } from '@nestjs/core'
import { SchedulerRegistry } from '@nestjs/schedule'
import { formatInstanceSummary } from '@walnut-server/config/utils/auth-runtime-summary'
import { resolveAuthEventBusConfig } from '@walnut-server/observability'

import { isWorkerStandalone } from '../../api/src/app/schedule.composition'
import { WalnutAdminLogger } from '../../api/src/modules/techniques/logger'
import { WorkerModule } from './worker.module'

/**
 * worker 进程入口：同一镜像里可选的第二进程，只有应用上下文、不监听 HTTP。
 * cron 与 Bull 消费在这里跑；默认部署仍是 api 单进程。`enableShutdownHooks` 让
 * SIGTERM / SIGINT 按 Nest 生命周期关闭 PG / Redis / Bull，滚动更新不留半关闭连接。
 * 运行前提同 api：从 `apps/server/` 启动（ConfigModule 用 `process.cwd()` 定位 env）。
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: WalnutAdminLogger,
  })

  // 容器/Docker stop 发 SIGTERM 时优雅关闭（createApplicationContext 已 init）
  app.enableShutdownHooks()

  const logger = new Logger('WorkerBootstrap')
  const identity = resolveAuthEventBusConfig()
  const configService = app.get(ConfigService)
  logger.log(
    formatInstanceSummary({
      instanceId: identity.instanceId,
      role: identity.role,
      workerStandalone: isWorkerStandalone(),
      eventBusEnabled: identity.enabled,
      eventBusChannel: identity.channel,
      metricsEnabled: configService.get<{ enabled?: boolean }>('app.metrics')?.enabled === true,
    }),
  )

  // cron 是否真的挂上了：WorkerModule 保证本进程一定注册过 ScheduleModule
  const registry = app.get(SchedulerRegistry)
  const cronJobs = [...registry.getCronJobs().keys()]

  logger.log(
    `worker process started (no HTTP listener); cron jobs: ${cronJobs.length}${cronJobs.length > 0 ? ` [${cronJobs.join(', ')}]` : ''}`,
  )
  logger.log('worker consumes Bull queues and runs cron while the api process serves HTTP')
}

void bootstrap()
