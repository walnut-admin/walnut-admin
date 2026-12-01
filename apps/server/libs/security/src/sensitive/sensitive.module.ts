import { Global, Module } from '@nestjs/common'

import { OtpSharedModule } from '@walnut-server/auth'
import { SysUserIdentitySharedModule, SysUserMfaModule } from '@walnut-server/identity'

import { SecuritySensitiveService } from './sensitive.service'

@Global()
@Module({
  // C10-1：mfa 校验复用登录链的 SysUserMfaTotpService（模块 exports 该 provider）
  imports: [SysUserIdentitySharedModule, SysUserMfaModule, OtpSharedModule],
  providers: [SecuritySensitiveService],
  exports: [SecuritySensitiveService],
})
export class SecuritySensitiveModule {}
