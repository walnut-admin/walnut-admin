import { Module } from '@nestjs/common'
import { SysUserIdentitySharedModule } from '@walnut-server/identity'
import { AuthOpaqueCoreModule } from '../opaque/core/opaque.core.module'
import { AuthSignoutModule } from '../signout/signout.module'
import { AuthPasswordService } from './auth-password.service'
import { AuthOpaqueReauthSettingService } from './reauth.setting.service'

/**
 * P1-9 口令安全域（libs 落点）：
 *
 * - 再认证票据（OPAQUE 旧口令 / 已验证身份的 OTP）—— register / change-password 的
 *   四个端点都必须带着它，杜绝「仅凭 AT 替换登录口令」；
 * - 忘记口令（匿名 OTP → OPAQUE 重置）的发送前校验、一次性 resetToken、重置后
 *   全端下线 + authzVersion INCR。
 *
 * `OtpSharedModule` / `AuthSignoutModule` 是 @Global，这里仍显式 import 后者以让依赖
 * 图可读（与 AuthOpaqueUserModule 同款）；`SysUserIdentitySharedModule` 提供 identity
 * 加解密/哈希的唯一实现。
 */
@Module({
  imports: [AuthOpaqueCoreModule, AuthSignoutModule, SysUserIdentitySharedModule],
  providers: [AuthPasswordService, AuthOpaqueReauthSettingService],
  exports: [AuthPasswordService, AuthOpaqueReauthSettingService],
})
export class AuthPasswordModule {}
