import { describe, expect, it } from 'vitest'
import {
  carrierSupportsCap,
  carrierSupportsCapability,
  CLIENT_CAPABILITIES,
  ClientType,
  ClientTypeList,
  getDefaultAllowedLoginChannels,
  isChannelAllowedOnCarrier,
  isNativeCapability,
  LOGIN_CHANNEL_POLICY,
  LoginChannel,
  PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
  REGISTRATION_POLICY,
  resolveChannelRegistration,
  resolveQrConfirmation,
} from './auth-policy'

/**
 * 载体能力 / 登录通道 / 注册策略全矩阵：按 clientType 与通道能力判定；默认拒绝未知输入。
 */

describe('cLIENT_CAPABILITIES：载体能力声明', () => {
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

  it('oPAQUE / QR / MFA UI 能力矩阵', () => {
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

describe('lOGIN_CHANNEL_POLICY：通道 × 载体能力', () => {
  it('通道集合与载体上限：OTP / OPAQUE / QR 四端；OAuth 仅 Web/桌面；WeChat 仅 miniapp', () => {
    expect(Object.values(LoginChannel)).toEqual(['otp', 'opaque', 'wechat', 'oauth', 'qr'])

    for (const channel of [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR] as const) {
      for (const clientType of ClientTypeList) {
        expect(isChannelAllowedOnCarrier(clientType, channel), `${channel}:${clientType}`).toBe(
          true,
        )
      }
    }

    expect(isChannelAllowedOnCarrier(ClientType.ADMIN_WEB, LoginChannel.OAUTH)).toBe(true)
    expect(isChannelAllowedOnCarrier(ClientType.ADMIN_DESKTOP, LoginChannel.OAUTH)).toBe(true)
    expect(isChannelAllowedOnCarrier(ClientType.MINIAPP, LoginChannel.OAUTH)).toBe(false)
    expect(isChannelAllowedOnCarrier(ClientType.MOBILE_APP, LoginChannel.OAUTH)).toBe(false)

    expect(isChannelAllowedOnCarrier(ClientType.MINIAPP, LoginChannel.WECHAT)).toBe(true)
    for (const clientType of [
      ClientType.ADMIN_WEB,
      ClientType.ADMIN_DESKTOP,
      ClientType.MOBILE_APP,
    ] as const) {
      expect(isChannelAllowedOnCarrier(clientType, LoginChannel.WECHAT), clientType).toBe(false)
    }
  })

  it('oPAQUE 需要 opaqueClient 能力（四端均具备：miniapp 经 WXWebAssembly 适配）', () => {
    for (const clientType of ClientTypeList) {
      expect(isChannelAllowedOnCarrier(clientType, LoginChannel.OPAQUE), clientType).toBe(true)
    }
  })

  it('所有载体 qrConfirmUi=true；未知载体 / 通道默认拒绝', () => {
    for (const clientType of ClientTypeList) {
      expect(LOGIN_CHANNEL_POLICY[LoginChannel.QR].requiredCarrierCapabilities, clientType).toEqual(
        ['qrConfirmUi'],
      )
    }
    expect(isChannelAllowedOnCarrier('bogus' as never, LoginChannel.OTP)).toBe(false)
    expect(isChannelAllowedOnCarrier(ClientType.ADMIN_WEB, 'bogus' as never)).toBe(false)
  })

  it('默认允许通道全矩阵：按 clientType 枚举', () => {
    const expected: Record<string, string[]> = {
      'admin-web': ['otp', 'opaque', 'oauth', 'qr'],
      'admin-desktop': ['otp', 'opaque', 'oauth', 'qr'],
      miniapp: ['otp', 'opaque', 'wechat', 'qr'],
      'mobile-app': ['otp', 'opaque', 'qr'],
    }

    for (const clientType of ClientTypeList) {
      expect(getDefaultAllowedLoginChannels(clientType), clientType).toEqual(expected[clientType])
    }

    // 未知输入默认拒绝
    expect(getDefaultAllowedLoginChannels('bogus' as never)).toEqual([])
  })
})

describe('rEGISTRATION_POLICY / resolveChannelRegistration：公共注册默认最低权限角色', () => {
  it('默认角色为最低权限角色，管理角色不允许自助注册', () => {
    expect(PUBLIC_SIGNUP_DEFAULT_ROLE_KEY).toBe('app-user')
    expect(REGISTRATION_POLICY).toEqual({
      defaultRoleKey: PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
      adminSelfSignup: false,
    })
  })

  it('oTP 面向四端公共注册，成功时返回默认最低权限角色', () => {
    for (const clientType of ClientTypeList) {
      expect(
        resolveChannelRegistration({
          channel: LoginChannel.OTP,
          clientType,
          newUserSignup: true,
        }),
        clientType,
      ).toEqual({
        allow: true,
        defaultRoleKey: PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
        reason: 'allowed',
      })
    }
  })

  it('动态开关关闭时拒绝，但仍声明通道可用的默认角色', () => {
    expect(
      resolveChannelRegistration({
        channel: LoginChannel.OTP,
        clientType: ClientType.ADMIN_WEB,
        newUserSignup: false,
      }),
    ).toEqual({
      allow: false,
      defaultRoleKey: PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
      reason: 'signup_disabled',
    })
  })

  it('微信仅 miniapp 可注册；OPAQUE / OAuth / QR 不在静态自助注册矩阵', () => {
    expect(
      resolveChannelRegistration({
        channel: LoginChannel.WECHAT,
        clientType: ClientType.MINIAPP,
        newUserSignup: true,
      }),
    ).toEqual({
      allow: true,
      defaultRoleKey: PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
      reason: 'allowed',
    })

    for (const channel of [LoginChannel.WECHAT, LoginChannel.OAUTH] as const) {
      expect(
        resolveChannelRegistration({
          channel,
          clientType: ClientType.ADMIN_WEB,
          newUserSignup: true,
        }),
        channel,
      ).toEqual({ allow: false, defaultRoleKey: null, reason: 'channel_not_registrable' })
    }

    for (const channel of [LoginChannel.OPAQUE, LoginChannel.QR] as const) {
      expect(
        resolveChannelRegistration({
          channel,
          clientType: ClientType.ADMIN_WEB,
          newUserSignup: true,
        }),
        channel,
      ).toEqual({ allow: false, defaultRoleKey: null, reason: 'channel_not_registrable' })
    }
  })

  it('非法通道 / 载体默认拒绝', () => {
    expect(
      resolveChannelRegistration({
        channel: 'bogus' as never,
        clientType: ClientType.ADMIN_WEB,
        newUserSignup: true,
      }),
    ).toEqual({ allow: false, defaultRoleKey: null, reason: 'invalid_input' })

    expect(
      resolveChannelRegistration({
        channel: LoginChannel.OTP,
        clientType: 'bogus' as never,
        newUserSignup: true,
      }),
    ).toEqual({ allow: false, defaultRoleKey: null, reason: 'invalid_input' })
  })
})

describe('resolveQrConfirmation：确认端能力规则', () => {
  it('四端都具备 qrConfirmUi，均可作为确认端', () => {
    for (const clientType of ClientTypeList) {
      expect(resolveQrConfirmation({ confirmerClientType: clientType }), clientType).toEqual({
        allow: true,
        reason: 'allowed',
      })
    }
  })

  it('default-deny：非法载体拒绝', () => {
    expect(resolveQrConfirmation({ confirmerClientType: 'bogus' as never })).toEqual({
      allow: false,
      reason: 'invalid_input',
    })
  })
})
