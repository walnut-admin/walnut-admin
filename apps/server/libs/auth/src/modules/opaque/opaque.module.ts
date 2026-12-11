import { Module } from '@nestjs/common'
import { AuthOpaqueAdminModule } from './admin/opaque.admin.module'
import { AuthOpaqueCoreModule } from './core/opaque.core.module'
import { AuthOpaqueUserModule } from './user/opaque.user.module'

/**
 * P1-9（2026-12-11）：注册与忘记密码已收口 ——
 * - register / change-password 必须带一次性再认证 ticket（旧口令或已验证身份的 OTP）；
 * - 忘记口令走 `password/forget/{send,start,finish}`（匿名 OTP → OPAQUE 重置，
 *   成功后全端下线 + authzVersion INCR）。
 * 编排在 `modules/password/auth-password.service.ts`（AuthPasswordModule）。
 */
@Module({
  imports: [AuthOpaqueCoreModule, AuthOpaqueUserModule, AuthOpaqueAdminModule],
  controllers: [],
  providers: [],
  exports: [],
})
export class AuthOpaqueModule {}
