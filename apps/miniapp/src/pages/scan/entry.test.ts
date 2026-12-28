import type { AuthCapabilities } from '@/api/auth-capabilities'
import { describe, expect, it } from 'vitest'
import { MINIAPP_QR_CONFIRM_ENABLED, shouldShowQrEntry } from './entry'

function capabilities(qrConfirmUi: boolean): AuthCapabilities {
  return {
    carrier: {
      clientType: 'miniapp',
      refreshToken: 'body',
      capSolver: null,
      sign: 'session',
      mfaFactorUi: true,
      qrConfirmUi,
      opaqueClient: false,
    },
    channels: {
      otp: {
        sms: { enabled: true, sendEnabled: true, configured: true },
        email: { enabled: false, sendEnabled: false, configured: false },
      },
      opaque: { enabled: false },
      qr: { enabled: true },
      oauth: {
        enabled: false,
        providers: { google: false, github: false, gitee: false },
      },
      wechat: { enabled: false, legacy: true },
    },
    registration: {
      allowed: false,
      defaultRoleKey: null,
    },
  }
}

describe('扫码入口显隐', () => {
  it('本地 feature flag 默认关闭（联调 / 演示开关）', () => {
    expect(MINIAPP_QR_CONFIRM_ENABLED).toBe(false)
  })

  it('已认证 + 服务端声明载体具备扫码确认 UI 能力时显示入口', () => {
    expect(shouldShowQrEntry({ authenticated: true, capabilities: capabilities(true) })).toBe(true)
  })

  it('未认证时即使能力 / feature 允许也不显示', () => {
    expect(shouldShowQrEntry({ authenticated: false, capabilities: capabilities(true) })).toBe(
      false,
    )
    expect(
      shouldShowQrEntry({
        authenticated: false,
        featureEnabled: true,
        capabilities: capabilities(true),
      }),
    ).toBe(false)
  })

  it('服务端能力关闭或缺失时统一 fail-closed', () => {
    expect(shouldShowQrEntry({ authenticated: true, capabilities: capabilities(false) })).toBe(
      false,
    )
    expect(shouldShowQrEntry({ authenticated: true })).toBe(false)
    expect(shouldShowQrEntry({ authenticated: true, capabilities: null })).toBe(false)
  })

  it('本地 feature flag 可在已认证时强制开启联调入口', () => {
    expect(
      shouldShowQrEntry({
        authenticated: true,
        featureEnabled: true,
        capabilities: capabilities(false),
      }),
    ).toBe(true)
  })
})
