import { useAppFallbackI18n } from '@/locales/fallback'

/**
 * app realm 最小自助页文案：key 与中英文兜底集中在此；seed `sys_locale` 补齐同名 key
 * 后自动走服务端语言包（缺 key 时按当前语言显示本地兜底，不露裸 key）。
 */
export const SELF_SERVICE_TEXTS = {
  title: ['sys.menu.app.selfService', '账号自助', 'Account Self-Service'],
  description: [
    'app.selfService.description',
    '管理当前账号的资料、登录会话与偏好设置。',
    'Manage your profile, active sessions and preferences.',
  ],
  accountTitle: ['app.selfService.account.title', '账号信息', 'Account'],
  userName: ['app.selfService.account.userName', '用户名', 'Username'],
  nickName: ['app.selfService.account.nickName', '昵称', 'Nickname'],
  bio: ['app.selfService.account.bio', '个人简介', 'Bio'],
  age: ['app.base.age', '年龄', 'Age'],
  ageRange: [
    'app.selfService.account.ageRange',
    '年龄需为 {min}-{max} 的整数，可留空。',
    'Age must be an integer between {min} and {max}, or empty.',
  ],
  saveProfile: ['app.selfService.account.save', '保存资料', 'Save profile'],
  profileSaved: ['app.selfService.account.saveSuccess', '资料已更新', 'Profile updated'],
  profileSaveFailed: [
    'app.selfService.account.saveFailed',
    '保存资料失败，请稍后重试',
    'Failed to update profile. Please try again.',
  ],
  profileReadonly: [
    'app.selfService.account.noPermission',
    '当前账号没有修改资料的权限，仅可查看。',
    'This account lacks permission to edit its profile.',
  ],
  securityTitle: ['app.selfService.security.title', '账号安全', 'Security'],
  identityTitle: ['app.selfService.identity.title', '账号绑定', 'Linked accounts'],
  identityDescription: [
    'app.selfService.identity.description',
    '管理已绑定的邮箱、手机号与第三方登录身份。绑定新身份需先完成验证码校验。',
    'Manage linked email, phone and third-party identities. Binding requires verification proof.',
  ],
  identityLoadFailed: [
    'app.selfService.identity.loadFailed',
    '加载账号绑定状态失败，请稍后重试。',
    'Failed to load linked accounts. Please try again.',
  ],
  identityEmail: ['app.base.emailAddress', '邮箱地址', 'Email Address'],
  identityPhone: ['app.base.phoneNumber', '手机号码', 'Phone number'],
  identityBound: ['app.selfService.identity.bound', '已绑定', 'Linked'],
  identityUnbound: ['app.selfService.identity.unbound', '未绑定', 'Not linked'],
  identityUnverified: ['app.selfService.identity.unverified', '待验证', 'Unverified'],
  identityBind: ['app.selfService.identity.bind', '绑定', 'Link'],
  identityRebind: ['app.selfService.identity.rebind', '重新绑定', 'Relink'],
  identityUnbind: ['app.selfService.identity.unbind', '解绑', 'Unlink'],
  identityDialogTitle: ['app.selfService.identity.dialogTitle', '绑定 {type}', 'Link {type}'],
  identityIdentifier: ['app.selfService.identity.identifier', '账号标识', 'Identifier'],
  identityCode: ['app.selfService.identity.code', '验证码', 'Verification code'],
  identitySendCode: ['app.selfService.identity.sendCode', '发送验证码', 'Send code'],
  identityBindSubmit: ['app.selfService.identity.bindSubmit', '确认绑定', 'Confirm link'],
  identityBindSuccess: [
    'app.selfService.identity.bindSuccess',
    '身份绑定成功。',
    'Identity linked.',
  ],
  identityBindFailed: [
    'app.selfService.identity.bindFailed',
    '绑定失败，请检查验证码或稍后重试。',
    'Failed to link identity. Check the code or try again later.',
  ],
  identityUnbindConfirm: [
    'app.selfService.identity.unbindConfirm',
    '确定要解绑该身份吗？解绑后该标识将无法用于登录。',
    'Unlink this identity? It will no longer be usable for sign-in.',
  ],
  identityUnbindSuccess: [
    'app.selfService.identity.unbindSuccess',
    '身份已解绑。',
    'Identity unlinked.',
  ],
  identityUnbindFailed: [
    'app.selfService.identity.unbindFailed',
    '解绑失败，请完成安全验证或稍后重试。',
    'Failed to unlink. Complete security verification or try again later.',
  ],
  oauthTitle: ['app.selfService.oauth.title', '第三方账号', 'Third-party accounts'],
  oauthDescription: [
    'app.selfService.oauth.description',
    '已关联的第三方登录身份；解绑需完成安全验证。',
    'Linked third-party sign-in identities; unlinking requires security verification.',
  ],
  oauthEmpty: [
    'app.selfService.oauth.empty',
    '暂未关联第三方账号',
    'No linked third-party accounts',
  ],
  oauthProviderGoogle: ['app.selfService.oauth.google', 'Google', 'Google'],
  oauthProviderGitHub: ['app.selfService.oauth.github', 'GitHub', 'GitHub'],
  oauthProviderGitee: ['app.selfService.oauth.gitee', 'Gitee', 'Gitee'],
  oauthUnbind: ['app.selfService.oauth.unbind', '解绑', 'Unlink'],
  oauthUnbindConfirm: [
    'app.selfService.oauth.unbindConfirm',
    '确定要解绑该第三方账号吗？解绑后该第三方账号将无法用于登录。',
    'Unlink this third-party account? It will no longer be usable for sign-in.',
  ],
  oauthUnbindSuccess: [
    'app.selfService.oauth.unbindSuccess',
    '第三方账号已解绑。',
    'Third-party account unlinked.',
  ],
  oauthUnbindFailed: [
    'app.selfService.oauth.unbindFailed',
    '解绑失败，请完成安全验证或稍后重试。',
    'Failed to unlink. Complete security verification or try again later.',
  ],
  mfaTitle: ['app.selfService.mfa.title', '二次验证（MFA）', 'Two-factor authentication'],
  mfaDescription: [
    'app.selfService.mfa.description',
    '管理 TOTP 与 WebAuthn 二次验证因子；绑定前需通过口令或验证码再认证。',
    'Manage TOTP and WebAuthn factors; enrollment requires re-authentication.',
  ],
  mfaTotp: ['mfa.totp', 'TOTP 验证器', 'TOTP authenticator'],
  mfaWebauthn: ['mfa.webauthn', 'WebAuthn / 通行密钥', 'WebAuthn / passkey'],
  mfaBound: ['app.selfService.mfa.bound', '已绑定', 'Bound'],
  mfaUnbound: ['app.selfService.mfa.unbound', '未绑定', 'Not bound'],
  mfaEnabled: ['app.selfService.mfa.enabled', '已启用', 'Enabled'],
  mfaDisabled: ['app.selfService.mfa.disabled', '已停用', 'Disabled'],
  mfaBind: ['app.selfService.mfa.bind', '绑定', 'Bind'],
  mfaEnable: ['app.selfService.mfa.enable', '启用', 'Enable'],
  mfaDisable: ['app.selfService.mfa.disable', '停用', 'Disable'],
  mfaEnableConfirm: [
    'app.selfService.mfa.enableConfirm',
    '确定要启用 TOTP 二次验证吗？',
    'Enable TOTP two-factor authentication?',
  ],
  mfaDisableConfirm: [
    'app.selfService.mfa.disableConfirm',
    '确定要停用 TOTP 二次验证吗？停用后二次验证保护将减弱。',
    'Disable TOTP two-factor authentication? Two-factor protection will be reduced.',
  ],
  mfaToggleSuccess: [
    'app.selfService.mfa.toggleSuccess',
    'TOTP 二次验证状态已更新。',
    'TOTP two-factor status updated.',
  ],
  mfaToggleFailed: [
    'app.selfService.mfa.toggleFailed',
    '更新 TOTP 二次验证状态失败，请完成安全验证或稍后重试。',
    'Failed to update TOTP status. Complete security verification or try again later.',
  ],
  mfaUnbind: ['app.selfService.mfa.unbind', '解绑', 'Unbind'],
  mfaUnbindConfirm: [
    'app.selfService.mfa.unbindConfirm',
    '确定要解绑该 MFA 因子吗？解绑后二次验证能力将减弱。',
    'Unbind this MFA factor? Two-factor protection will be reduced.',
  ],
  mfaUnbindSuccess: [
    'app.selfService.mfa.unbindSuccess',
    'MFA 因子已解绑。',
    'MFA factor unbound.',
  ],
  mfaUnbindFailed: [
    'app.selfService.mfa.unbindFailed',
    '解绑失败，请完成安全验证或稍后重试。',
    'Failed to unbind. Complete security verification or try again later.',
  ],
  mfaLoadFailed: [
    'app.selfService.mfa.loadFailed',
    '加载 MFA 状态失败，请稍后重试。',
    'Failed to load MFA status. Please try again.',
  ],
  mfaSetupHint: [
    'app.selfService.mfa.setupHint',
    '绑定 TOTP 需要先通过已验证邮箱/手机或当前口令完成再认证。',
    'TOTP enrollment requires re-authentication with a verified email/phone or current password.',
  ],
  mfaCredentialEmpty: [
    'app.selfService.mfa.credentialEmpty',
    '暂无 WebAuthn 凭证',
    'No WebAuthn credentials',
  ],
  mfaCredentialUnbind: ['app.selfService.mfa.credentialUnbind', '解绑凭证', 'Unbind credential'],
  mfaCredentialUnbindConfirm: [
    'app.selfService.mfa.credentialUnbindConfirm',
    '确定要解绑 WebAuthn 凭证「{name}」吗？',
    'Unbind WebAuthn credential "{name}"?',
  ],
  passwordTitle: ['app.selfService.security.password.title', '登录口令', 'Login password'],
  passwordStatusUsable: [
    'app.selfService.security.password.statusUsable',
    '已设置可用口令',
    'Password is set and usable',
  ],
  passwordStatusUnset: [
    'app.selfService.security.password.statusUnset',
    '尚未设置口令，可通过验证码设置。',
    'No password is set. Set one with a verification code.',
  ],
  passwordStatusResetRequired: [
    'app.selfService.security.password.statusResetRequired',
    '当前口令格式不受支持，需通过验证码重新设置。',
    'Your current password uses an unsupported format and must be reset with a verification code.',
  ],
  passwordLoadFailed: [
    'app.selfService.security.password.loadFailed',
    '加载口令状态失败，请稍后重试。',
    'Failed to load password status. Please try again.',
  ],
  passwordChangeHint: [
    'app.selfService.security.password.changeHint',
    '修改口令后所有设备上的会话将失效，需要重新登录。',
    'Changing the password signs out all sessions; you will need to sign in again.',
  ],
  passwordSetupHint: [
    'app.selfService.security.password.setupHint',
    '设置口令后所有设备上的会话将失效，需要重新登录。',
    'Setting the password signs out all sessions; you will need to sign in again.',
  ],
  currentPassword: [
    'app.selfService.security.password.currentPassword',
    '当前密码',
    'Current password',
  ],
  newPassword: ['app.base.pass.new', '新密码', 'New Password'],
  confirmPassword: ['app.base.pass.new.confirm', '确认新密码', 'Confirm New Password'],
  reauthChannel: ['app.selfService.security.password.channel', '验证方式', 'Verification method'],
  emailAddress: ['app.base.emailAddress', '邮箱地址', 'Email Address'],
  phoneNumber: ['app.base.phoneNumber', '手机号码', 'Phone number'],
  codeLabel: ['app.selfService.security.password.code', '验证码', 'Verification code'],
  sendCode: ['app.selfService.security.password.sendCode', '获取验证码', 'Send code'],
  codeSent: [
    'app.selfService.security.password.codeSent',
    '验证码已发送，请查收。',
    'Verification code sent.',
  ],
  codeRequired: [
    'app.selfService.security.password.codeRequired',
    '请输入验证码。',
    'Please enter the verification code.',
  ],
  changePasswordSubmit: [
    'app.selfService.security.password.changeSubmit',
    '修改口令',
    'Change password',
  ],
  setPasswordSubmit: ['app.selfService.security.password.setSubmit', '设置口令', 'Set password'],
  passwordChanged: [
    'app.selfService.security.password.changed',
    '口令已更新，请重新登录。',
    'Password updated. Please sign in again.',
  ],
  passwordSet: [
    'app.selfService.security.password.set',
    '口令已设置，请重新登录。',
    'Password set. Please sign in again.',
  ],
  passwordSaveFailed: [
    'app.selfService.security.password.saveFailed',
    '口令更新失败，请稍后重试。',
    'Failed to update password. Please try again.',
  ],
  passwordEmpty: ['app.auth.password.empty', '请输入密码。', 'Please enter a password.'],
  passwordCurrentRequired: [
    'app.auth.password.currentRequired',
    '请输入当前密码。',
    'Please enter your current password.',
  ],
  passwordNewRequired: [
    'app.auth.password.newRequired',
    '请输入新密码。',
    'Please enter a new password.',
  ],
  passwordConfirmRequired: [
    'app.auth.password.confirmRequired',
    '请再次输入新密码。',
    'Please confirm your new password.',
  ],
  passwordNotMatch: [
    'app.auth.password.notMatch',
    '两次输入的密码不一致。',
    'Passwords do not match.',
  ],
  passwordTooShort: [
    'app.auth.password.tooShort',
    '密码长度不能少于 {min} 位。',
    'Password must be at least {min} characters.',
  ],
  passwordTooLong: [
    'app.auth.password.tooLong',
    '密码长度不能超过 {max} 位。',
    'Password must be at most {max} characters.',
  ],
  passwordMatchesIdentifier: [
    'app.auth.password.matchesIdentifier',
    '密码不能与账号相同。',
    'Password must not match your account identifier.',
  ],
  sessionsTitle: ['app.selfService.sessions.title', '登录会话', 'Sessions'],
  sessionsDescription: [
    'app.selfService.sessions.description',
    '查看并管理当前账号在所有客户端上的登录会话。',
    'View and manage active sessions for this account across clients.',
  ],
  sessionsLoadFailed: [
    'app.security.sessions.loadFailed',
    '加载会话失败，请稍后重试',
    'Failed to load sessions. Please try again.',
  ],
  confirmRevoke: [
    'app.security.sessions.confirmRevoke',
    '确定要撤销该会话吗？',
    'Are you sure you want to revoke this session?',
  ],
  confirmRevokeOthers: [
    'app.security.sessions.confirmRevokeOthers',
    '确定要撤销其他设备的会话吗？',
    'Revoke all other sessions?',
  ],
  confirmRevokeAll: [
    'app.security.sessions.confirmRevokeAll',
    '确定要撤销全部会话（包括当前会话）吗？',
    'Revoke all sessions, including the current one?',
  ],
  revoked: [
    'app.security.sessions.revoked',
    '已撤销 {revoked} 个会话',
    'Revoked {revoked} session(s)',
  ],
  keepCurrent: ['app.security.sessions.keepCurrent', '保留当前会话', 'Keep current session'],
  revokeAll: ['app.security.sessions.revokeAll', '撤销全部会话', 'Revoke all sessions'],
  readOnly: [
    'app.security.sessions.readOnly',
    '只读访客不可管理登录会话',
    'Read-only visitors cannot manage sessions.',
  ],
  empty: ['app.security.sessions.empty', '暂无活跃会话', 'No active sessions'],
  revoke: ['app.security.sessions.revoke', '撤销会话', 'Revoke'],
  current: ['app.security.sessions.current', '当前', 'Current'],
  realmClient: ['app.security.sessions.realmClient', '域 / 客户端', 'Realm / Client'],
  expiresAt: ['app.security.sessions.expiresAt', '过期时间', 'Expires At'],
  absoluteExpiresAt: ['app.security.sessions.absoluteExpiresAt', '绝对过期时间', 'Absolute Expiry'],
  lastActiveAt: ['app.security.sessions.lastActiveAt', '最后活跃', 'Last Active'],
  deviceId: ['app.security.sessions.deviceId', '设备 ID', 'Device ID'],
  refresh: ['app.base.refresh', '刷新', 'Refresh'],
  createdAt: ['app.base.createdAt', '创建时间', 'Created At'],
  preferencesTitle: ['app.selfService.preferences.title', '偏好设置', 'Preferences'],
  language: ['app.base.language', '语言', 'Language'],
  darkTheme: ['app.selfService.preferences.theme', '深色模式', 'Dark mode'],
  savePreferences: ['app.selfService.preferences.save', '保存偏好', 'Save preferences'],
  preferencesSaved: [
    'app.selfService.preferences.saveSuccess',
    '偏好设置已保存',
    'Preferences saved',
  ],
  preferencesSaveFailed: [
    'app.selfService.preferences.saveFailed',
    '保存偏好设置失败，请稍后重试',
    'Failed to save preferences. Please try again.',
  ],
  logoutTitle: ['app.selfService.logout.title', '退出登录', 'Sign out'],
  logoutDescription: [
    'app.selfService.logout.description',
    '退出当前账号在所有端上的本设备会话。',
    'Sign out of the current account session on this device.',
  ],
  cancel: ['app.base.cancel', '取消', 'Cancel'],
  signout: ['app.user.signout', '退出登录', 'Sign Out'],
  signoutWarning: ['app.user.signout.warning', '确认要退出登录吗？', 'Are you sure to sign out?'],
} as const satisfies Record<string, readonly [string, string, string]>

