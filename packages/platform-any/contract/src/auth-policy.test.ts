import { describe, expect, it } from 'vitest'
import {
  CARRIER_REALM_CEILING,
  carrierSupportsCap,
  carrierSupportsCapability,
  CLIENT_CAPABILITIES,
  ClientType,
  ClientTypeList,
  getDefaultAllowedLoginChannels,
  isChannelAllowedOnCarrier,
  isNativeCapability,
  LOGIN_CHANNEL_ALLOWED_REALMS,
  LOGIN_CHANNEL_POLICY,
  LoginChannel,
  QR_CONFIRM_MATRIX,
  Realm,
  REALM_POLICY,
  RealmList,
  REGISTRATION_POLICY,
  resolveChannelRegistration,
  resolveQrConfirmation,
  WalnutAdminRealmNotAllowedError,
} from './auth-policy'

/**
 * 能力 / 策略声明全矩阵：载体能力 × 上限、通道 × realm、QR 确认、注册策略。
 * 未列为 true 的组合即 false（默认拒绝）。
 */

describe('cLIENT_CAPABILITIES / CARRIER_REALM_CEILING：载体能力与静态上限', () => {
  it('四端能力声明覆盖完整', () => {
    expect(Object.keys(CLIENT_CAPABILITIES).sort()).toEqual([...ClientTypeList].sort())

    for (const clientType of ClientTypeList) {
      expect(CLIENT_CAPABILITIES[clientType].clientType).toBe(clientType)
    }
  })

  it('cAP 能力值（ADR 0044）：admin-web / admin-desktop / mobile-app 是 cap-js；miniapp 是 cap-wx', () => {
    for (const clientType of [
      ClientType.ADMIN_WEB,
      ClientType.ADMIN_DESKTOP,
      ClientType.MOBILE_APP,
    ] as const) {
      expect(carrierSupportsCap(clientType), clientType).toBe(true)
      expect(CLIENT_CAPABILITIES[clientType].capSolver).toBe('cap-js')
    }
    expect(carrierSupportsCap(ClientType.MINIAPP)).toBe(true)
    expect(CLIENT_CAPABILITIES[ClientType.MINIAPP].capSolver).toBe('cap-wx')
  })

  it('oPAQUE / QR / MFA UI 能力与静态上限矩阵', () => {
    expect(CLIENT_CAPABILITIES[ClientType.ADMIN_WEB]).toMatchObject({
      refreshToken: 'cookie',
      capSolver: 'cap-js',
      sign: 'browser',
      mfaFactorUi: true,
      qrConfirmUi: true,
      opaqueClient: true,
    })
    expect(CLIENT_CAPABILITIES[ClientType.ADMIN_DESKTOP]).toMatchObject({
      refreshToken: 'cookie',
      capSolver: 'cap-js',
      sign: 'browser',
      opaqueClient: true,
    })
    expect(CLIENT_CAPABILITIES[ClientType.MINIAPP]).toMatchObject({
      refreshToken: 'body',
      capSolver: 'cap-wx',
      sign: 'browser',
      opaqueClient: true,
      qrConfirmUi: true,
    })
    expect(CLIENT_CAPABILITIES[ClientType.MOBILE_APP]).toMatchObject({
      refreshToken: 'body',
      capSolver: 'cap-js',
      sign: 'browser',
      opaqueClient: true,
    })

    for (const clientType of ClientTypeList) {
      expect([...CARRIER_REALM_CEILING[clientType]].sort()).toEqual([...RealmList].sort())
    }
  })

  it('carrierSupportsCapability：四端 OPAQUE 能力均为 true；未知载体一律 false', () => {
    for (const clientType of ClientTypeList) {
      expect(carrierSupportsCapability(clientType, 'opaqueClient'), clientType).toBe(true)
    }
    expect(carrierSupportsCapability(ClientType.MINIAPP, 'qrConfirmUi')).toBe(true)
    expect(carrierSupportsCapability('bogus' as never, 'qrConfirmUi')).toBe(false)
    expect(carrierSupportsCapability('bogus' as never, 'opaqueClient')).toBe(false)
  })

  it('isNativeCapability：miniapp / mobile-app 为原生端（无 cookie jar）；admin 两端与未知端为 false', () => {
    expect(isNativeCapability(ClientType.MINIAPP)).toBe(true)
    expect(isNativeCapability(ClientType.MOBILE_APP)).toBe(true)
    expect(isNativeCapability(ClientType.ADMIN_WEB)).toBe(false)
    expect(isNativeCapability(ClientType.ADMIN_DESKTOP)).toBe(false)
    expect(isNativeCapability('bogus' as never)).toBe(false)
    // 判据不依赖已退役的 sign 值：四端 sign 都是 browser。
    expect(
      ClientTypeList.every((clientType) => CLIENT_CAPABILITIES[clientType].sign === 'browser'),
    ).toBe(true)
  })
})

