/**
 * auth 域 barrel。jwt / mfa / otp / refresh / oauth(gitee·github) / opaque / session / signout / cookie
 * 九个 auth 子目录与根 auth.service 的 module / service / strategy / DTO / 常量全量导出。
 * controller 不在 lib（依赖 `SysUserDTOSafe` wire DTO，swagger schema 注册顺序留 app；
 * log.auth decorator 已在 下沉 `@walnut-server/guards`），由 app 的
 * `auth-http.module.ts` 声明；passport mixin guard（Google / OAuth / Opaque /
 * OTP / Refresh）同样留 app —— 它们继承 `@walnut-server/guards` 的 AuthGuard mixin，放进本 lib 会让依赖方向变成 auth → guards 而 guards → auth（SignGuard 用
 * AuthSessionService），形成 lib 环。反向依赖底线：本 lib 不 import 任何 `@/`（apps/api/src）路径。两处跨层能力
 * （事后风险缓存清理、在线监控踢人）见 `auth.ports.ts`，绑定跟随实现所在层（libs/security 的 SecurityRiskModule / app 的 AppMonitorUserSharedModule）。
 */
export * from './auth.module'
export * from './auth.ports'
export * from './auth.service'

export * from './dto/auth.dto'
export * from './dto/identity.dto'

export * from './modules/admission/index'

export * from './modules/app/app-auth.module'
export * from './modules/app/app-capabilities.dto'
export * from './modules/app/app-capabilities.service'

export * from './modules/audit/audit.module'
export * from './modules/audit/auth-audit.service'

export * from './modules/client/client-context'
export * from './modules/client/client-policy-admin.service'
export * from './modules/client/client-policy.audit.service'
export * from './modules/client/client-policy.diagnostics'
export * from './modules/client/client-policy.service'
export * from './modules/client/client-policy.validation'
export * from './modules/client/client.module'
export * from './modules/client/entity/client-policy.entity'
export * from './modules/client/repo/client-policy.repo.service'

export * from './modules/context/index'

export * from './modules/cookie/cookie.module'
export * from './modules/cookie/cookie.service'

export * from './modules/google/google.module'
export * from './modules/google/google.service'
export * from './modules/google/google.strategy'

export * from './modules/jwt/access-payload.validator'
export * from './modules/jwt/jwt-access.guard'
export * from './modules/jwt/jwt-access.strategy'

// 扫码登录 / 本机桌面端一键登录共享的 login intent 纯状态机（Q0；无 HTTP / 限流 / 审计）
export * from './modules/login-intent/index'

export * from './modules/maintenance/session-maintenance.basic.repository'
export * from './modules/maintenance/session-maintenance.dto'
export * from './modules/maintenance/session-maintenance.module'
export * from './modules/maintenance/session-maintenance.service'

export * from './modules/mfa/mfa.dto'
export * from './modules/mfa/mfa.module'
export * from './modules/mfa/mfa.post.service'
export * from './modules/mfa/mfa.service'

export * from './modules/oauth/gitee/gitee.module'
export * from './modules/oauth/gitee/gitee.service'
export * from './modules/oauth/gitee/gitee.strategy'
export * from './modules/oauth/github/github.module'
export * from './modules/oauth/github/github.service'
export * from './modules/oauth/github/github.strategy'
export * from './modules/oauth/shared/oauth-login.module'
export * from './modules/oauth/shared/oauth-login.service'
export * from './modules/oauth/shared/oauth-login.types'
export * from './modules/oauth/shared/oauth-state.module'
export * from './modules/oauth/shared/oauth-state.service'

export * from './modules/opaque/admin/opaque.admin.module'
export * from './modules/opaque/admin/opaque.admin.service'
export * from './modules/opaque/core/opaque.core.module'
export * from './modules/opaque/core/opaque.core.service'
export * from './modules/opaque/opaque.module'
export * from './modules/opaque/shared/opaque.audit'
export * from './modules/opaque/user/opaque.login.service'
export * from './modules/opaque/user/opaque.user.login.setting.service'
export * from './modules/opaque/user/opaque.user.module'
export * from './modules/opaque/user/opaque.user.service'
export * from './modules/opaque/user/opaque.user.strategy'

export * from './modules/otp/const/otp.const'
export * from './modules/otp/dto/otp.dto'

export * from './modules/otp/guard/otp-functional.guard'
export * from './modules/otp/guard/otp-throttle.const'
export * from './modules/otp/guard/otp-throttle.guard'
export * from './modules/otp/otp.module'
export * from './modules/otp/otp.service'
export * from './modules/otp/otp.setting.service'
export * from './modules/otp/otp.strategy'
export * from './modules/otp/shared/otp-abuse.service'
export * from './modules/otp/shared/otp.shared.module'
export * from './modules/otp/shared/otp.shared.service'
// 口令强度 / 泄露检查（k-anonymity SHA-1 前缀查询）
export * from './modules/password-strength/password-strength.const'
export * from './modules/password-strength/password-strength.module'
export * from './modules/password-strength/password-strength.service'

// 口令再认证票据 + 忘记口令自助重置（OPAQUE register/change-password 的前置证明）
export * from './modules/password/auth-password.module'
export * from './modules/password/auth-password.service'
export * from './modules/password/reauth.setting.service'

export * from './modules/policy-center/index'

export * from './modules/refresh/entity/refresh-token.entity'
export * from './modules/refresh/refresh-entry.guard'
export * from './modules/refresh/refresh.module'
export * from './modules/refresh/refresh.recoverable'
export * from './modules/refresh/refresh.strategy'
export * from './modules/refresh/repo/refresh.legacy.report.service'
export * from './modules/refresh/repo/refresh.pg.purge.service'
export * from './modules/refresh/repo/refresh.repo.module'
export * from './modules/refresh/repo/refresh.repo.service'
export * from './modules/refresh/shared/refresh.shared.module'
export * from './modules/refresh/shared/refresh.shared.service'

export * from './modules/session-key/session-key.crypto'
export * from './modules/session-key/session-key.dto'
export * from './modules/session-key/session-key.module'
export * from './modules/session-key/session-key.service'
export * from './modules/session-key/session-key.setting.service'
export * from './modules/session/session-management.dto'

export * from './modules/session/session-management.module'
export * from './modules/session/session-management.service'
export * from './modules/session/session-orphan.purge.service'
export * from './modules/session/session.module'
export * from './modules/session/session.service'

export * from './modules/shared/shared.module'
export * from './modules/shared/shared.service'
export * from './modules/shared/welcome/welcome.module'
export * from './modules/shared/welcome/welcome.service'

export * from './modules/signout/signout.module'
export * from './modules/signout/signout.service'

// 小程序微信（app realm）：登录 / 手机号 quick-verify / 绑定
export * from './modules/wechat/index'
