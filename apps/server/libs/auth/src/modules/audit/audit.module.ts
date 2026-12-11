import { Global, Module } from '@nestjs/common'
import { AuthAuditService } from './auth-audit.service'

/**
 * 认证审计事件（P2-6）。
 *
 * `@Global`：消费方是 auth 域内多个子模块（shared / signout / refresh / session
 * management / mfa），以及未来 security 的事件出口；不引入新基础设施，只是一个
 * 结构化日志 + 进程内计数的旁路服务。
 */
@Global()
@Module({
  providers: [AuthAuditService],
  exports: [AuthAuditService],
})
export class AuthAuditModule {}