export type SelfServiceTextKey = keyof typeof SELF_SERVICE_TEXTS

/**
 * 身份绑定发码提示：`/identity/check` 防枚举后恒接受且对已占用/已绑定标识不发码，
 * 文案必须条件式（不能声称「验证码已发送」）。暂走 `tr` 本地兜底（key 未入 seed 前
 * 不用服务端旧 `codeSent` 文案；待 sys_locale 补 key 后自动切换）。
 */
export const IDENTITY_CODE_REQUESTED_TR = [
  'app.selfService.identity.codeRequested',
  '若该标识可绑定，验证码将发送至该标识，请查收。',
  'If this identifier can be linked, a verification code will be sent to it.',
] as const

export const IDENTITY_CODE_HINT_TR = [
  'app.selfService.identity.codeHint',
  '验证码仅发送至可绑定的邮箱/手机号；若未收到，请确认该标识是否已被占用或已绑定。',
  'A code is only sent to a linkable email/phone. If it does not arrive, check whether the identifier is already in use or linked.',
] as const

export function useSelfServiceText() {
  const { tr, locale } = useAppFallbackI18n()

  function t(key: SelfServiceTextKey, params?: Record<string, unknown>): string {
    const [i18nKey, zh_CN, en_US] = SELF_SERVICE_TEXTS[key]
    return tr(i18nKey, zh_CN, en_US, params)
  }

  return { t, locale }
}
