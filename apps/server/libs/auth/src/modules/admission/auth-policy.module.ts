import { Global, Module } from '@nestjs/common'
import { AuthClientModule } from '../client/client.module'
import { AuthPolicyService } from './auth-policy.service'

/**
 * 准入决策模块（K1 骨架 + K2 entry enforce + K4 access enforce）。
 * 放在 libs/auth（刷新入口 / JWT / WS 都要调用同一 policy；放 guards 会形成 auth → guards 环）。
 * `@Global`：JWT / refresh / login / socket 都在各自子模块注入同一个决策服务；
 * 由 `AuthModule` 注册一次，避免每个子模块重复 import 形成噪声。
 */
@Global()
@Module({
  imports: [AuthClientModule],
  providers: [AuthPolicyService],
  exports: [AuthPolicyService],
})
export class AuthAdmissionModule {}
