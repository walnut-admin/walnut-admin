/**
 * 授权 / 准入覆盖登记表（单一表，不另建第二份）。
 * permission-exemption：无权限点但属自助/登录链前置（permission-coverage 判据）；
 * authenticated-only：明确两端共用的自助端点；metadata-exception：OAuth callback 等 state 绑定例外；
 * dynamic-authorization：K5 动态权限豁免（源码必须有 @DynamicAuthorization + 显式动态 guard）。
 * 每条 owner/reason/expiresAt 必填；悬空/重复/过期/冗余即红。
 * 纪律：管理面端点一律挂权限点 + 准入声明，不许用本表绕开门禁。
 * 判据见 permission-coverage.drift.spec.ts / auth-metadata-coverage.drift.spec.ts。
 */
export type IAuthCoverageKind =
  | 'permission-exemption'
  | 'authenticated-only'
  | 'metadata-exception'
  | 'dynamic-authorization'

export interface IAuthCoverageRegistryItem {
  /** `<ControllerClassName>.<handlerName>` */
  handler: string
  /** 条目类型；同一 handler 可同时有 permission-exemption 与 authenticated-only 两条 */
  kind: IAuthCoverageKind
  /** 资源所有者（模块 / 责任方） */
  owner: string
  /** 为什么无法挂权限点 / 为什么需要这个准入例外（必须写清作用域约束） */
  reason: string
  /** 到期日（ISO date）；过期后本 spec 直接红 */
  expiresAt: string
}

/** @deprecated K3.5 起用 `IAuthCoverageRegistryItem`；保留别名让旧 import 不破坏 */
export type IRouteCoverageExemption = IAuthCoverageRegistryItem

