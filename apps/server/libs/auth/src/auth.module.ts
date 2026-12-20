import { Module } from '@nestjs/common'

import { SysMenuSharedModule } from '@walnut-server/system'
import { AuthService } from './auth.service'
import { AuthAdmissionModule } from './modules/admission/auth-policy.module'
import { AppAuthModule } from './modules/app/app-auth.module'
import { AuthAuditModule } from './modules/audit/audit.module'
import { AuthClientModule } from './modules/client/client.module'
import { AuthContextModule } from './modules/context/auth-context.module'
import { AuthGoogleModule } from './modules/google/google.module'
import { JwtAccessTokenStrategy } from './modules/jwt/jwt-access.strategy'
import { AuthLoginIntentModule } from './modules/login-intent/login-intent.module'
import { SessionMaintenanceModule } from './modules/maintenance/session-maintenance.module'
import { AuthMfaModule } from './modules/mfa/mfa.module'
import { OAuthGiteeModule } from './modules/oauth/gitee/gitee.module'
import { OAuthGitHubModule } from './modules/oauth/github/github.module'
import { AuthOpaqueModule } from './modules/opaque/opaque.module'
import { OtpModule } from './modules/otp/otp.module'
import { AuthPasswordStrengthModule } from './modules/password-strength/password-strength.module'
import { AuthPolicyRuntimeModule } from './modules/policy-center/policy-center-runtime.module'
import { AuthPolicyCenterModule } from './modules/policy-center/policy-center.module'
import { AuthRefreshModule } from './modules/refresh/refresh.module'
import { AuthRefreshSharedModule } from './modules/refresh/shared/refresh.shared.module'
import { AuthSessionManagementModule } from './modules/session/session-management.module'
import { AuthSessionModule } from './modules/session/session.module'
import { AuthSessionKeyModule } from './modules/session-key/session-key.module'
import { AuthSharedModule } from './modules/shared/shared.module'
import { AuthSignoutModule } from './modules/signout/signout.module'
import { AuthWechatModule } from './modules/wechat/wechat.module'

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

    // 请求级 AuthContext（K0：writer 纯函数 + 空聚合模块，零 provider）
    AuthContextModule,

    // 准入 PDP（K1 骨架）：RealmGuard 与刷新入口共享同一决策函数
    AuthAdmissionModule,

    AuthClientModule,
    AuthPolicyCenterModule,
    AuthPolicyRuntimeModule,
    SysMenuSharedModule,
    AuthSessionModule,
    AuthSessionManagementModule,
    AuthSessionKeyModule,
    SessionMaintenanceModule,
    AuthSharedModule,

    AuthRefreshModule,
    // 全局 CAP guard（AppModule 上下文）的 `@CapFree('native')` 证明源：
    // 通过 AuthRefreshSharedService 读取未撤销 RT 行 clientType + device 匹配。
    AuthRefreshSharedModule,
    OtpModule,
    AuthGoogleModule,
    AuthOpaqueModule,
    AuthPasswordStrengthModule,
    AuthMfaModule,

    // 小程序微信（app realm）：登录 / 手机号 quick-verify / 绑定 / signKey
    AuthWechatModule,

    // app realm 登录自助面（能力探测；口令统一由 OPAQUE 提供）
    AppAuthModule,

    // 扫码登录 / 本机桌面端一键登录共享的 login intent 纯状态机（Q0）
    AuthLoginIntentModule,

    // https://gitee.com/oauth/applications
    OAuthGiteeModule,
    // https://github.com/settings/developers
    OAuthGitHubModule,
  ],
  providers: [AuthService, JwtAccessTokenStrategy],
  exports: [
    AuthService,
    AuthAdmissionModule,
    AuthContextModule,
    AuthClientModule,
    AuthPolicyCenterModule,
    AuthPolicyRuntimeModule,
    AuthSignoutModule,
    SysMenuSharedModule,
    AuthSessionModule,
    AuthSessionManagementModule,
    AuthSessionKeyModule,
    SessionMaintenanceModule,
    AuthSharedModule,
    AuthRefreshModule,
    AuthRefreshSharedModule,
    OtpModule,
    AuthGoogleModule,
    AuthOpaqueModule,
    AuthPasswordStrengthModule,
    AuthMfaModule,
    AuthWechatModule,
    AuthLoginIntentModule,
    OAuthGiteeModule,
    OAuthGitHubModule,
    AppAuthModule,
  ],
})
export class SysAuthModule {}
