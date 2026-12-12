import { Module } from '@nestjs/common'
import { LoginIntentTicketService } from './login-intent.ticket.service'

/**
 * Login intent 纯状态机的最小装配。
 * Redis 依赖来自 `@global` 的 `AppTechCacheModule`（与其它 auth 子模块同款），所以只声明 provider；
 * 不挂 controller / DTO / Guard / 限流 / 审计 —— HTTP 端点批另建模块并从本模块导出的 service 取能力。
 */
@Module({
  controllers: [],
  providers: [LoginIntentTicketService],
  exports: [LoginIntentTicketService],
})
export class AuthLoginIntentModule {}
