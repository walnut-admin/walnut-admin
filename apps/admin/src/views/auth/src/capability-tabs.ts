import type { AuthCapabilities } from '@/api/auth/capabilities'

/**
 * 登录页能力视图：优先消费 `GET /auth/capabilities`，在探测未完成 / 失败时回落到
 * 既有 public settings，避免登录页空白（与改造前行为一致）。
 *
 * 设备登录没有能力端点字段，始终保留 public settings 口径。
 */
export interface AuthLoginSettingsFallback {
  opaqueEnabled?: boolean
  opaqueForgetEnabled?: boolean
  phoneEnabled?: boolean
  emailEnabled?: boolean
  qrcodeEnabled?: boolean
  googleEnabled?: boolean
  githubEnabled?: boolean
  giteeEnabled?: boolean
  deviceLoginEnabled?: boolean
}

export interface AuthLoginCapabilityView {
  opaque: boolean
  sms: boolean
  email: boolean
  qr: boolean
  oauth: boolean
  google: boolean
  github: boolean
  gitee: boolean
  forgetPassword: boolean
  deviceLogin: boolean
}

export type AuthLoginTab = 'opaque' | 'SMS' | 'email' | 'QR'

const LOGIN_TAB_ORDER: readonly AuthLoginTab[] = ['opaque', 'SMS', 'email', 'QR']

function fallbackView(settings: AuthLoginSettingsFallback): AuthLoginCapabilityView {
  const opaque = settings.opaqueEnabled === true
  return {
    opaque,
    sms: settings.phoneEnabled === true,
    email: settings.emailEnabled === true,
    qr: settings.qrcodeEnabled === true,
    oauth:
      settings.googleEnabled === true ||
      settings.githubEnabled === true ||
      settings.giteeEnabled === true,
    google: settings.googleEnabled === true,
    github: settings.githubEnabled === true,
    gitee: settings.giteeEnabled === true,
    forgetPassword: settings.opaqueForgetEnabled === true,
    deviceLogin: settings.deviceLoginEnabled === true,
  }
}

/**
 * 把统一能力映射为登录入口开关：capabilities 可用时以它为准；失败 / 未加载时回落
 * public settings；forget 归属 OPAQUE 流程；deviceLogin 始终读 public settings。
 */
export function mapAuthCapabilitiesToLoginView(
  capabilities: AuthCapabilities | null | undefined,
  settings: AuthLoginSettingsFallback,
): AuthLoginCapabilityView {
  if (capabilities === null || capabilities === undefined) {
    return fallbackView(settings)
  }

  const channels = capabilities.channels
  const opaque = channels.opaque.enabled === true
  const oauth = channels.oauth.enabled === true

  return {
    opaque,
    sms: channels.otp.sms.enabled === true,
    email: channels.otp.email.enabled === true,
    qr: channels.qr.enabled === true,
    oauth,
    google: oauth && channels.oauth.providers.google === true,
    github: oauth && channels.oauth.providers.github === true,
    gitee: oauth && channels.oauth.providers.gitee === true,
    forgetPassword: opaque && settings.opaqueForgetEnabled === true,
    deviceLogin: settings.deviceLoginEnabled === true,
  }
}

export function isAuthTabEnabled(tab: string, view: AuthLoginCapabilityView): boolean {
  if (tab === 'opaque') return view.opaque
  if (tab === 'SMS') return view.sms
  if (tab === 'email') return view.email
  if (tab === 'QR') return view.qr
  return false
}

/**
 * 按能力挑一个真实可用的 tab（opaque → SMS → email，可选兜底 QR）。
 * 一个都没有时留在 opaque（与改造前 `default-value` 口径一致）。
 */
export function pickEnabledAuthTab(view: AuthLoginCapabilityView, includeQr = true): AuthLoginTab {
  for (const tab of LOGIN_TAB_ORDER) {
    if (tab === 'QR' && !includeQr) continue
    if (isAuthTabEnabled(tab, view)) return tab
  }

  return 'opaque'
}
