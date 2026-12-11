import { Logger } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { SchedulerRegistry } from '@nestjs/schedule'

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

  // cron 是否真的挂上了：WorkerModule 保证本进程一定注册过 ScheduleModule
  const registry = app.get(SchedulerRegistry)
  const cronJobs = [...registry.getCronJobs().keys()]

  logger.log(
    `worker process started (no HTTP listener); cron jobs: ${cronJobs.length}${cronJobs.length > 0 ? ` [${cronJobs.join(', ')}]` : ''}`,
  )
  logger.log('worker consumes Bull queues and runs cron while the api process serves HTTP')
}

void bootstrap()
