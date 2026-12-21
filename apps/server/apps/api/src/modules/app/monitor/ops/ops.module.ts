import { Module } from '@nestjs/common'
import { MONITOR_OPS_CACHE_TTL_MS, MONITOR_OPS_PROBE_TIMEOUT_MS } from './ops.const'
import { AppMonitorOpsController } from './ops.controller'
import { AppMonitorOpsService, MONITOR_OPS_SERVICE_OPTIONS } from './ops.service'

/**
 * 运维总览 HTTP 组合根（app 侧，不进 libs/app-domain：它只读进程内 metrics 与探活，没有数据面）。
 *
 * 依赖均来自 `@Global()` 模块，无需显式 imports：`MetricsService`（ObservabilityModule）、
 * `AppTechRedisService`（AppTechRedisModule）、命名 PG `DataSource`（TypeOrmModule.forRoot）。
 * 在 `AppMonitorModule` 的 imports 里排在 cache → user → server 之后（Swagger 路径顺序追加在末尾）。
 */
@Module({
  controllers: [AppMonitorOpsController],
  providers: [
    AppMonitorOpsService,
    {
      provide: MONITOR_OPS_SERVICE_OPTIONS,
      useValue: {
        ttlMs: MONITOR_OPS_CACHE_TTL_MS,
        probeTimeoutMs: MONITOR_OPS_PROBE_TIMEOUT_MS,
      },
    },
  ],
})
export class AppMonitorOpsModule {}
