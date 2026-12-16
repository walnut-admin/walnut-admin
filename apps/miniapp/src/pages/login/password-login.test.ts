import type { AuthCapabilities } from '@/api/auth-capabilities'
import { describe, expect, it } from 'vitest'
import {
  canSubmitPasswordLogin,
  isPasswordModeAvailable,
  resolveInitialLoginMode,
} from './password-login'

const CAPS: AuthCapabilities = {
  carrier: {
    clientType: 'miniapp',
    refreshToken: 'body',
    capSolver: 'cap-wx',
    sign: 'session',
    mfaFactorUi: true,
    qrConfirmUi: true,
    opaqueClient: true,
  },
  channels: {
    otp: {
      sms: { enabled: true, sendEnabled: true, configured: true },
      email: { enabled: true, sendEnabled: true, configured: true },
    },
    opaque: { enabled: true },
    qr: { enabled: true },
    oauth: { enabled: false, providers: { google: false, github: false, gitee: false } },
    wechat: { enabled: false, legacy: true },
  },
  registration: { allowed: true, targetRealm: 'app', allowedRealms: ['app'] },
}

describe('登录页密码模式纯逻辑', () => {
  it('能力可用才展示密码入口；未加载 / opaqueClient=false / 开关关闭都隐藏', () => {
    expect(isPasswordModeAvailable(CAPS)).toBe(true)
    expect(isPasswordModeAvailable(null)).toBe(false)
    expect(
      isPasswordModeAvailable({
        ...CAPS,
        carrier: { ...CAPS.carrier, opaqueClient: false },
      }),
    ).toBe(false)
    expect(
      isPasswordModeAvailable({
        ...CAPS,
        channels: { ...CAPS.channels, opaque: { enabled: false } },
      }),
    ).toBe(false)
  })

  it('默认模式：OTP 全不可用且密码可用 → password；否则 otp', () => {
    expect(
      resolveInitialLoginMode({ otpHasSelectableChannel: false, passwordAvailable: true }),
    ).toBe('password')
    expect(
      resolveInitialLoginMode({ otpHasSelectableChannel: true, passwordAvailable: true }),
    ).toBe('otp')
    expect(
      resolveInitialLoginMode({ otpHasSelectableChannel: false, passwordAvailable: false }),
    ).toBe('otp')
  })

  it('提交前置：协议 + 非空账号 + 非空口令 + 非 loading', () => {
    expect(
      canSubmitPasswordLogin({
        agreed: true,
        identifier: 'alice',
        password: 'x',
        loading: false,
      }),
    ).toBe(true)
    expect(
      canSubmitPasswordLogin({ agreed: false, identifier: 'alice', password: 'x', loading: false }),
    ).toBe(false)
    expect(
      canSubmitPasswordLogin({ agreed: true, identifier: '  ', password: 'x', loading: false }),
    ).toBe(false)
    expect(
      canSubmitPasswordLogin({
        agreed: true,
        identifier: 'alice',
        password: '   ',
        loading: false,
      }),
    ).toBe(false)
    expect(
      canSubmitPasswordLogin({ agreed: true, identifier: 'alice', password: 'x', loading: true }),
    ).toBe(false)
  })
})