describe('rEALM_POLICY：安全下限 / MFA / 失败语义 / 默认值', () => {
  it('admin 严格且要求 MFA setup；app floor 且默认不要求', () => {
    expect(REALM_POLICY[Realm.ADMIN]).toMatchObject({
      securityFloor: { requireDevice: true, requireSign: true, requireMfa: true },
      mfaSetupRequired: true,
      visitorMfaExempt: true,
      policyFailureMode: 'strict',
      defaultSessionTtlSeconds: 7 * 24 * 60 * 60,
      defaultRoleKey: 'defaultRole',
    })
    expect(REALM_POLICY[Realm.APP]).toMatchObject({
      securityFloor: { requireDevice: true, requireSign: true, requireMfa: false },
      mfaSetupRequired: false,
      visitorMfaExempt: true,
      policyFailureMode: 'floor',
      defaultSessionTtlSeconds: 30 * 24 * 60 * 60,
      defaultRoleKey: 'app-user',
    })
  })
})

describe('lOGIN_CHANNEL_POLICY：通道 × realm / 载体 × 能力', () => {
  it('最终矩阵：OTP/OPAQUE/QR 双域；OAuth admin；WeChat app', () => {
    expect(Object.values(LoginChannel)).toEqual(['otp', 'opaque', 'wechat', 'oauth', 'qr'])
    expect(LOGIN_CHANNEL_POLICY[LoginChannel.OTP].allowedRealms).toEqual([Realm.ADMIN, Realm.APP])
    expect(LOGIN_CHANNEL_POLICY[LoginChannel.OPAQUE].allowedRealms).toEqual([
      Realm.ADMIN,
      Realm.APP,
    ])
    expect(LOGIN_CHANNEL_POLICY[LoginChannel.QR].allowedRealms).toEqual([Realm.ADMIN, Realm.APP])
    expect(LOGIN_CHANNEL_POLICY[LoginChannel.OAUTH].allowedRealms).toEqual([Realm.ADMIN])
    expect(LOGIN_CHANNEL_POLICY[LoginChannel.WECHAT].allowedRealms).toEqual([Realm.APP])

    expect(LOGIN_CHANNEL_ALLOWED_REALMS).toEqual(
      Object.fromEntries(
        Object.values(LoginChannel).map((channel) => [
          channel,
          LOGIN_CHANNEL_POLICY[channel].allowedRealms,
        ]),
      ),
    )
  })

  it('oPAQUE 需要 opaqueClient 能力（四端均具备：miniapp 经 WXWebAssembly 适配）', () => {
    expect(isChannelAllowedOnCarrier(ClientType.ADMIN_WEB, LoginChannel.OPAQUE)).toBe(true)
    expect(isChannelAllowedOnCarrier(ClientType.ADMIN_DESKTOP, LoginChannel.OPAQUE)).toBe(true)
    expect(isChannelAllowedOnCarrier(ClientType.MOBILE_APP, LoginChannel.OPAQUE)).toBe(true)
    expect(isChannelAllowedOnCarrier(ClientType.MINIAPP, LoginChannel.OPAQUE)).toBe(true)
  })

  it('oAuth 仅 Web/桌面；WeChat 仅 miniapp；所有载体 qrConfirmUi=true', () => {
    for (const clientType of [
      ClientType.ADMIN_WEB,
      ClientType.ADMIN_DESKTOP,
      ClientType.MINIAPP,
      ClientType.MOBILE_APP,
    ] as const) {
      expect(isChannelAllowedOnCarrier(clientType, LoginChannel.QR), clientType).toBe(true)
    }

    expect(isChannelAllowedOnCarrier(ClientType.ADMIN_WEB, LoginChannel.OAUTH)).toBe(true)
    expect(isChannelAllowedOnCarrier(ClientType.ADMIN_DESKTOP, LoginChannel.OAUTH)).toBe(true)
    expect(isChannelAllowedOnCarrier(ClientType.MINIAPP, LoginChannel.OAUTH)).toBe(false)
    expect(isChannelAllowedOnCarrier(ClientType.MOBILE_APP, LoginChannel.OAUTH)).toBe(false)

    expect(isChannelAllowedOnCarrier(ClientType.MINIAPP, LoginChannel.WECHAT)).toBe(true)
    expect(isChannelAllowedOnCarrier(ClientType.MOBILE_APP, LoginChannel.WECHAT)).toBe(false)
  })

  it('默认允许通道全矩阵：按 realm × clientType 精确枚举', () => {
    const expected: Record<string, string[]> = {
      'admin:admin-web': ['otp', 'opaque', 'oauth', 'qr'],
      'admin:admin-desktop': ['otp', 'opaque', 'oauth', 'qr'],
      'admin:miniapp': ['otp', 'opaque', 'qr'],
      'admin:mobile-app': ['otp', 'opaque', 'qr'],
      'app:admin-web': ['otp', 'opaque', 'qr'],
      'app:admin-desktop': ['otp', 'opaque', 'qr'],
      'app:miniapp': ['otp', 'opaque', 'wechat', 'qr'],
      'app:mobile-app': ['otp', 'opaque', 'qr'],
    }

    for (const realm of RealmList) {
      for (const clientType of ClientTypeList) {
        expect(getDefaultAllowedLoginChannels(realm, clientType), `${realm}:${clientType}`).toEqual(
          expected[`${realm}:${clientType}`],
        )
      }
    }

    // 未知输入默认拒绝
    expect(getDefaultAllowedLoginChannels('bogus' as never, ClientType.ADMIN_WEB)).toEqual([])
    expect(getDefaultAllowedLoginChannels(Realm.ADMIN, 'bogus' as never)).toEqual([])
  })
})

