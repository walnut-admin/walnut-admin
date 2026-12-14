import { Global, Module } from '@nestjs/common'
import {
  SysUserDeviceSharedModule,
  SysUserMfaSharedModule,
  WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF,
  WALNUT_ADMIN_IDENTITY_MFA_POST_VERIFICATION,
} from '@walnut-server/identity'
import { AuthCookieModule } from '../cookie/cookie.module'
import { AuthPasswordModule } from '../password/auth-password.module'
import { AuthPasswordService } from '../password/auth-password.service'
import { AuthRefreshSharedModule } from '../refresh/shared/refresh.shared.module'
import { AuthSharedModule } from '../shared/shared.module'
import { AuthMfaPostVerificationService } from './mfa.post.service'
import { AuthMfaService } from './mfa.service'

/**
 * @Global：现在 libs/identity 的 totp / webauthn verify 只认
 * WALNUT_ADMIN_IDENTITY_MFA_POST_VERIFICATION 端口；本模块（@Global）绑定实现。
 *
 * MFA 首次绑定 / 换绑的再认证票据走 WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF，
 * 由 AuthPasswordService 的 assert/consume 转发到同一套 reauth ticket（MFA_ENROLL 操作）。
 */
@Global()
@Module({
  imports: [
    AuthSharedModule,
    SysUserMfaSharedModule,
    AuthRefreshSharedModule,
    SysUserDeviceSharedModule,
    AuthCookieModule,
    AuthPasswordModule,
  ],
  providers: [
    AuthMfaService,
    AuthMfaPostVerificationService,
    {
      provide: WALNUT_ADMIN_IDENTITY_MFA_POST_VERIFICATION,
      useExisting: AuthMfaPostVerificationService,
    },
    {
      provide: WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF,
      useExisting: AuthPasswordService,
    },
  ],
  exports: [
    AuthMfaService,
    AuthMfaPostVerificationService,
    WALNUT_ADMIN_IDENTITY_MFA_POST_VERIFICATION,
    WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF,
  ],
})
export class AuthMfaModule {}
