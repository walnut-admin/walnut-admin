import type { AuthCapabilities } from '@/api/auth/capabilities'
import { describe, expect, it } from 'vitest'
import {
  isAuthTabEnabled,
  mapAuthCapabilitiesToLoginView,
  pickEnabledAuthTab,
} from '../capability-tabs'

function makeCapabilities(
  overrides: {
    opaque?: boolean
    sms?: boolean
    email?: boolean
    qr?: boolean
    oauth?: boolean
    google?: boolean
    github?: boolean
    gitee?: boolean
  } = {},
): AuthCapabilities {
  return {
    carrier: {
      clientType: 'admin-web',
      refreshToken: 'cookie',
      capSolver: 'cap-js',
      sign: 'browser',
      mfaFactorUi: true,
      qrConfirmUi: true,
      opaqueClient: true,
    },
    channels: {
      otp: {
        sms: { enabled: overrides.sms ?? false, sendEnabled: false, configured: false },
        email: { enabled: overrides.email ?? false, sendEnabled: false, configured: false },
      },
      opaque: { enabled: overrides.opaque ?? false },
      qr: { enabled: overrides.qr ?? false },
      oauth: {
        enabled: overrides.oauth ?? false,
        providers: {
          google: overrides.google ?? false,
          github: overrides.github ?? false,
          gitee: overrides.gitee ?? false,
        },
      },
      wechat: { enabled: false, legacy: true },
    },
    registration: {
      allowed: false,
      targetRealm: null,
      allowedRealms: ['app'],
    },
  }
}

const SETTINGS_ALL_ON = {
  opaqueEnabled: true,
  opaqueForgetEnabled: true,
  phoneEnabled: true,
  emailEnabled: true,
  qrcodeEnabled: true,
  googleEnabled: true,
  githubEnabled: true,
  giteeEnabled: true,
  deviceLoginEnabled: true,
}

describe('auth login capability mapping', () => {
  it('capabilities 可用时以统一能力为准，不再受旧 public settings 干扰', () => {
    const view = mapAuthCapabilitiesToLoginView(
      makeCapabilities({ opaque: true, email: true, qr: true, oauth: true, github: true }),
      { ...SETTINGS_ALL_ON, phoneEnabled: false, googleEnabled: false },
    )

    expect(view).toMatchObject({
      opaque: true,
      sms: false,
      email: true,
      qr: true,
      oauth: true,
      github: true,
      google: false,
      gitee: false,
      forgetPassword: true,
      deviceLogin: true,
    })
  })

  it('oauth provider 需要 channels.oauth.enabled 与 provider 同时为真', () => {
    const disabled = mapAuthCapabilitiesToLoginView(
      makeCapabilities({ oauth: false, google: true, github: true, gitee: true }),
      SETTINGS_ALL_ON,
    )
    expect(disabled).toMatchObject({ google: false, github: false, gitee: false })

    const enabled = mapAuthCapabilitiesToLoginView(
      makeCapabilities({ oauth: true, google: true, gitee: true }),
      SETTINGS_ALL_ON,
    )
    expect(enabled).toMatchObject({ google: true, github: false, gitee: true })
  })

  it('forgetPassword 归属 OPAQUE：opaque 关闭时隐藏；deviceLogin 保持 public settings', () => {
    const noOpaque = mapAuthCapabilitiesToLoginView(makeCapabilities({ opaque: false }), {
      ...SETTINGS_ALL_ON,
      deviceLoginEnabled: false,
    })
    expect(noOpaque.forgetPassword).toBe(false)
    expect(noOpaque.deviceLogin).toBe(false)
  })

  it('capabilities 未加载 / 失败时回落 public settings', () => {
    for (const capabilities of [null, undefined]) {
      expect(mapAuthCapabilitiesToLoginView(capabilities, SETTINGS_ALL_ON)).toEqual({
        opaque: true,
        sms: true,
        email: true,
        qr: true,
        oauth: true,
        google: true,
        github: true,
        gitee: true,
        forgetPassword: true,
        deviceLogin: true,
      })
    }

    expect(mapAuthCapabilitiesToLoginView(null, {})).toEqual({
      opaque: false,
      sms: false,
      email: false,
      qr: false,
      oauth: false,
      google: false,
      github: false,
      gitee: false,
      forgetPassword: false,
      deviceLogin: false,
    })
  })
})

describe('login tab picker', () => {
  const baseView = {
    opaque: false,
    sms: false,
    email: false,
    qr: false,
    oauth: false,
    google: false,
    github: false,
    gitee: false,
    forgetPassword: false,
    deviceLogin: false,
  }

  it('按 opaque → SMS → email → QR 顺序选第一个可用 tab', () => {
    expect(pickEnabledAuthTab({ ...baseView, opaque: true, sms: true })).toBe('opaque')
    expect(pickEnabledAuthTab({ ...baseView, sms: true, email: true })).toBe('SMS')
    expect(pickEnabledAuthTab({ ...baseView, email: true, qr: true })).toBe('email')
    expect(pickEnabledAuthTab({ ...baseView, qr: true })).toBe('QR')
    expect(pickEnabledAuthTab(baseView)).toBe('opaque')
  })

  it('includeQr=false 时跳过 QR 兜底，改选前一个可用入口', () => {
    expect(pickEnabledAuthTab({ ...baseView, email: true, qr: true }, false)).toBe('email')
    expect(pickEnabledAuthTab({ ...baseView, qr: true }, false)).toBe('opaque')
  })

  it('isAuthTabEnabled 与 view 标志一致，未知 tab 返回 false', () => {
    const view = { ...baseView, opaque: true, sms: true, email: true, qr: true }
    for (const tab of ['opaque', 'SMS', 'email', 'QR'] as const) {
      expect(isAuthTabEnabled(tab, view)).toBe(true)
    }
    expect(isAuthTabEnabled('unknown', view)).toBe(false)
    expect(isAuthTabEnabled('QR', { ...baseView, qr: false })).toBe(false)
  })
})
