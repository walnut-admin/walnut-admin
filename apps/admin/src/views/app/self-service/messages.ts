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
  passwordPlaceholder: [
    'app.selfService.security.passwordPlaceholder',
    '口令设置与修改将在后续版本提供，请暂时使用验证码登录。',
    'Password setup and change will be available in a later version; use OTP sign-in for now.',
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
  signout: ['app.user.signout', '退出登录', 'Sign Out'],
  signoutWarning: ['app.user.signout.warning', '确认要退出登录吗？', 'Are you sure to sign out?'],
} as const satisfies Record<string, readonly [string, string, string]>

export type SelfServiceTextKey = keyof typeof SELF_SERVICE_TEXTS

export function useSelfServiceText() {
  const { tr, locale } = useAppFallbackI18n()

  function t(key: SelfServiceTextKey, params?: Record<string, unknown>): string {
    const [i18nKey, zh_CN, en_US] = SELF_SERVICE_TEXTS[key]
    return tr(i18nKey, zh_CN, en_US, params)
  }

  return { t, locale }
}
