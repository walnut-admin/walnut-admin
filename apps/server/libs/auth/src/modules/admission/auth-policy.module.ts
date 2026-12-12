import { Module } from '@nestjs/common'
import { AuthClientModule } from '../client/client.module'
import { AuthPolicyService } from './auth-policy.service'

/**
 * 准入决策模块（K1 骨架 + K2 entry enforce）。
 * 放在 libs/auth（刷新入口也要调用同一 policy；放 guards 会形成 auth → guards 环）。
 * K2 起显式 import AuthClientModule 读端策略 status（ClientModule 不反向 import，无环）。
 */
@Module({
  imports: [AuthClientModule],
  providers: [AuthPolicyService],
  exports: [AuthPolicyService],
})
export class AuthAdmissionModule {}
