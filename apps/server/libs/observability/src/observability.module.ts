import { Global, Module } from '@nestjs/common'
import { AuthEventBusModule } from './event-bus/event-bus.module'
import { AuthMetricsService } from './metrics/auth.metrics'
import { MetricsService } from './metrics/metrics.service'

/**
 * 观测地基（R3-B0/B1）的装配点：独立 @prometheus-io/client Registry + Auth 业务指标 +
 * 跨实例事件总线。
 *
 * `@Global` 的理由：指标与总线横切 `auth` / `cache` / `system` / `app-domain`
 * 四个域，逐模块 import 会重复依赖边且漏一处就是启动期 DI 报错；全局可见不引入
 * 初始化顺序问题。总线唯一的生命周期副作用是自建两条 Redis 连接（publisher /
 * subscriber，见 service 注释），api / worker 各一套。
 * 导入位置：`AppTechModule`（api）与 `AppTechCoreModule`（worker）各一次。
 */
@Global()
@Module({
  imports: [AuthEventBusModule],
  providers: [MetricsService, AuthMetricsService],
  exports: [MetricsService, AuthMetricsService, AuthEventBusModule],
})
export class ObservabilityModule {}
