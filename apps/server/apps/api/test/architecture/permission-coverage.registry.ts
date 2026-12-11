/**
 * 非公开路由的授权覆盖豁免登记表（P0-3，2026-12-10）。
 *
 * 判据（`permission-coverage.drift.spec.ts`）：扫描 `apps/api/src/**` 与 `libs/**` 下全部
 * `.ts` 源文件（排除测试），解析每个带 `@Controller(...)` 的类的 HTTP handler ——
 * - `@WalnutAdminGuardJwtFree()` / `@WalnutAdminGuardJwtOptional()` 视为公开（匿名可达）；
 * - 其余 handler 必须挂授权元数据（`@WalnutAdminDecoratorHasPermission` 或
 *   `@WalnutAdminDecoratorHasRole`，类级或方法级），否则必须在本表登记。
 *
 * 登记要求（缺一即红）：`owner`（负责人/模块）、`reason`（为什么不能挂权限点）、
 * `expiresAt`（ISO 日期，过期即红，逼着回看）。`handler` 用 `<类名>.<方法名>` 定位，
 * 表里出现不再存在的 handler 也会红（防止豁免变成永久白条）。
 *
 * 纪律：**新增登记必须是「自助/本人作用域」或「登录链前置」类端点**；管理面端点一律
 * 挂权限点，不许用本表绕开 P0-3 门禁。
 */
export interface IRouteCoverageExemption {
  /** `<ControllerClassName>.<handlerName>` */
  handler: string
  /** 资源所有者（模块 / 责任方） */
  owner: string
  /** 为什么无法挂权限点（必须写清作用域约束） */
  reason: string
  /** 到期日（ISO date）；过期后本 spec 直接红 */
  expiresAt: string
}

