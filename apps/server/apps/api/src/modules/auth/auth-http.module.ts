import { Module } from '@nestjs/common'
import {
  AuthCookieModule,
  AuthOpaqueAdminModule,
  AuthOpaqueCoreModule,
  AuthOpaqueUserModule,
  AuthRefreshEntryGuard,
  AuthRefreshSharedModule,
  OAuthStateModule,
  OtpFunctionalGuard,
  OtpSendFunctionalGuard,
  OtpThrottleGuard,
  SysAuthModule,
} from '@walnut-server/auth'
import { SysUserIdentitySharedModule } from '@walnut-server/identity'
import { AppTechSseModule } from '@walnut-server/sse'
import { SysLogAuthSharedModule } from '@walnut-server/system'
import { AuthRequestOriginGuard } from './auth-request-origin.guard'
import { AuthController } from './auth.controller'
import { AppAuthCapabilitiesController } from './modules/app/app-capabilities.controller'
import { AuthCapabilitiesController } from './modules/app/auth-capabilities.controller'
import { DeviceModule } from './modules/device/device.module'
import { AuthGoogleController } from './modules/google/google.controller'
import { AuthGoogleGuard } from './modules/google/google.guard'
import { AuthMfaController } from './modules/mfa/mfa.controller'
import { OAuthGiteeController } from './modules/oauth/gitee/gitee.controller'
import { OAuthGiteeGuard } from './modules/oauth/gitee/gitee.guard'
import { OAuthGithubController } from './modules/oauth/github/github.controller'
import { OAuthGitHubGuard } from './modules/oauth/github/github.guard'
import { OAuthSseBridgeService } from './modules/oauth/shared/oauth-sse-bridge.service'
import { AuthOpaqueAdminController } from './modules/opaque/admin/opaque.admin.controller'
import { AuthOpaqueLoginController } from './modules/opaque/login/opaque.login.controller'
import { AuthOpaqueClientTypeGuard } from './modules/opaque/opaque.client-type.guard'
import { AuthOpaqueUserController } from './modules/opaque/user/opaque.user.controller'
import { AuthOpaqueUserGuard } from './modules/opaque/user/opaque.user.guard'
import { AuthOpaqueLoginThrottleGuard } from './modules/opaque/user/opaque.user.login-throttle.guard'
import { OtpController } from './modules/otp/otp.controller'
import { OtpGuard } from './modules/otp/otp.guard'
import { PasswordStrengthController } from './modules/password-strength/password-strength.controller'
import { QrModule } from './modules/qr/qr.module'
import { AuthRefreshController } from './modules/refresh/refresh.controller'
import { JwtRefreshGuard } from './modules/refresh/refresh.guard'
import { AuthSessionController } from './modules/session/session.controller'
import { AuthSessionKeyController } from './modules/session-key/session-key.controller'
import { WechatController } from './modules/wechat/wechat.controller'

/**
 * auth 域的 HTTP 组合根：controller 与 passport mixin guard 留在 app。
 * controller 依赖 guard / param decorator 与 `SysUserDTOSafe` wire DTO（swagger schema
 * 注册顺序留 app），放进 lib 会形成 lib → app 反向依赖；passport mixin guard 继承
 * guards 的 `WalnutAdminGuardAuth`，而 guards 的 SignGuard 依赖 auth 的
 * `AuthSessionService`，下沉会形成 auth ↔ guards 环。
 * controller 顺序与解耦前模块装载一致，openapi 路径顺序零 diff。
 */
@Module({
  imports: [
    SysAuthModule,
    // 控制器 / guard 的直接注入面：cookie 服务、RT 共享服务、OAuth state
    AuthCookieModule,
    AuthRefreshSharedModule,
    OAuthStateModule,
    // opaque 三个子模块的 service 导出面（AuthOpaqueModule 只聚合、不再导出子 provider）
    AuthOpaqueCoreModule,
    AuthOpaqueUserModule,
    AuthOpaqueAdminModule,
    // gitee / github controller 直接注入（原 OAuth*Module 的 import 面）
    AppTechSseModule,
    SysUserIdentitySharedModule,
    // SysLogAuthSharedModule 撤 @Global（消费方模块 = 1），改为拥有者模块显式 import。
    // 必须落在这里 —— controller / decorator 挂的 interceptor / mixin guard 注入的是**本模块**
    // 的注入器；落到父模块 auth.module.ts 会在启动期炸 DI（imports 不向下继承）。
    SysLogAuthSharedModule,
    // Q1：QR 端点（controller / DTO / Origin 守卫）在自己的组合根里，避免 auth-http
    // 再摊开一份 provider；模块内 import LoginIntent 的 lib 面。
    QrModule,
    // 本机桌面端一键登录（device intent）端点：与 QrModule 同款独立组合根。
    DeviceModule,
  ],
  controllers: [
    AuthController,
    AppAuthCapabilitiesController,
    AuthCapabilitiesController,
    AuthRefreshController,
    AuthSessionController,
    AuthSessionKeyController,
    OtpController,
    AuthGoogleController,
    AuthOpaqueLoginController,
    AuthOpaqueUserController,
    AuthOpaqueAdminController,
    PasswordStrengthController,
    AuthMfaController,
    OAuthGiteeController,
    OAuthGithubController,
    WechatController,
  ],
  providers: [
    AuthGoogleGuard,
    AuthOpaqueClientTypeGuard,
    AuthOpaqueUserGuard,
    OAuthGiteeGuard,
    OAuthGitHubGuard,
    JwtRefreshGuard,
    // refresh / signout 的 Origin/Referer 同源校验（无 Origin 的 CLI/原生放行）
    AuthRequestOriginGuard,
    // MFA verify 端点的「事务外 RT 入口闸」：与 JwtRefreshGuard 同口径地处理
    // 撤销 / reuse / 绝对过期（guards 先于 @WalnutTx 拦截器执行）。
    AuthRefreshEntryGuard,
    OtpGuard,
    // OTP 装饰器组合的 functional / throttle 守卫（依赖 OtpSettingService 的导出面）
    OtpFunctionalGuard,
    OtpSendFunctionalGuard,
    OtpThrottleGuard,
    // OPAQUE login 的账号维度动态限流（42901）
    AuthOpaqueLoginThrottleGuard,
    // R3-B1：OAuth 登录结果的跨实例 SSE 投递（写 Redis 30s 结果键 + 总线 hash 通知）
    OAuthSseBridgeService,
  ],
})
export class AuthHttpModule {}
