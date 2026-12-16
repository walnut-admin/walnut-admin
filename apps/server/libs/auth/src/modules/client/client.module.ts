import { Module } from '@nestjs/common'
import { TypeOrmModule } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { PolicyCenterRepositoryModule } from '../policy-center/repo/policy-center.repo.module'
import { AuthClientPolicyAdminService } from './client-policy-admin.service'
import { AuthClientPolicyAuditService } from './client-policy.audit.service'
import { AuthClientPolicyService } from './client-policy.service'
import { AuthClientPolicyEntity } from './entity/client-policy.entity'
import { AuthClientPolicyRepositoryService } from './repo/client-policy.repo.service'

/**
 * 端级策略模块。非 @Global：消费方只有 auth 域的 shared/refresh/strategy，
 * 显式 import 比全局注入更可追踪（与 AuthRefreshRepositoryModule 同口径）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AuthClientPolicyEntity], WalnutPGConnectionName),
    PolicyCenterRepositoryModule,
  ],
  providers: [
    AuthClientPolicyRepositoryService,
    AuthClientPolicyService,
    AuthClientPolicyAdminService,
    AuthClientPolicyAuditService,
  ],
  exports: [
    AuthClientPolicyService,
    AuthClientPolicyAdminService,
    AuthClientPolicyRepositoryService,
    AuthClientPolicyAuditService,
  ],
})
export class AuthClientModule {}
