import { Global, Module } from '@nestjs/common'
import { AuthMetricsService } from './metrics/auth.metrics'
import { MetricsService } from './metrics/metrics.service'

/**
 * 观测地基（R3-B0）的装配点：独立 prom-client Registry + Auth 业务指标。
 *
 * `@Global` 的理由：指标横切 `auth` / `cache` / `system` / `app-domain` 四个域，
 * 逐模块 import 会重复依赖边且漏一处就是启动期 DI 报错；本模块没有外部连接与
 * 生命周期副作用，全局可见不引入初始化顺序问题。
 * 导入位置：`AppTechModule`（api）与 `AppTechCoreModule`（worker）各一次。
 */
@Global()
@Module({
  providers: [MetricsService, AuthMetricsService],
  exports: [MetricsService, AuthMetricsService],
})
export class ObservabilityModule {}
