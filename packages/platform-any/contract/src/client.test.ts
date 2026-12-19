import { describe, expect, it } from 'vitest'
import {
  assertCarrierAllowsRealm,
  assertChannelAllowsRealm,
  CLIENT_PROFILES,
  ClientPolicyOnNewLogin,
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
 * 兼容画像 / 通道矩阵 / realm floor + 默认策略。
 * admin-web / admin-desktop 上限扩为 [admin, app]；注册默认域全部为 app
 * （由 REGISTRATION_POLICY 决定，不再从载体画像推导）。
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

  it('admin-web：cookie RT + cap-js + browser 签名 + 可 MFA / QR，静态上限 admin + app', () => {
    expect(CLIENT_PROFILES[ClientType.ADMIN_WEB]).toEqual({
      clientType: ClientType.ADMIN_WEB,
      refreshToken: 'cookie',
      cap: 'cap-js',
      sign: 'browser',
      mfaVerify: true,
      qrConfirm: true,
      allowedRealms: [Realm.ADMIN, Realm.APP],
    })
  })

  it('admin-desktop：cookie RT + cap-js + browser 签名 + 可 MFA / QR，静态上限 admin + app', () => {
    expect(CLIENT_PROFILES[ClientType.ADMIN_DESKTOP]).toEqual({
      clientType: ClientType.ADMIN_DESKTOP,
      refreshToken: 'cookie',
      cap: 'cap-js',
      sign: 'browser',
      mfaVerify: true,
      qrConfirm: true,
      allowedRealms: [Realm.ADMIN, Realm.APP],
    })
  })

  it('miniapp：body RT + cap-wx（WXWebAssembly 适配）+ session 签名 + 可 MFA / QR，静态上限 admin + app', () => {
    expect(CLIENT_PROFILES[ClientType.MINIAPP]).toEqual({
      clientType: ClientType.MINIAPP,
      refreshToken: 'body',
      cap: 'cap-wx',
      sign: 'session',
      mfaVerify: true,
      qrConfirm: true,
      allowedRealms: [Realm.ADMIN, Realm.APP],
    })
  })

  it('mobile-app：body RT + cap-js + session 签名 + 可 MFA / QR，静态上限 admin + app', () => {
    expect(CLIENT_PROFILES[ClientType.MOBILE_APP]).toEqual({
      clientType: ClientType.MOBILE_APP,
      refreshToken: 'body',
      cap: 'cap-js',
      sign: 'session',
      mfaVerify: true,
      qrConfirm: true,
      allowedRealms: [Realm.ADMIN, Realm.APP],
    })
  })

  it('getClientProfile：已知端返回画像，非法端回落默认端（admin-web）', () => {
    expect(getClientProfile(ClientType.MINIAPP)).toBe(CLIENT_PROFILES[ClientType.MINIAPP])
    expect(getClientProfile('bogus' as never)).toBe(CLIENT_PROFILES[DefaultClientType])
  })

  it('getRegistrationRealm：新账号默认域恒为 app（来自 REGISTRATION_POLICY）', () => {
    expect(getRegistrationRealm(ClientType.ADMIN_WEB)).toBe(Realm.APP)
    expect(getRegistrationRealm(ClientType.ADMIN_DESKTOP)).toBe(Realm.APP)
    expect(getRegistrationRealm(ClientType.MINIAPP)).toBe(Realm.APP)
    expect(getRegistrationRealm(ClientType.MOBILE_APP)).toBe(Realm.APP)
    expect(getRegistrationRealm('bogus' as never)).toBe(Realm.APP)
    expect(getRegistrationRealm()).toBe(Realm.APP)
  })
})

