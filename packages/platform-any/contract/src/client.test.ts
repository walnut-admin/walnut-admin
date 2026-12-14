import { describe, expect, it } from 'vitest'
import {
  assertCarrierAllowsRealm,
  assertChannelAllowsRealm,
  CLIENT_PROFILES,
  ClientType,
  ClientTypeList,
  createDefaultClientPolicy,
  DefaultAbsoluteTtlSeconds,
  DefaultClientType,
  getClientProfile,
  getRealmByClientType,
  getRegistrationRealm,
  LOGIN_CHANNEL_ALLOWED_REALMS,
  LoginChannel,
  Realm,
  REALM_SECURITY_FLOOR,
  WalnutAdminRealmNotAllowedError,
} from './client'

/**
 * K7c：账号 realm 放开的载体矩阵（载体画像 / 通道允许域 / realm floor + 默认策略）。
 * miniapp / mobile-app 可承载 admin 与 app；新账号注册域仍是 app；旧管理员 APP 载体已移除。
 */

describe('载体画像 CLIENT_PROFILES：四端矩阵', () => {
  it('覆盖全部 ClientType，且与 ClientTypeList 一一对应', () => {
    expect(Object.keys(CLIENT_PROFILES).sort()).toEqual([...ClientTypeList].sort())

    for (const clientType of ClientTypeList) {
      expect(CLIENT_PROFILES[clientType].clientType).toBe(clientType)
    }
  })

  it('admin-mobile 不再是合法 clientType（K7c 移除）', () => {
    expect(Object.values(ClientType)).not.toContain('admin-mobile')
    expect(ClientTypeList).toEqual([
      ClientType.ADMIN_WEB,
      ClientType.ADMIN_DESKTOP,
      ClientType.MINIAPP,
      ClientType.MOBILE_APP,
    ])
    expect(Object.hasOwn(CLIENT_PROFILES, 'admin-mobile')).toBe(false)
    expect(getClientProfile('admin-mobile' as never)).toBe(CLIENT_PROFILES[DefaultClientType])
  })

  it('admin-web：cookie RT + cap-js + browser 签名 + 可 MFA / QR', () => {
    expect(CLIENT_PROFILES[ClientType.ADMIN_WEB]).toEqual({
      clientType: ClientType.ADMIN_WEB,
      refreshToken: 'cookie',
      cap: 'cap-js',
      sign: 'browser',
      mfaVerify: true,
      qrConfirm: true,
      allowedRealms: [Realm.ADMIN],
      registrationRealm: Realm.ADMIN,
    })
  })

  it('admin-desktop：cookie RT + 无 CAP + browser 签名 + 可 MFA / QR', () => {
    expect(CLIENT_PROFILES[ClientType.ADMIN_DESKTOP]).toEqual({
      clientType: ClientType.ADMIN_DESKTOP,
      refreshToken: 'cookie',
      cap: null,
      sign: 'browser',
      mfaVerify: true,
      qrConfirm: true,
      allowedRealms: [Realm.ADMIN],
      registrationRealm: Realm.ADMIN,
    })
  })

  it('miniapp / mobile-app：body RT + 无 CAP + session 签名 + 可 MFA / QR，可承载 admin 与 app', () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      expect(CLIENT_PROFILES[clientType]).toEqual({
        clientType,
        refreshToken: 'body',
        cap: null,
        sign: 'session',
        mfaVerify: true,
        qrConfirm: true,
        allowedRealms: [Realm.APP, Realm.ADMIN],
        // 管理员账号登录不改变新账号注册域：匿名 / 新用户仍注册成 app 账号
        registrationRealm: Realm.APP,
      })
    }
  })

  it('getClientProfile：已知端返回画像，非法端回落默认端（admin-web）', () => {
    expect(getClientProfile(ClientType.MINIAPP)).toBe(CLIENT_PROFILES[ClientType.MINIAPP])
    expect(getClientProfile('bogus' as never)).toBe(CLIENT_PROFILES[DefaultClientType])
  })

  it('getRegistrationRealm：新账号默认域 = 载体注册域', () => {
    expect(getRegistrationRealm(ClientType.ADMIN_WEB)).toBe(Realm.ADMIN)
    expect(getRegistrationRealm(ClientType.ADMIN_DESKTOP)).toBe(Realm.ADMIN)
    expect(getRegistrationRealm(ClientType.MINIAPP)).toBe(Realm.APP)
    expect(getRegistrationRealm(ClientType.MOBILE_APP)).toBe(Realm.APP)
    expect(getRegistrationRealm('bogus' as never)).toBe(Realm.ADMIN)
  })
})

describe('登录通道允许域 LOGIN_CHANNEL_ALLOWED_REALMS：矩阵', () => {
  it('otp 通道同时服务 admin / app；其余通道单域', () => {
    expect(LOGIN_CHANNEL_ALLOWED_REALMS).toEqual({
      [LoginChannel.OTP]: [Realm.ADMIN, Realm.APP],
      [LoginChannel.OPAQUE]: [Realm.ADMIN],
      [LoginChannel.APP_PASSWORD]: [Realm.APP],
      [LoginChannel.WECHAT]: [Realm.APP],
      [LoginChannel.OAUTH]: [Realm.ADMIN],
      [LoginChannel.QR]: [Realm.ADMIN],
    })
  })
})