export const AUTH_COVERAGE_REGISTRY: IAuthCoverageRegistryItem[] = [
  {
    kind: 'permission-exemption',
    handler: 'AppController.getHelloWithAuth',
    owner: 'app',
    reason: 'authenticated hello/demo endpoint; returns an i18n string only, no state or secrets',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AppController.getPkgDeps',
    owner: 'app',
    reason:
      'about page dependency inventory for any authenticated user (admin UI); no credentials or runtime state',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthOpaqueUserController.startRegister',
    owner: 'auth/opaque',
    reason:
      'self-scoped OPAQUE password setup step 1 (logged-in user, no atomically grantable permission)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthOpaqueUserController.finishRegister',
    owner: 'auth/opaque',
    reason: 'self-scoped OPAQUE password setup step 2; P0-2 bumps authzVersion on success',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthOpaqueUserController.reauthStart',
    owner: 'auth/opaque',
    reason:
      'self-scoped re-auth step 1 (OPAQUE current password); proves the caller before any password mutation, no permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthOpaqueUserController.reauthFinish',
    owner: 'auth/opaque',
    reason:
      'self-scoped re-auth step 2; issues a one-time ticket bound to the authenticated user + device',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthOpaqueUserController.reauthOtpSend',
    owner: 'auth/opaque',
    reason:
      'self-scoped re-auth OTP send; target identifier is read from the caller own verified identity row',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthOpaqueUserController.reauthOtpVerify',
    owner: 'auth/opaque',
    reason:
      'self-scoped re-auth OTP verification; purpose-bound code in the caller own userId scope',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthOpaqueUserController.changePasswordStart',
    owner: 'auth/opaque',
    reason:
      'self-scoped OPAQUE password change step 1 (self-service): requires a one-time reauth ticket bound to the caller user + device + sid and only returns a registration challenge for the caller own password; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthOpaqueUserController.changePasswordFinish',
    owner: 'auth/opaque',
    reason:
      'self-scoped OPAQUE password change step 2 (self-service): consumes the reauth ticket bound to the caller user + device + sid, writes only the caller own password identity and revokes the caller sessions; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthOpaqueUserController.getPasswordStatus',
    owner: 'auth/opaque',
    reason:
      'self-scoped read of the caller own password identity status (set / usable / resetRequired); never reads another user; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'QrController.scan',
    owner: 'auth/qr',
    reason:
      'QR confirm-side scan step: binds only the caller own admin session to a pending ticket and returns the confirmation context (no token, no cross-user read)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'QrController.confirm',
    owner: 'auth/qr',
    reason:
      'QR confirm-side approve/deny step: requires the same userId/deviceId/sid as scan and issues no token; the QR ticket itself is the authorization object',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'DeviceController.detail',
    owner: 'auth/device',
    reason:
      'confirmer-side read of a pending login intent by the logged-in admin-desktop: the ticket + caller own userId/device/sid are the authorization objects, the response carries display facts and the caller own masked account only (no token); no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'DeviceController.attach',
    owner: 'auth/device',
    reason:
      'confirmer-side attach step: binds the caller own admin-desktop session (userId/device/sid) to the intent only after the per-intent challenge is proven, and issues no token; the intent ticket is the authorization object, no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'DeviceController.approve',
    owner: 'auth/device',
    reason:
      'confirmer-side approve decision for the caller own attached intent: requires the same userId/device/sid as attach plus an active device-key signature (keyId/signature/issuedAt) and challenge, and issues no token; the device key is the authorization proof, no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'DeviceController.deny',
    owner: 'auth/device',
    reason:
      'confirmer-side deny decision for the caller own attached intent: requires the same userId/device/sid as attach plus a device-key signature and challenge, and issues no token; the device key is the authorization proof, no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'DeviceKeyController.register',
    owner: 'auth/device-key',
    reason:
      'self-scoped device key registration: the deviceId is taken from the validated AT session (never the body), one active key per device, and the response only echoes that device own key metadata; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'DeviceKeyController.rotate',
    owner: 'auth/device-key',
    reason:
      'self-scoped device key rotation: old key must belong to the validated AT session device and be active, the old->rotated + new->active transition is one transaction, and no other device or user data is touched; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'DeviceKeyController.revoke',
    owner: 'auth/device-key',
    reason:
      'self-scoped device key revocation: keyId must belong to the validated AT session device, revocation is idempotent and never resurrects a revoked key; no cross-user / cross-device write and no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'DeviceKeyController.list',
    owner: 'auth/device-key',
    reason:
      'self-scoped read: lists only the validated AT session device own keys (including rotated / revoked), never filters or returns another user / device key; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SecuritySensitiveController.checkVerificationStatus',
    owner: 'security/sensitive',
    reason: 'self-scoped step-up status query for the current user+device',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SecuritySensitiveController.verify',
    owner: 'security/sensitive',
    reason: 'self-scoped step-up verification (grants the sensitive permission itself)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysDictTypeController.getDictByType',
    owner: 'system/dict',
    reason:
      'public reference data for logged-in UI forms (enabled rows only); explicit design exemption, permission point would break non-root consumers',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.updateStatus',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity enable/disable; account_critical sensitive guard applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserLockController.get',
    owner: 'identity/user_lock',
    reason: 'self-scoped lock screen status',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserPreferenceController.basic',
    owner: 'identity/user_preference',
    reason:
      'self-scoped preference write: updates only the authenticated user own basic preference row (service keyed by user.userId), self-service; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserPreferenceController.accessibility',
    owner: 'identity/user_preference',
    reason:
      'self-scoped preference write: updates only the authenticated user own accessibility preference row (service keyed by user.userId), self-service; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserPreferenceController.theme',
    owner: 'identity/user_preference',
    reason:
      'self-scoped preference write: updates only the authenticated user own theme preference row (service keyed by user.userId), self-service; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserPreferenceController.layout',
    owner: 'identity/user_preference',
    reason:
      'self-scoped preference write: updates only the authenticated user own layout preference row (service keyed by user.userId), self-service; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserLockController.updatePreference',
    owner: 'identity/user_lock',
    reason: 'self-scoped lock screen preference (deliberately not LockFree)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserLockController.lock',
    owner: 'identity/user_lock',
    reason: 'self-scoped lock action',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserLockController.unlock',
    owner: 'identity/user_lock',
    reason: 'self-scoped unlock action (password/backoff enforced in service)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserLockController.verifyStart',
    owner: 'identity/user_lock',
    reason: 'self-scoped OPAQUE unlock step 1; backoff enforced in service',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserLockController.verifyFinish',
    owner: 'identity/user_lock',
    reason: 'self-scoped OPAQUE unlock step 2; backoff/fail-count enforced in service',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AppSettingController.getPrivateSettings',
    owner: 'app/setting',
    reason:
      'authenticated functional switches consumed by the admin shell (maskUrl/hijackRefresh/watermark/transition); no secrets or state',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthController.getPermission',
    owner: 'auth',
    reason:
      'self-scoped: returns the current user permission menu tree; the per-user authz snapshot is keyed AUTH:USER:AUTHZ:<userId>:<av>',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthSessionController.list',
    owner: 'auth/sessions',
    reason:
      'self-scoped session list; the service always filters by the authenticated user id (no cross-user read)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthSessionController.revoke',
    owner: 'auth/sessions',
    reason:
      'self-scoped session kick by sid; ownership is enforced against the authenticated user id',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthSessionController.revokeAll',
    owner: 'auth/sessions',
    reason:
      'self-scoped all-session signout; ownership is enforced against the authenticated user id',
    expiresAt: '2027-06-30',
  },
  // Round12 Sign v3：会话 P-256 公钥自助登记 / 轮换 / 撤销 / 状态（全部 self-scoped，按 AT 的
  // userId+sid+device 定位；不授予跨用户权限；所有写路径在 per-sid 锁内校验 PoP / 旧钥 proof）。
  {
    kind: 'permission-exemption',
    handler: 'AuthSessionKeyController.challenge',
    owner: 'auth/session-key',
    reason:
      'self-scoped Sign v3 enrollment/rotation challenge for the authenticated session only; no permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthSessionKeyController.register',
    owner: 'auth/session-key',
    reason:
      'self-scoped P-256 public-key enrollment for the authenticated session; fresh-login + PoP + state machine enforced in service',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthSessionKeyController.rotate',
    owner: 'auth/session-key',
    reason:
      'self-scoped P-256 key rotation for the authenticated session; new-key PoP + old-key proof + 120s retiring grace',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthSessionKeyController.revoke',
    owner: 'auth/session-key',
    reason:
      'self-scoped Sign v3 key revocation for the authenticated session only (same level as signout; no step-up)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthSessionKeyController.status',
    owner: 'auth/session-key',
    reason:
      'self-scoped read of the authenticated session P-256 key state and server sign version capabilities',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthMfaController.getAvailableMethods',
    owner: 'auth/mfa',
    reason: 'self-scoped MFA status for current user+device; MFAFree by design',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'AuthMfaController.verify',
    owner: 'auth/mfa',
    reason:
      'self-scoped second-factor proof endpoint; P0-1 ticket gate enforces the factor, no permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMeController.getMfaStatus',
    owner: 'identity/user.me',
    reason: 'self-scoped MFA factor status read; no permission point applies to own factors',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMeController.getProfile',
    owner: 'identity/user.me',
    reason: 'self-scoped profile read',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMeController.switchRole',
    owner: 'identity/user.me',
    reason:
      'self-scoped role switch constrained to the caller junction; version bump enforces freshness',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMeController.switchRoleMode',
    owner: 'identity/user.me',
    reason: 'self-scoped role mode switch; version bump enforces freshness',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.list',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity list (only current user rows)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.getStatus',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity status',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.check',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity pre-bind; sends OTP to the target identifier only',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.bind',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity bind; OTP purpose binding enforces the proof',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.unbind',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity unbind; account_critical sensitive guard applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.update',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity update; account_critical sensitive guard applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.sendCode',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity verification code send',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.verify',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity verify (OTP purpose-bound)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.listOAuth',
    owner: 'identity/user_identity',
    reason:
      'self-scoped OAuth binding list: filters by the authenticated user id and masks providerId (no cross-user read, no raw external id)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserIdentityController.unbindOAuth',
    owner: 'identity/user_identity',
    reason:
      'self-scoped OAuth unbind: locates only (user.userId, provider), enforces keep-one login method, account_critical sensitive guard applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaTotpController.regenerateBackupCodes',
    owner: 'identity/mfa/totp',
    reason:
      'self-scoped TOTP backup-code regeneration (own factor only; requires MFA_ENROLL reauth ticket + existing factor proof and is rate-limited; returns new codes once with no-store)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaTotpController.generateTotp',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped MFA setup step 1',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaTotpController.bindTotp',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped MFA setup step 2; proves the factor and issues the P0-1 ticket',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaTotpController.unbindDevice',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped MFA unbind (semantics pending P2-7)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaTotpController.verifyTotp',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped second-factor verify; issues new AT after proving the factor',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaTotpController.updateStatus',
    owner: 'identity/mfa/totp',
    reason:
      'self-service (Round17 unified): only toggles the caller own TOTP row (user.userId), no admin permission point; still requires login, VisitorDeny, account_critical sensitive step-up and the service-layer assertCanManageFactors proof',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaWebauthnController.listCredentials',
    owner: 'identity/mfa/webauthn',
    reason:
      'self-scoped WebAuthn credential metadata read (current user own rows only; no public key material)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaWebauthnController.unbindCredential',
    owner: 'identity/mfa/webauthn',
    reason:
      'self-scoped WebAuthn credential unbind (own row by id; requires existing-factor proof when MFA is configured)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaWebauthnController.generateRegistrationOptions',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn setup step 1',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaWebauthnController.verifyAndSaveRegistration',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn setup step 2; proves the factor and issues the P0-1 ticket',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaWebauthnController.generateAuthenticationOptions',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn authentication challenge',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'SysUserMfaWebauthnController.verifyAuthentication',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn authentication verify',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'WechatController.bind',
    owner: 'auth/wechat',
    reason:
      'self-scoped: binds a WeChat openid to the current app user after phone step-up; no admin permission point applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'WechatController.unbind',
    owner: 'auth/wechat',
    reason:
      'self-scoped: removes the current user own WeChat bindings after phone step-up; revokes own sessions',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'WechatController.changePhone',
    owner: 'auth/wechat',
    reason:
      'self-scoped: changes the current user own phone after quick-verify step-up; revokes own sessions',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'permission-exemption',
    handler: 'WechatController.status',
    owner: 'auth/wechat',
    reason: 'self-scoped: returns the current user own WeChat binding status (masked)',
    expiresAt: '2027-06-30',
  },
  // ── @AuthenticatedOnly 账本（明确两端共用的自助端点；逐条 owner/reason/expiresAt） ──
  {
    kind: 'authenticated-only',
    handler: 'AuthSessionController.list',
    owner: 'auth/sessions',
    reason: 'self-service: lists only the authenticated user own refresh-token rows',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'AuthSessionController.revoke',
    owner: 'auth/sessions',
    reason:
      'self-service: revokes only own sessions by sid; ownership is enforced against the authenticated user id',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'AuthSessionController.revokeAll',
    owner: 'auth/sessions',
    reason:
      'self-service: signs out all own sessions (keepCurrent keeps the current one); ownership enforced by user id',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'AuthSessionKeyController.challenge',
    owner: 'auth/session-key',
    reason:
      'self-service: issues a one-time PoP challenge bound to the authenticated session sid/user/device; no admin-only state',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'AuthSessionKeyController.register',
    owner: 'auth/session-key',
    reason:
      'self-service: enrolls the P-256 public key for the authenticated session only; fresh-login + PoP enforced',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'AuthSessionKeyController.rotate',
    owner: 'auth/session-key',
    reason:
      'self-service: rotates the P-256 key of the authenticated session only; old-key proof + new-key PoP enforced',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'AuthSessionKeyController.revoke',
    owner: 'auth/session-key',
    reason:
      'self-service: revokes the P-256 key of the authenticated session only; equivalent to signout, no permission point',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'AuthSessionKeyController.status',
    owner: 'auth/session-key',
    reason:
      'self-service read: current session key state + registration precheck + sign version capabilities',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'AuthController.getPermission',
    owner: 'auth/kernel',
    reason:
      'self-service read for all clients: returns only the current user permission menu tree; service reads user.userId, no admin-only state',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMeController.updateProfile',
    owner: 'system/user-me',
    reason:
      'self-service for all clients: updates only the current user own profile (service keyed by user.userId)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMeController.getMfaStatus',
    owner: 'system/user-me',
    reason:
      'self-service read for all clients: MFA factor status of the current user only (service keyed by user.userId)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMeController.getProfile',
    owner: 'system/user-me',
    reason:
      'self-service read for all clients: current user profile only (service keyed by user.userId), required after miniapp / mobile-app login',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMeController.switchRole',
    owner: 'system/user-me',
    reason:
      'self-service for all clients: switches the current user own active role (constrained to own junction by user.userId)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMeController.switchRoleMode',
    owner: 'system/user-me',
    reason:
      'self-service for all clients: switches the current user own role mode (service keyed by user.userId)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserPreferenceController.basic',
    owner: 'system/user-preference',
    reason:
      'self-service: updates only the current user own basic preference row (service keyed by user.userId)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserPreferenceController.accessibility',
    owner: 'system/user-preference',
    reason:
      'self-service: updates only the current user own accessibility preference row (service keyed by user.userId)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserPreferenceController.theme',
    owner: 'system/user-preference',
    reason:
      'self-service: updates only the current user own theme preference row (service keyed by user.userId)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserPreferenceController.layout',
    owner: 'system/user-preference',
    reason:
      'self-service: updates only the current user own layout preference row (service keyed by user.userId)',
    expiresAt: '2027-06-30',
  },

  // ── @AuthenticatedOnly 账本：本人身份 / MFA / 锁屏自助（任意账号、任意端可用） ──
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.list',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity list: only the authenticated user own identity rows',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.getStatus',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity status read of the authenticated user own rows',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.check',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity pre-bind; sends an OTP only to the target identifier',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.bind',
    owner: 'identity/user_identity',
    reason:
      'self-scoped identity bind; OTP purpose binding + account_critical step-up enforce the proof',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.unbind',
    owner: 'identity/user_identity',
    reason:
      'self-scoped identity unbind; account_critical sensitive guard + keep-one enforced in service',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.update',
    owner: 'identity/user_identity',
    reason:
      'self-scoped identity update; account_critical sensitive guard + keep-one enforced in service',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.sendCode',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity verification code send (abuse cooldown enforced in service)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.verify',
    owner: 'identity/user_identity',
    reason: 'self-scoped identity verify (OTP purpose-bound)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.updateStatus',
    owner: 'identity/user_identity',
    reason:
      'self-scoped identity enable/disable; account_critical sensitive guard + keep-one enforced',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.listOAuth',
    owner: 'identity/user_identity',
    reason:
      'self-scoped OAuth binding list: filters by the authenticated user id and masks providerId',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserIdentityController.unbindOAuth',
    owner: 'identity/user_identity',
    reason:
      'self-scoped OAuth unbind: locates only (user.userId, provider), enforces keep-one, account_critical sensitive guard applies',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaTotpController.generateTotp',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped MFA setup step 1 (own factor only)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaTotpController.bindTotp',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped MFA setup step 2; proves the factor and issues the one-time ticket',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaTotpController.unbindDevice',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped MFA unbind of the authenticated user own factor',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaTotpController.verifyTotp',
    owner: 'identity/mfa/totp',
    reason: 'self-scoped second-factor verify; issues a new AT after proving the factor',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaTotpController.regenerateBackupCodes',
    owner: 'identity/mfa/totp',
    reason:
      'self-scoped TOTP backup-code regeneration (own factor only; MFA_ENROLL reauth ticket + existing factor proof + rate limit)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaTotpController.updateStatus',
    owner: 'identity/mfa/totp',
    reason:
      'self-service: only toggles the caller own TOTP row; still requires login, VisitorDeny, account_critical sensitive step-up and the service-layer assertCanManageFactors proof',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaWebauthnController.listCredentials',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn credential metadata read (current user own rows only)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaWebauthnController.unbindCredential',
    owner: 'identity/mfa/webauthn',
    reason:
      'self-scoped WebAuthn credential unbind (own row by id; existing-factor proof enforced)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaWebauthnController.generateRegistrationOptions',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn setup step 1 (own factor only)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaWebauthnController.verifyAndSaveRegistration',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn setup step 2; proves the factor and issues the one-time ticket',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaWebauthnController.generateAuthenticationOptions',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn authentication challenge for the own factor',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserMfaWebauthnController.verifyAuthentication',
    owner: 'identity/mfa/webauthn',
    reason: 'self-scoped WebAuthn authentication verify (own factor only)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserLockController.get',
    owner: 'identity/user_lock',
    reason: 'self-scoped lock screen status for the authenticated user own lock row',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserLockController.updatePreference',
    owner: 'identity/user_lock',
    reason: 'self-scoped lock screen preference (own row only)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserLockController.lock',
    owner: 'identity/user_lock',
    reason: 'self-scoped lock action for the authenticated user own row',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserLockController.unlock',
    owner: 'identity/user_lock',
    reason: 'self-scoped unlock action (password/backoff enforced in service)',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserLockController.verifyStart',
    owner: 'identity/user_lock',
    reason: 'self-scoped OPAQUE unlock step 1; backoff enforced in service',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'SysUserLockController.verifyFinish',
    owner: 'identity/user_lock',
    reason: 'self-scoped OPAQUE unlock step 2; backoff/fail-count enforced in service',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'authenticated-only',
    handler: 'AppSettingController.getPrivateSettings',
    owner: 'app/setting',
    reason:
      'authenticated functional switches consumed by the shell (maskUrl/hijackRefresh/watermark/transition); no secrets or state',
    expiresAt: '2027-06-30',
  },

  // ── 准入元数据显式例外（不能靠默认 clientType 收窄的入口） ──
  {
    kind: 'metadata-exception',
    handler: 'OAuthGiteeController.callback',
    owner: 'auth/oauth/gitee',
    reason:
      'OAuth callback is a browser top-level redirect without headers; clientType is bound in the signed state, so @RequireClientType would wrongly reject it',
    expiresAt: '2027-06-30',
  },
  {
    kind: 'metadata-exception',
    handler: 'OAuthGithubController.callback',
    owner: 'auth/oauth/github',
    reason:
      'OAuth callback is a browser top-level redirect without headers; clientType is bound in the signed state, so @RequireClientType would wrongly reject it',
    expiresAt: '2027-06-30',
  },

  // ── 动态授权（K5 全局 Authorization 的豁免；静态权限留给 AppKeyCurrentGuard） ──
  {
    kind: 'dynamic-authorization',
    handler: 'AppKeyController.getCurrent',
    owner: 'app-domain/key',
    reason:
      'GET /app/key/current/:type is decided by AppKeyCurrentGuard from the :type path param: RSA_PAIR requires static app:key:read, AES_KEY_URL stays login-only; the global Authorization (K5) must not apply the static PERMISSION metadata to AES_KEY_URL',
    expiresAt: '2027-06-30',
  },
  // ── Round7 R2-B：丢钥安全重置（有效 AT + 设备绑定 + 高敏验证；两端自助） ──
  {
    kind: 'authenticated-only',
    handler: 'SecuritySignController.reset',
    owner: 'auth-kernel/security-sign',
    reason:
      'R2-B 丢钥安全重置：凭有效 AT（admin/app 两端）+ 设备绑定 + 高敏验证清设备 RSA 公钥 / aesKey / sign ticket；不走静态权限点，必须是已认证会话',
    expiresAt: '2027-12-31',
  },
  {
    kind: 'permission-exemption',
    handler: 'SecuritySignController.reset',
    owner: 'auth-kernel/security-sign',
    reason:
      'R2-B 丢钥安全重置是两域自助修复入口，不挂静态权限点；仅有效 AT + 设备绑定 + 高敏验证（重新登录/既有授权/内联凭据）可调用，匿名一律 40101',
    expiresAt: '2027-12-31',
  },
]

/** permission-coverage 判据的兼容视图：只看没有权限点的豁免条目 */
export const ROUTE_COVERAGE_EXEMPTIONS: IRouteCoverageExemption[] = AUTH_COVERAGE_REGISTRY.filter(
  (item) => item.kind === 'permission-exemption',
)

/** `@AuthenticatedOnly` 账本视图（每条都必须在源码里真实存在） */
export const AUTHENTICATED_ONLY_LEDGER: IAuthCoverageRegistryItem[] = AUTH_COVERAGE_REGISTRY.filter(
  (item) => item.kind === 'authenticated-only',
)

/** 准入元数据例外视图（OAuth callback 等） */
export const AUTH_METADATA_EXCEPTIONS: IAuthCoverageRegistryItem[] = AUTH_COVERAGE_REGISTRY.filter(
  (item) => item.kind === 'metadata-exception',
)
