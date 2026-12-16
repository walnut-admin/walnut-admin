import type { AuthCapabilities } from '@/api/auth-capabilities'
import { Realm } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { MINIAPP_QR_CONFIRM_ENABLED, shouldShowQrEntry } from './entry'

function capabilities(qrEnabled: boolean): AuthCapabilities {
  return {
    carrier: {
      clientType: 'miniapp',
      refreshToken: 'body',
      capSolver: null,
      sign: 'session',
      mfaFactorUi: true,
      qrConfirmUi: true,
      opaqueClient: false,
    },
    channels: {
      otp: {
        sms: { enabled: true, sendEnabled: true, configured: true },
        email: { enabled: false, sendEnabled: false, configured: false },
      },
      opaque: { enabled: false },
      qr: { enabled: qrEnabled },
      oauth: {
        enabled: false,
        providers: { google: false, github: false, gitee: false },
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

describe('扫码入口显隐', () => {
  it('本地 feature flag 默认关闭（联调 / 演示开关）', () => {
    expect(MINIAPP_QR_CONFIRM_ENABLED).toBe(false)
  })

  it('能力探测开启 qr 通道时，admin 与 app 会话都显示入口', () => {
    expect(shouldShowQrEntry({ realm: Realm.ADMIN, capabilities: capabilities(true) })).toBe(true)
    expect(shouldShowQrEntry({ realm: Realm.APP, capabilities: capabilities(true) })).toBe(true)
  })

  it('能力探测关闭 qr 通道时，admin / app 都不显示', () => {
    expect(shouldShowQrEntry({ realm: Realm.ADMIN, capabilities: capabilities(false) })).toBe(false)
    expect(shouldShowQrEntry({ realm: Realm.APP, capabilities: capabilities(false) })).toBe(false)
  })

  it('capabilities 未提供 / 探测失败时：admin 保持旧可见性，app 默认隐藏（fail-closed）', () => {
    expect(shouldShowQrEntry({ realm: Realm.ADMIN })).toBe(true)
    expect(shouldShowQrEntry({ realm: Realm.ADMIN, capabilities: null })).toBe(true)
    expect(shouldShowQrEntry({ realm: Realm.APP })).toBe(false)
    expect(shouldShowQrEntry({ realm: Realm.APP, capabilities: null })).toBe(false)
  })

  it('app realm / 未知 realm 且无能力 / feature 允许时不显示', () => {
    expect(shouldShowQrEntry({ realm: Realm.APP })).toBe(false)
    expect(shouldShowQrEntry({ realm: undefined })).toBe(false)
    expect(shouldShowQrEntry({})).toBe(false)
  })

  it('能力探测 / feature flag 任一允许时显示（联调口 / 兼容旧调用）', () => {
    expect(shouldShowQrEntry({ realm: Realm.APP, featureEnabled: true })).toBe(true)
    expect(shouldShowQrEntry({ realm: Realm.APP, capabilityAllowed: true })).toBe(true)
    expect(
      shouldShowQrEntry({
        realm: Realm.APP,
        capabilityAllowed: true,
        capabilities: capabilities(false),
      }),
    ).toBe(false)
  })
})
