import { Module } from '@nestjs/common'
import { ScheduleModule } from '@nestjs/schedule'
import { AppTechCacheWorkerHeartbeatService } from '@walnut-server/cache'

import { AppCoreModule } from '../../api/src/app/core.module'
import { isWorkerStandalone } from '../../api/src/app/schedule.composition'
import { AppBootstrapTaskModule } from '../../api/src/modules/techniques/task/bootstrap-task.module'

/**
 * worker 的组合根：入口用 AppCoreModule（api + cli 全量图里「没有请求也要跑」的那半）。
 *
 * 这样把三样带副作用的东西挡在模块求值期外：Throttler 的 forRootAsync、SocketGateway、
 * AppMiddlewareModule。CAP 隔离不在这里完成，切断 barrel 边的是 cap.guard 拆分
 * （drift spec 钉住）。worker 唯一额外职责是承接调度：WORKER_STANDALONE=true 时
 * 补注册 ScheduleModule；bootstrap 任务恒加载（Nest 按模块类去重）。
 * Bull 消费由 AppTechCoreModule -> AppTechTaskModule 带起，多进程竞争由 Bull 保证。
 */
@Module({
  imports: [
    AppCoreModule,
    AppBootstrapTaskModule,
    ...(isWorkerStandalone() ? [ScheduleModule.forRoot()] : []),
  ],
  // 存活心跳（Redis 带 TTL）：worker 无 HTTP 探针，运维按心跳键 / TTL 判断是否真的在跑
  providers: [AppTechCacheWorkerHeartbeatService],
})
export class WorkerModule {}