describe('登录通道允许域 LOGIN_CHANNEL_ALLOWED_REALMS：矩阵', () => {
  it('otp / opaque / qr 双域；oauth admin；wechat app', () => {
    expect(LOGIN_CHANNEL_ALLOWED_REALMS).toEqual({
      [LoginChannel.OTP]: [Realm.ADMIN, Realm.APP],
      [LoginChannel.OPAQUE]: [Realm.ADMIN, Realm.APP],
      [LoginChannel.WECHAT]: [Realm.APP],
      [LoginChannel.OAUTH]: [Realm.ADMIN],
      [LoginChannel.QR]: [Realm.ADMIN, Realm.APP],
    })
  })
})

describe('assertCarrierAllowsRealm：载体上限（默认拒绝未知输入）', () => {
  it('admin 账号在四端载体放行', () => {
    for (const clientType of ClientTypeList) {
      expect(() => assertCarrierAllowsRealm(Realm.ADMIN, clientType)).not.toThrow()
    }
  })

  it('app 账号在四端载体放行（admin-web / admin-desktop 上限已放开）', () => {
    for (const clientType of ClientTypeList) {
      expect(() => assertCarrierAllowsRealm(Realm.APP, clientType)).not.toThrow()
    }
  })

  it('未知载体 / realm → carrier 域不匹配', () => {
    expect(() => assertCarrierAllowsRealm(Realm.APP, 'bogus' as never)).toThrow(
      WalnutAdminRealmNotAllowedError,
    )
    expect(() => assertCarrierAllowsRealm('bogus' as never, ClientType.ADMIN_WEB)).toThrow(
      WalnutAdminRealmNotAllowedError,
    )

    try {
      assertCarrierAllowsRealm(Realm.APP, 'bogus' as never)
      throw new Error('expected assertCarrierAllowsRealm to throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminRealmNotAllowedError)
      expect((error as WalnutAdminRealmNotAllowedError).gate).toBe('carrier')
      expect((error as WalnutAdminRealmNotAllowedError).realm).toBe(Realm.APP)
      expect((error as WalnutAdminRealmNotAllowedError).clientType).toBe('bogus')
    }
  })
})

describe('assertChannelAllowsRealm：登录通道允许域', () => {
  it('otp / opaque / qr 对 admin / app 都放行', () => {
    for (const channel of [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR] as const) {
      expect(() => assertChannelAllowsRealm(Realm.ADMIN, channel)).not.toThrow()
      expect(() => assertChannelAllowsRealm(Realm.APP, channel)).not.toThrow()
    }
  })

  it('oauth 只服务 admin', () => {
    expect(() => assertChannelAllowsRealm(Realm.ADMIN, LoginChannel.OAUTH)).not.toThrow()
    expect(() => assertChannelAllowsRealm(Realm.APP, LoginChannel.OAUTH)).toThrow(
      WalnutAdminRealmNotAllowedError,
    )
  })

  it('wechat 只服务 app', () => {
    expect(() => assertChannelAllowsRealm(Realm.APP, LoginChannel.WECHAT)).not.toThrow()

    try {
      assertChannelAllowsRealm(Realm.ADMIN, LoginChannel.WECHAT)
      throw new Error('expected assertChannelAllowsRealm to throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminRealmNotAllowedError)
      expect((error as WalnutAdminRealmNotAllowedError).gate).toBe('channel')
      expect((error as WalnutAdminRealmNotAllowedError).channel).toBe(LoginChannel.WECHAT)
    }
  })

  it('给定载体时同时校验载体能力（miniapp 经 WXWebAssembly 适配后具备 opaqueClient）', () => {
    expect(() =>
      assertChannelAllowsRealm(Realm.APP, LoginChannel.OPAQUE, ClientType.MOBILE_APP),
    ).not.toThrow()
    expect(() =>
      assertChannelAllowsRealm(Realm.APP, LoginChannel.OPAQUE, ClientType.MINIAPP),
    ).not.toThrow()
    // 非法载体仍被能力闸拒绝
    expect(() =>
      assertChannelAllowsRealm(Realm.APP, LoginChannel.OPAQUE, 'bogus' as never),
    ).toThrow(WalnutAdminRealmNotAllowedError)
  })

  it('未知通道 / realm → 拒绝', () => {
    expect(() => assertChannelAllowsRealm(Realm.ADMIN, 'bogus' as never)).toThrow(
      WalnutAdminRealmNotAllowedError,
    )
    expect(() => assertChannelAllowsRealm('bogus' as never, LoginChannel.OTP)).toThrow(
      WalnutAdminRealmNotAllowedError,
    )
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

  it('admin native（miniapp / mobile-app）默认 MFA / device / sign 为真；CAP 随 capSolver 能力（均要求）', () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      expect(createDefaultClientPolicy(Realm.ADMIN, clientType)).toMatchObject({
        realm: Realm.ADMIN,
        clientType,
        requireDevice: true,
        requireSign: true,
        requireMfa: true,
        requireCap: true,
        requireMfaSetup: true,
        maxSessions: 5,
        onNewLogin: 'replace',
        replaceScope: 'same_client',
      })
    }
  })

  it('默认新登录策略：同端新设备 replace / same_client（同账号同 clientType 只保留最新一台设备）', () => {
    for (const realm of [Realm.ADMIN, Realm.APP] as const) {
      for (const clientType of [
        ClientType.ADMIN_WEB,
        ClientType.ADMIN_DESKTOP,
        ClientType.MINIAPP,
        ClientType.MOBILE_APP,
      ] as const) {
        expect(
          createDefaultClientPolicy(realm, clientType),
          `${realm}:${clientType}`,
        ).toMatchObject({
          onNewLogin: 'replace',
          replaceScope: 'same_client',
          // replace 不消费这两个字段；保留旧默认供显式 reject / allow 使用。
          allowConcurrent: true,
          maxSessions: 5,
        })
      }
    }
    // 旧策略选项保留（不是删除枚举，只是改默认）
    expect(Object.values(ClientPolicyOnNewLogin).sort()).toEqual(['allow', 'reject', 'replace'])
  })

  it('admin-web / admin-desktop 都要求标准 CAP（ADR 0044）；admin-desktop 不再无 CAP', () => {
    expect(createDefaultClientPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)).toMatchObject({
      requireDevice: true,
      requireSign: true,
      requireMfa: false,
      requireCap: true,
      requireMfaSetup: true,
      maxSessions: 5,
    })
    expect(createDefaultClientPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)).toMatchObject({
      requireDevice: true,
      requireSign: true,
      requireMfa: false,
      requireCap: true,
      requireMfaSetup: true,
      maxSessions: 5,
    })
  })

  it('app realm 保持 MFA 基线；四端均具备 capSolver → 默认都要求 CAP', () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      expect(createDefaultClientPolicy(Realm.APP, clientType)).toMatchObject({
        realm: Realm.APP,
        clientType,
        requireDevice: true,
        requireSign: true,
        requireMfa: false,
        requireCap: true,
        requireMfaSetup: false,
      })
    }
  })

  it('默认 allowedLoginChannels 按 (realm, clientType) 静态推导', () => {
    expect(
      createDefaultClientPolicy(Realm.ADMIN, ClientType.ADMIN_WEB).allowedLoginChannels,
    ).toEqual([LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.OAUTH, LoginChannel.QR])
    expect(createDefaultClientPolicy(Realm.ADMIN, ClientType.MINIAPP).allowedLoginChannels).toEqual(
      [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR],
    )
    expect(createDefaultClientPolicy(Realm.APP, ClientType.MINIAPP).allowedLoginChannels).toEqual([
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.WECHAT,
      LoginChannel.QR,
    ])
    expect(
      createDefaultClientPolicy(Realm.APP, ClientType.MOBILE_APP).allowedLoginChannels,
    ).toEqual([LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR])
    expect(createDefaultClientPolicy(Realm.APP, ClientType.ADMIN_WEB).allowedLoginChannels).toEqual(
      [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR],
    )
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