describe('assertCarrierAllowsRealm：载体允许域', () => {
  it('admin 账号在 admin-web / admin-desktop / miniapp / mobile-app 载体放行', () => {
    for (const clientType of ClientTypeList) {
      expect(() => assertCarrierAllowsRealm(Realm.ADMIN, clientType)).not.toThrow()
    }
  })

  it('app 账号在 miniapp / mobile-app 载体放行', () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      expect(() => assertCarrierAllowsRealm(Realm.APP, clientType)).not.toThrow()
    }
  })

  it('app 账号走 admin-web / admin-desktop → 抛 carrier 域不匹配', () => {
    for (const clientType of [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const) {
      expect(() => assertCarrierAllowsRealm(Realm.APP, clientType)).toThrow(
        WalnutAdminRealmNotAllowedError,
      )
    }

    try {
      assertCarrierAllowsRealm(Realm.APP, ClientType.ADMIN_WEB)
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminRealmNotAllowedError)
      expect((error as WalnutAdminRealmNotAllowedError).gate).toBe('carrier')
      expect((error as WalnutAdminRealmNotAllowedError).realm).toBe(Realm.APP)
      expect((error as WalnutAdminRealmNotAllowedError).clientType).toBe(ClientType.ADMIN_WEB)
    }
  })
})

describe('assertChannelAllowsRealm：登录通道允许域', () => {
  it('otp 对 admin / app 都放行', () => {
    expect(() => assertChannelAllowsRealm(Realm.ADMIN, LoginChannel.OTP)).not.toThrow()
    expect(() => assertChannelAllowsRealm(Realm.APP, LoginChannel.OTP)).not.toThrow()
  })

  it('opaque / oauth / qr 只服务 admin', () => {
    for (const channel of [LoginChannel.OPAQUE, LoginChannel.OAUTH, LoginChannel.QR] as const) {
      expect(() => assertChannelAllowsRealm(Realm.ADMIN, channel)).not.toThrow()
      expect(() => assertChannelAllowsRealm(Realm.APP, channel)).toThrow(
        WalnutAdminRealmNotAllowedError,
      )
    }
  })

  it('app-password / wechat 只服务 app', () => {
    for (const channel of [LoginChannel.APP_PASSWORD, LoginChannel.WECHAT] as const) {
      expect(() => assertChannelAllowsRealm(Realm.APP, channel)).not.toThrow()

      try {
        assertChannelAllowsRealm(Realm.ADMIN, channel)
        throw new Error('expected assertChannelAllowsRealm to throw')
      } catch (error) {
        expect(error).toBeInstanceOf(WalnutAdminRealmNotAllowedError)
        expect((error as WalnutAdminRealmNotAllowedError).gate).toBe('channel')
        expect((error as WalnutAdminRealmNotAllowedError).channel).toBe(channel)
      }
    }
  })
})

describe('realm 安全下限 REALM_SECURITY_FLOOR：realm 安全下限（K7b/K7c）', () => {
  it('admin 域要求 MFA / device / sign；app 域保持既有基线', () => {
    expect(REALM_SECURITY_FLOOR[Realm.ADMIN]).toEqual({
      requireDevice: true,
      requireSign: true,
      requireMfa: true,
    })
    expect(REALM_SECURITY_FLOOR[Realm.APP]).toEqual({
      requireDevice: true,
      requireSign: true,
      requireMfa: false,
    })
  })

  it('admin native（miniapp / mobile-app）默认 MFA / device / sign 为真；CAP 只随载体的 cap 通道', () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      expect(createDefaultClientPolicy(Realm.ADMIN, clientType)).toMatchObject({
        realm: Realm.ADMIN,
        clientType,
        requireDevice: true,
        requireSign: true,
        requireMfa: true,
        requireCap: false,
        maxSessions: 5,
      })
    }
  })

  it('admin-web / admin-desktop 保留既有档位（对二者零变化）', () => {
    expect(createDefaultClientPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)).toMatchObject({
      requireDevice: true,
      requireSign: true,
      requireMfa: false,
      requireCap: true,
      maxSessions: 5,
    })
    expect(createDefaultClientPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)).toMatchObject({
      requireMfa: false,
      requireCap: false,
      maxSessions: 5,
    })
  })

  it('app realm 保持基线：miniapp / mobile-app 不要求 MFA / CAP', () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      expect(createDefaultClientPolicy(Realm.APP, clientType)).toMatchObject({
        realm: Realm.APP,
        clientType,
        requireDevice: true,
        requireSign: true,
        requireMfa: false,
        requireCap: false,
      })
    }
  })

  it('绝对 TTL 默认按 realm：admin 7 天 / app 30 天', () => {
    expect(DefaultAbsoluteTtlSeconds[Realm.ADMIN]).toBe(7 * 24 * 60 * 60)
    expect(DefaultAbsoluteTtlSeconds[Realm.APP]).toBe(30 * 24 * 60 * 60)
  })
})

describe('getRealmByClientType：历史解释保留（仅注册 / 匿名入口）', () => {
  it('既有映射保持不变（注册默认 / 历史数据的兼容入口）', () => {
    expect(getRealmByClientType(ClientType.ADMIN_WEB)).toBe(Realm.ADMIN)
    expect(getRealmByClientType(ClientType.ADMIN_DESKTOP)).toBe(Realm.ADMIN)
    expect(getRealmByClientType(ClientType.MINIAPP)).toBe(Realm.APP)
    expect(getRealmByClientType(ClientType.MOBILE_APP)).toBe(Realm.APP)
  })
})