export const ROUTE_COVERAGE_EXEMPTIONS: IRouteCoverageExemption[] = [
  {
    handler: 'AppController.getHelloWithAuth',
    owner: 'app',
    reason: 'authenticated hello/demo endpoint; returns an i18n string only, no state or secrets',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AppController.getPkgDeps',
    owner: 'app',
    reason:
      'about page dependency inventory for any authenticated user (admin UI); no credentials or runtime state',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthOpaqueUserController.startRegister',
    owner: 'auth/opaque',
    reason:
      'self-scoped OPAQUE password setup step 1 (logged-in user, no atomically grantable permission)',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthOpaqueUserController.finishRegister',
    owner: 'auth/opaque',
    reason: 'self-scoped OPAQUE password setup step 2; P0-2 bumps authzVersion on success',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthOpaqueUserController.reauthStart',
    owner: 'auth/opaque',
    reason:
      'self-scoped re-auth step 1 (OPAQUE current password); proves the caller before any password mutation, no permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthOpaqueUserController.reauthFinish',
    owner: 'auth/opaque',
    reason:
      'self-scoped re-auth step 2; issues a one-time ticket bound to the authenticated user + device',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthOpaqueUserController.reauthOtpSend',
    owner: 'auth/opaque',
    reason:
      'self-scoped re-auth OTP send; target identifier is read from the caller own verified identity row',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthOpaqueUserController.reauthOtpVerify',
    owner: 'auth/opaque',
    reason:
      'self-scoped re-auth OTP verification; purpose-bound code in the caller own userId scope',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SecuritySensitiveController.checkVerificationStatus',
    owner: 'security/sensitive',
    reason: 'self-scoped step-up status query for the current user+device',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SecuritySensitiveController.verify',
    owner: 'security/sensitive',
    reason: 'self-scoped step-up verification (grants the sensitive permission itself)',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysDictTypeController.getDictByType',
    owner: 'system/dict',
    reason:
      'public reference data for logged-in UI forms (enabled rows only); explicit design exemption, permission point would break non-root consumers',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysMenuController.getTree',
    owner: 'system/menu',
    reason:
      'menu tree is the authorization-view data source; explicitly visitor-denied, and the user-facing navigation route is /auth/permissions',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserIdentityController.updateStatus',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity enable/disable; account_critical sensitive guard applies',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserLockController.get',
    owner: 'identity/user_lock',
    reason: 'self-scoped lock screen status',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserLockController.updatePreference',
    owner: 'identity/user_lock',
    reason: 'self-scoped lock screen preference (deliberately not LockFree)',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserLockController.lock',
    owner: 'identity/user_lock',
    reason: 'self-scoped lock action',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserLockController.unlock',
    owner: 'identity/user_lock',
    reason: 'self-scoped unlock action (password/backoff enforced in service)',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserLockController.verifyStart',
    owner: 'identity/user_lock',
    reason: 'self-scoped OPAQUE unlock step 1; backoff enforced in service',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserLockController.verifyFinish',
    owner: 'identity/user_lock',
    reason: 'self-scoped OPAQUE unlock step 2; backoff/fail-count enforced in service',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AppSettingController.getPrivateSettings',
    owner: 'app/setting',
    reason:
      'authenticated functional switches consumed by the admin shell (maskUrl/hijackRefresh/watermark/transition); no secrets or state',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthController.getPermission',
    owner: 'auth',
    reason:
      'self-scoped: returns the current user permission menu tree; cache key is userId+device',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthSessionController.list',
    owner: 'auth/sessions',
    reason:
      'self-scoped session list; the service always filters by the authenticated user id (no cross-user read)',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthSessionController.revoke',
    owner: 'auth/sessions',
    reason:
      'self-scoped session kick by sid; ownership is enforced against the authenticated user id',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthSessionController.revokeAll',
    owner: 'auth/sessions',
    reason:
      'self-scoped all-session signout; ownership is enforced against the authenticated user id',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthMfaController.getAvailableMethods',
    owner: 'auth/mfa',
    reason: 'self-scoped MFA status for current user+device; MFAFree by design',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AuthMfaController.verify',
    owner: 'auth/mfa',
    reason:
      'self-scoped second-factor proof endpoint; P0-1 ticket gate enforces the factor, no permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMeController.getSecurityTab2Status',
    owner: 'identity/user.me',
    reason: 'self-scoped security status; endpoint is slated for removal in P2-7',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMeController.getProfile',
    owner: 'identity/user.me',
    reason: 'self-scoped profile read',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMeController.switchRole',
    owner: 'identity/user.me',
    reason:
      'self-scoped role switch constrained to the caller junction; version bump enforces freshness',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMeController.switchRoleMode',
    owner: 'identity/user.me',
    reason: 'self-scoped role mode switch; version bump enforces freshness',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserIdentityController.list',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity list (only current user rows)',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserIdentityController.getStatus',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity status',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserIdentityController.check',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity pre-bind; sends OTP to the target identifier only',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserIdentityController.bind',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity bind; OTP purpose binding enforces the proof',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserIdentityController.unbind',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity unbind; account_critical sensitive guard applies',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserIdentityController.update',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity update; account_critical sensitive guard applies',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserIdentityController.sendCode',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity verification code send',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserIdentityController.verify',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity verify (OTP purpose-bound)',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMfaTotpController.generateTotp',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped MFA setup step 1',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMfaTotpController.bindTotp',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped MFA setup step 2; proves the factor and issues the P0-1 ticket',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMfaTotpController.unbindDevice',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped MFA unbind (semantics pending P2-7)',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMfaTotpController.verifyTotp',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped second-factor verify; issues new AT after proving the factor',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMfaWebauthnController.generateRegistrationOptions',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn setup step 1',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMfaWebauthnController.verifyAndSaveRegistration',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn setup step 2; proves the factor and issues the P0-1 ticket',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMfaWebauthnController.generateAuthenticationOptions',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn authentication challenge',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'SysUserMfaWebauthnController.verifyAuthentication',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn authentication verify',
    expiresAt: '2027-06-30',
  },
]
