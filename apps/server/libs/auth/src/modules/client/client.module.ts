import { Module } from '@nestjs/common'
import { TypeOrmModule } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { AuthClientPolicyService } from './client-policy.service'
import { AuthClientPolicyEntity } from './entity/client-policy.entity'
import { AuthClientPolicyRepositoryService } from './repo/client-policy.repo.service'

/**
 * 端级策略模块（P1-3）。非 @Global：消费方只有 auth 域的 shared/refresh/strategy，
 * 显式 import 比全局注入更可追踪（与 AuthRefreshRepositoryModule 同口径）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AuthClientPolicyEntity], WalnutPGConnectionName)],
  providers: [AuthClientPolicyRepositoryService, AuthClientPolicyService],
  exports: [AuthClientPolicyService, AuthClientPolicyRepositoryService],
})
export class AuthClientModule {}
