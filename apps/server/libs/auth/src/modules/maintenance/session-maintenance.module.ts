import { Module } from '@nestjs/common'
import { AuthSessionModule } from '../session/session.module'
import { SessionMaintenanceBasicRepository } from './session-maintenance.basic.repository'
import { SessionMaintenanceService } from './session-maintenance.service'

/**
 * 存量会话维护。
 *
 * 消费方是维护 CLI（经 AppModule 取 service）与单测；生产 HTTP 面**不暴露**任何
 * 清理端点（低频、破坏性运维动作不新增常驻攻击面）。`AuthSessionModule` 是 @Global，
 * 这里显式 import 只为让本模块的依赖在 import 图上可见（与 repo-global.drift 同口径）。
 */
@Module({
  imports: [AuthSessionModule],
  providers: [SessionMaintenanceBasicRepository, SessionMaintenanceService],
  exports: [SessionMaintenanceService],
})
export class SessionMaintenanceModule {}