describe('rEGISTRATION_POLICY / resolveChannelRegistration：默认 app、admin 不自动建号', () => {
  it('注册策略只开放 app，默认 app，adminSelfSignup=false', () => {
    expect(REGISTRATION_POLICY).toMatchObject({
      allowedRealms: [Realm.APP],
      defaultRealm: Realm.APP,
      adminSelfSignup: false,
    })
  })

  it('oTP 新账号恒落 app（无论载体），开关关闭 / 未知通道拒绝', () => {
    for (const clientType of ClientTypeList) {
      expect(
        resolveChannelRegistration({
          channel: LoginChannel.OTP,
          clientType,
          newUserSignup: true,
        }),
        clientType,
      ).toEqual({ allow: true, targetRealm: Realm.APP, reason: 'allowed' })
    }

    expect(
      resolveChannelRegistration({
        channel: LoginChannel.OTP,
        clientType: ClientType.ADMIN_WEB,
        newUserSignup: false,
      }),
    ).toEqual({ allow: false, targetRealm: Realm.APP, reason: 'signup_disabled' })

    expect(
      resolveChannelRegistration({
        channel: LoginChannel.OPAQUE,
        clientType: ClientType.ADMIN_WEB,
        newUserSignup: true,
      }),
    ).toEqual({ allow: false, targetRealm: null, reason: 'channel_not_registrable' })

    expect(
      resolveChannelRegistration({
        channel: 'bogus' as never,
        clientType: ClientType.ADMIN_WEB,
        newUserSignup: true,
      }),
    ).toEqual({ allow: false, targetRealm: null, reason: 'invalid_input' })
  })
})

