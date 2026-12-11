import { Module } from '@nestjs/common'

import { SysMenuSharedModule } from '@walnut-server/system'
import { AuthService } from './auth.service'
import { AuthAuditModule } from './modules/audit/audit.module'
import { AuthClientModule } from './modules/client/client.module'
import { AuthGoogleModule } from './modules/google/google.module'
import { JwtAccessTokenStrategy } from './modules/jwt/jwt-access.strategy'
import { AuthMfaModule } from './modules/mfa/mfa.module'
import { OAuthGiteeModule } from './modules/oauth/gitee/gitee.module'
import { OAuthGitHubModule } from './modules/oauth/github/github.module'
import { AuthOpaqueModule } from './modules/opaque/opaque.module'
import { OtpModule } from './modules/otp/otp.module'
import { AuthRefreshModule } from './modules/refresh/refresh.module'
import { AuthSessionManagementModule } from './modules/session/session-management.module'
import { AuthSessionModule } from './modules/session/session.module'
import { AuthSharedModule } from './modules/shared/shared.module'
import { AuthSignoutModule } from './modules/signout/signout.module'

/**
 * auth 域的聚合模块：app 的 `modules/auth/auth.module.ts` 只 import 本聚合 +
 * `AuthHttpModule`（controller 与 passport mixin guard 的组合根）。
 * controller 不在 lib —— 依赖 `SysUserDTOSafe` wire DTO（swagger schema 注册顺序留
 * app）与 app 侧 guard 装配；`JwtAccessTokenStrategy` / `AuthService` 随域下沉，
 * `JwtAccessGuard` 由 app `APP_GUARD` 引用。子模块接入顺序保持解耦前顺序。
 */
@Module({
  imports: [
    AuthAuditModule,
    AuthSignoutModule,

    AuthClientModule,
    SysMenuSharedModule,
    AuthSessionModule,
    AuthSessionManagementModule,
    AuthSharedModule,

    AuthRefreshModule,
    OtpModule,
    AuthGoogleModule,
    AuthOpaqueModule,
    AuthMfaModule,

    // https://gitee.com/oauth/applications
    OAuthGiteeModule,
    // https://github.com/settings/developers
    OAuthGitHubModule,
  ],
  providers: [AuthService, JwtAccessTokenStrategy],
  exports: [
    AuthService,
    AuthClientModule,
    AuthSignoutModule,
    SysMenuSharedModule,
    AuthSessionModule,
    AuthSessionManagementModule,
    AuthSharedModule,
    AuthRefreshModule,
    OtpModule,
    AuthGoogleModule,
    AuthOpaqueModule,
    AuthMfaModule,
    OAuthGiteeModule,
    OAuthGitHubModule,
  ],
})
export class SysAuthModule {}
