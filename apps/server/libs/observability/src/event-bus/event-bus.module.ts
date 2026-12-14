import { Module } from '@nestjs/common'
import { AuthEventBusService } from './event-bus.service'

/**
 * 跨实例 Auth 事件总线（R3-B1）。
 *
 * 被 `ObservabilityModule`（@Global）import，因此 api / worker 都能注入同一实例；
 * 连接生命周期由 service 的 OnModuleInit / OnModuleDestroy 管理。
 */
@Module({
  providers: [AuthEventBusService],
  exports: [AuthEventBusService],
})
export class AuthEventBusModule {}