describe('qR_CONFIRM_MATRIX / resolveQrConfirmation：严格同域确认', () => {
  it('矩阵：admin 目标仅 admin 确认；app 目标仅 app 确认；中立票都允许', () => {
    expect(QR_CONFIRM_MATRIX).toEqual({
      admin: { admin: true, app: false },
      app: { admin: false, app: true },
      neutral: { admin: true, app: true },
    })
  })

  it('target=admin：admin 会话允许，app 会话拒绝（realm_mismatch）；legacy allowedRealms=[admin]', () => {
    for (const clientType of ClientTypeList) {
      expect(
        resolveQrConfirmation({
          targetRealm: Realm.ADMIN,
          allowedRealms: [Realm.ADMIN],
          confirmerRealm: Realm.ADMIN,
          confirmerClientType: clientType,
        }),
        clientType,
      ).toEqual({ allow: true, reason: 'allowed' })

      expect(
        resolveQrConfirmation({
          targetRealm: Realm.ADMIN,
          allowedRealms: [Realm.ADMIN, Realm.APP],
          confirmerRealm: Realm.APP,
          confirmerClientType: clientType,
        }),
        clientType,
      ).toEqual({ allow: false, reason: 'realm_mismatch' })
    }
  })

  it('target=app：app 会话允许；admin 会话拒绝', () => {
    for (const clientType of ClientTypeList) {
      expect(
        resolveQrConfirmation({
          targetRealm: Realm.APP,
          allowedRealms: [Realm.ADMIN, Realm.APP],
          confirmerRealm: Realm.APP,
          confirmerClientType: clientType,
        }),
      ).toEqual({ allow: true, reason: 'allowed' })

      expect(
        resolveQrConfirmation({
          targetRealm: Realm.APP,
          allowedRealms: [Realm.ADMIN, Realm.APP],
          confirmerRealm: Realm.ADMIN,
          confirmerClientType: clientType,
        }),
      ).toEqual({ allow: false, reason: 'realm_mismatch' })
    }
  })

  it('target=null 中立票：两域都允许，但必须在 allowedRealms 内', () => {
    expect(
      resolveQrConfirmation({
        targetRealm: null,
        allowedRealms: [Realm.ADMIN, Realm.APP],
        confirmerRealm: Realm.APP,
        confirmerClientType: ClientType.MINIAPP,
      }),
    ).toEqual({ allow: true, reason: 'allowed' })

    expect(
      resolveQrConfirmation({
        targetRealm: null,
        allowedRealms: [Realm.ADMIN],
        confirmerRealm: Realm.APP,
        confirmerClientType: ClientType.MINIAPP,
      }),
    ).toEqual({ allow: false, reason: 'realm_not_allowed' })
  })

  it('default-deny：非法输入 / allowedRealms 不含目标 / 空 allowedRealms 一律拒绝', () => {
    expect(
      resolveQrConfirmation({
        targetRealm: Realm.APP,
        allowedRealms: [Realm.ADMIN],
        confirmerRealm: Realm.APP,
        confirmerClientType: ClientType.ADMIN_WEB,
      }),
    ).toEqual({ allow: false, reason: 'target_not_allowed' })

    expect(
      resolveQrConfirmation({
        targetRealm: null,
        allowedRealms: [],
        confirmerRealm: Realm.ADMIN,
        confirmerClientType: ClientType.ADMIN_WEB,
      }),
    ).toEqual({ allow: false, reason: 'invalid_input' })

    expect(
      resolveQrConfirmation({
        targetRealm: Realm.ADMIN,
        allowedRealms: [Realm.ADMIN],
        confirmerRealm: Realm.ADMIN,
        confirmerClientType: 'bogus' as never,
      }),
    ).toEqual({ allow: false, reason: 'invalid_input' })

    expect(
      resolveQrConfirmation({
        targetRealm: 'neutral' as never,
        allowedRealms: [Realm.ADMIN, Realm.APP],
        confirmerRealm: Realm.ADMIN,
        confirmerClientType: ClientType.ADMIN_WEB,
      }),
    ).toEqual({ allow: false, reason: 'invalid_input' })
  })
})

describe('walnutAdminRealmNotAllowedError：gate 语义保留', () => {
  it('carrier / channel 两种消息', () => {
    const carrierError = new WalnutAdminRealmNotAllowedError('carrier', Realm.APP, {
      clientType: ClientType.MINIAPP,
    })
    expect(carrierError.gate).toBe('carrier')
    expect(carrierError.message).toContain('clientType')

    const channelError = new WalnutAdminRealmNotAllowedError('channel', Realm.ADMIN, {
      channel: LoginChannel.WECHAT,
    })
    expect(channelError.gate).toBe('channel')
    expect(channelError.message).toContain('login channel')
  })
})
