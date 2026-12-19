import type {
  IWalnutAdminAuthCapabilitiesSettings,
  IWalnutAdminAuthResolverPolicyInput,
} from '../auth-policy.resolver'
import { ClientType, createDefaultClientPolicy, LoginChannel, Realm } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  resolveAuthCapabilities,
  resolveCapabilityObligation,
  resolveLoginEntry,
  resolveMfaDecision,
  resolveMfaSetupRequiredByPolicy,
  resolveObligationDecision,
  resolveQrConfirmationDecision,
  resolveRegistration,
  resolveSignChannelMode,
  toPolicySnapshot,
} from '../auth-policy.resolver'

/**
 * 纯函数 resolver 全矩阵：realm × clientType × channel、策略收窄 / 读失败、
 * 注册、QR 确认、MFA floor/visitor/require_mfa_setup、CAP/Sign/Device 义务、能力视图。
 * 默认拒绝未知输入；策略行只能收窄静态声明。
 */

const ALL_CLIENTS = [
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.MINIAPP,
  ClientType.MOBILE_APP,
] as const
const ALL_CHANNELS = [
  LoginChannel.OTP,
  LoginChannel.OPAQUE,
  LoginChannel.WECHAT,
  LoginChannel.OAUTH,
  LoginChannel.QR,
] as const

function policyInput(
  realm: typeof Realm.ADMIN | typeof Realm.APP,
  clientType: (typeof ALL_CLIENTS)[number],
  patch: Partial<ReturnType<typeof createDefaultClientPolicy>> = {},
  readFailed = false,
): IWalnutAdminAuthResolverPolicyInput {
  return {
    policy: toPolicySnapshot({ ...createDefaultClientPolicy(realm, clientType), ...patch }),
    readFailed,
  }
}

describe('resolver · 登录入口全矩阵', () => {
  it('静态矩阵：realm × clientType × channel 精确匹配最终声明', () => {
    for (const realm of [Realm.ADMIN, Realm.APP] as const) {
      for (const clientType of ALL_CLIENTS) {
        for (const channel of ALL_CHANNELS) {
          const decision = resolveLoginEntry({ realm, clientType, channel })

          // 期望：载体上限（四端双域）∩ 通道 allowedRealms ∩ 载体能力/端类型
          let expected = true
          if (channel === LoginChannel.OAUTH)
            expected =
              realm === Realm.ADMIN &&
              (clientType === ClientType.ADMIN_WEB || clientType === ClientType.ADMIN_DESKTOP)
          else if (channel === LoginChannel.WECHAT)
            expected = realm === Realm.APP && clientType === ClientType.MINIAPP
          // OPAQUE：四端均具备 opaqueClient（miniapp 经 WXWebAssembly 适配）→ 双域全载体

          expect(decision.allow, `${realm}:${clientType}:${channel}`).toBe(expected)

          if (!expected) {
            expect(decision.code).toBe(40137)
            expect(decision.gate).toBe('channel')
          }
        }
      }
    }
  })

  it('未知输入默认拒绝（invalid / bogus channel / bogus client）', () => {
    expect(
      resolveLoginEntry({
        realm: 'bogus' as never,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
      }),
    ).toMatchObject({ allow: false, code: 40137 })

    expect(
      resolveLoginEntry({
        realm: Realm.ADMIN,
        clientType: 'bogus' as never,
        channel: LoginChannel.OTP,
      }),
    ).toMatchObject({ allow: false, code: 40137 })

    expect(
      resolveLoginEntry({
        realm: Realm.ADMIN,
        clientType: ClientType.ADMIN_WEB,
        channel: 'bogus' as never,
      }),
    ).toMatchObject({ allow: false, code: 40137 })
  })

  it('策略行只能收窄：status=false / allowedLoginChannels=[] / 白名单 / readFailed', () => {
    // 默认 admin-web admin：OTP / OPAQUE / OAUTH / QR 允许
    for (const channel of [
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.OAUTH,
      LoginChannel.QR,
    ] as const) {
      expect(
        resolveLoginEntry({
          realm: Realm.ADMIN,
          clientType: ClientType.ADMIN_WEB,
          channel,
          policy: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB),
        }).allow,
        channel,
      ).toBe(true)
    }

    // status=false
    expect(
      resolveLoginEntry({
        realm: Realm.ADMIN,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
        policy: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, { status: false }),
      }),
    ).toMatchObject({ allow: false, code: 40122, reason: 'policy_disabled' })

    // 显式 [] 禁用全部通道
    for (const channel of [
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.OAUTH,
      LoginChannel.QR,
    ] as const) {
      expect(
        resolveLoginEntry({
          realm: Realm.ADMIN,
          clientType: ClientType.ADMIN_WEB,
          channel,
          policy: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, { allowedLoginChannels: [] }),
        }),
        channel,
      ).toMatchObject({ allow: false, code: 40122, reason: 'policy_disabled' })
    }

    // 白名单收窄（仅 otp）：opaque 被拒
    expect(
      resolveLoginEntry({
        realm: Realm.ADMIN,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OPAQUE,
        policy: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, {
          allowedLoginChannels: [LoginChannel.OTP],
        }),
      }),
    ).toMatchObject({ allow: false, reason: 'policy_disabled' })

    // 白名单不能扩大静态矩阵：WeChat 在 admin-web admin 仍被拒（静态矩阵先于策略行）
    expect(
      resolveLoginEntry({
        realm: Realm.ADMIN,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.WECHAT,
        policy: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, {
          allowedLoginChannels: [LoginChannel.WECHAT],
        }),
      }),
    ).toMatchObject({ allow: false, code: 40137 })

    // readFailed fail-closed 40122
    expect(
      resolveLoginEntry({
        realm: Realm.ADMIN,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
        policy: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, {}, true),
      }),
    ).toMatchObject({ allow: false, code: 40122, reason: 'policy_read_failed' })
  })

  it('p0 占位：(app, admin-web / admin-desktop) 静态上限放开但行停用 → 40122', () => {
    for (const clientType of [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const) {
      expect(
        resolveLoginEntry({
          realm: Realm.APP,
          clientType,
          channel: LoginChannel.OTP,
          policy: policyInput(Realm.APP, clientType, { status: false }),
        }),
      ).toMatchObject({ allow: false, code: 40122, reason: 'policy_disabled' })
    }
  })

  it('miniapp × OPAQUE 允许（WXWebAssembly 适配后具备 opaqueClient 能力）', () => {
    for (const realm of [Realm.ADMIN, Realm.APP] as const) {
      expect(
        resolveLoginEntry({
          realm,
          clientType: ClientType.MINIAPP,
          channel: LoginChannel.OPAQUE,
          policy: policyInput(realm, ClientType.MINIAPP, {
            allowedLoginChannels: [LoginChannel.OPAQUE],
          }),
        }),
      ).toEqual({ allow: true, reason: 'allowed' })
    }
  })
})

describe('resolver · 注册策略', () => {
  it('所有载体 OTP 新账号恒落 app（adminSignup=true 也不建 admin）', () => {
    for (const clientType of ALL_CLIENTS) {
      expect(
        resolveRegistration({
          channel: LoginChannel.OTP,
          clientType,
          newUserSignup: true,
          adminSignup: true,
          policy: policyInput(Realm.APP, clientType),
        }),
        clientType,
      ).toEqual({
        allow: true,
        targetRealm: Realm.APP,
        reason: 'allowed',
        code: undefined,
      })
    }
  })

  it('admin-web / admin-desktop 的 app 策略行停用（占位行）→ 40122；app 启用后允许落 app', () => {
    for (const clientType of [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const) {
      expect(
        resolveRegistration({
          channel: LoginChannel.OTP,
          clientType,
          newUserSignup: true,
          adminSignup: true,
          policy: policyInput(Realm.APP, clientType, { status: false }),
        }),
      ).toMatchObject({
        allow: false,
        targetRealm: Realm.APP,
        reason: 'policy_disabled',
        code: 40122,
      })

      expect(
        resolveRegistration({
          channel: LoginChannel.OTP,
          clientType,
          newUserSignup: true,
          adminSignup: true,
          policy: policyInput(Realm.APP, clientType),
        }),
      ).toMatchObject({ allow: true, targetRealm: Realm.APP })
    }
  })

  it('开关关闭 / 未知通道 / 策略读失败 / 策略白名单不含 otp', () => {
    expect(
      resolveRegistration({
        channel: LoginChannel.OTP,
        clientType: ClientType.MINIAPP,
        newUserSignup: false,
      }),
    ).toMatchObject({ allow: false, reason: 'signup_disabled', code: 40108 })

    expect(
      resolveRegistration({
        channel: LoginChannel.OPAQUE,
        clientType: ClientType.MOBILE_APP,
        newUserSignup: true,
      }),
    ).toMatchObject({ allow: false, reason: 'channel_not_registrable', code: 40108 })

    expect(
      resolveRegistration({
        channel: LoginChannel.OTP,
        clientType: ClientType.MINIAPP,
        newUserSignup: true,
        policy: policyInput(Realm.APP, ClientType.MINIAPP, {}, true),
      }),
    ).toMatchObject({ allow: false, reason: 'policy_read_failed', code: 40122 })

    expect(
      resolveRegistration({
        channel: LoginChannel.OTP,
        clientType: ClientType.MINIAPP,
        newUserSignup: true,
        policy: policyInput(Realm.APP, ClientType.MINIAPP, {
          allowedLoginChannels: [LoginChannel.QR],
        }),
      }),
    ).toMatchObject({ allow: false, reason: 'policy_disabled', code: 40122 })

    expect(
      resolveRegistration({
        channel: LoginChannel.OTP,
        clientType: 'bogus' as never,
        newUserSignup: true,
      }),
    ).toMatchObject({ allow: false, reason: 'invalid_input', code: 40108 })
  })
})

describe('resolver · QR 确认矩阵', () => {
  it('target × confirmer realm × 四端：严格同域 / 中立票双域 / 旧票 admin-only', () => {
    for (const confirmerClientType of ALL_CLIENTS) {
      for (const confirmerRealm of [Realm.ADMIN, Realm.APP] as const) {
        expect(
          resolveQrConfirmationDecision({
            targetRealm: Realm.ADMIN,
            allowedRealms: [Realm.ADMIN],
            confirmerRealm,
            confirmerClientType,
          }).allow,
          `admin/${confirmerRealm}/${confirmerClientType}`,
        ).toBe(confirmerRealm === Realm.ADMIN)

        expect(
          resolveQrConfirmationDecision({
            targetRealm: Realm.APP,
            allowedRealms: [Realm.ADMIN, Realm.APP],
            confirmerRealm,
            confirmerClientType,
          }).allow,
          `app/${confirmerRealm}/${confirmerClientType}`,
        ).toBe(confirmerRealm === Realm.APP)

        expect(
          resolveQrConfirmationDecision({
            targetRealm: null,
            allowedRealms: [Realm.ADMIN, Realm.APP],
            confirmerRealm,
            confirmerClientType,
          }).allow,
          `neutral/${confirmerRealm}/${confirmerClientType}`,
        ).toBe(true)
      }
    }

    // 旧 v1 票 fail-safe：allowedRealms=['admin'] 的中立/目标 app 都会被拒
    expect(
      resolveQrConfirmationDecision({
        targetRealm: Realm.APP,
        allowedRealms: [Realm.ADMIN],
        confirmerRealm: Realm.APP,
        confirmerClientType: ClientType.MINIAPP,
      }),
    ).toMatchObject({ allow: false, reason: 'target_not_allowed' })
  })
})

describe('resolver · MFA floor / visitor / require_mfa_setup / failure mode', () => {
  const visitor = ['visitor'] as const

  it('admin strict：默认 requireMfa=false 时 visitor 豁免；requireMfa=true 时不豁免；setup 仍 required', () => {
    const policy = policyInput(Realm.ADMIN, ClientType.ADMIN_WEB)
    const decision = resolveMfaDecision({
      realm: Realm.ADMIN,
      clientType: ClientType.ADMIN_WEB,
      effectiveRoleNames: visitor,
      policy,
    })

    expect(decision).toMatchObject({
      requireMfa: false,
      requireMfaSetup: true,
      visitorExempt: true,
      failureMode: 'strict',
    })

    const forced = resolveMfaDecision({
      realm: Realm.ADMIN,
      clientType: ClientType.ADMIN_WEB,
      effectiveRoleNames: visitor,
      policy: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, { requireMfa: true }),
    })
    expect(forced).toMatchObject({ requireMfa: true, requireMfaSetup: true, visitorExempt: false })
  })

  it('admin 策略读失败 / 未装配 / status=false → strict fail-closed（即使 effective=visitor）', () => {
    for (const policy of [
      null,
      policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, {}, true),
      policyInput(Realm.ADMIN, ClientType.MINIAPP, { status: false }),
    ]) {
      const decision = resolveMfaDecision({
        realm: Realm.ADMIN,
        clientType: ClientType.ADMIN_WEB,
        effectiveRoleNames: visitor,
        policy,
      })
      expect(decision.requireMfa).toBe(true)
      expect(decision.requireMfaSetup).toBe(true)
      expect(decision.visitorExempt).toBe(false)
    }
  })

  it('app floor：读失败 / 未装配 → MFA fail-closed（requireMfa + requireMfaSetup，visitor 不豁免）', () => {
    for (const policy of [null, policyInput(Realm.APP, ClientType.MINIAPP, {}, true)]) {
      const decision = resolveMfaDecision({
        realm: Realm.APP,
        clientType: ClientType.MINIAPP,
        effectiveRoleNames: visitor,
        policy,
      })
      expect(decision.requireMfa).toBe(true)
      // 未绑 MFA 的 app 用户必须被 40114 拦住（不能只靠 requireMfa=true）
      expect(decision.requireMfaSetup).toBe(true)
      expect(decision.visitorExempt).toBe(false)
      expect(decision.failureMode).toBe('floor')
    }
  })

  it('app floor：status=false 维持非读失败基线（requireMfa=false；visitor 可豁免）', () => {
    const decision = resolveMfaDecision({
      realm: Realm.APP,
      clientType: ClientType.MINIAPP,
      effectiveRoleNames: visitor,
      policy: policyInput(Realm.APP, ClientType.MINIAPP, { status: false }),
    })
    expect(decision.requireMfa).toBe(false)
    expect(decision.requireMfaSetup).toBe(false)
    expect(decision.visitorExempt).toBe(true)
    expect(decision.failureMode).toBe('floor')
  })

  it('app 正常策略 require_mfa=false → 按显式配置（不要求 MFA / setup）', () => {
    const decision = resolveMfaDecision({
      realm: Realm.APP,
      clientType: ClientType.MINIAPP,
      effectiveRoleNames: ['admin'],
      policy: policyInput(Realm.APP, ClientType.MINIAPP, {
        requireMfa: false,
        requireMfaSetup: false,
      }),
    })
    expect(decision).toMatchObject({
      requireMfa: false,
      requireMfaSetup: false,
      visitorExempt: false,
      policyUnavailable: false,
    })
  })

  it('require_mfa_setup 端级覆盖：app 行显式 true → 未绑定会被拦；app require_mfa=true 同样要求 setup', () => {
    const setup = resolveMfaDecision({
      realm: Realm.APP,
      clientType: ClientType.MOBILE_APP,
      effectiveRoleNames: ['admin'],
      policy: policyInput(Realm.APP, ClientType.MOBILE_APP, { requireMfaSetup: true }),
    })
    expect(setup).toMatchObject({ requireMfa: false, requireMfaSetup: true, visitorExempt: false })

    const required = resolveMfaDecision({
      realm: Realm.APP,
      clientType: ClientType.MOBILE_APP,
      effectiveRoleNames: ['admin'],
      policy: policyInput(Realm.APP, ClientType.MOBILE_APP, { requireMfa: true }),
    })
    expect(required).toMatchObject({ requireMfa: true, requireMfaSetup: true })
  })

  it('visitor 豁免只在 effective 集合恰为 visitor（null / 空 / 含其他角色均不豁免）', () => {
    const policy = policyInput(Realm.ADMIN, ClientType.ADMIN_WEB)
    for (const roles of [null, [], ['visitor', 'admin'], ['admin']] as const) {
      expect(
        resolveMfaDecision({
          realm: Realm.ADMIN,
          clientType: ClientType.ADMIN_WEB,
          effectiveRoleNames: roles,
          policy,
        }).visitorExempt,
        JSON.stringify(roles),
      ).toBe(false)
    }
  })
})

describe('resolver · CAP / Sign / Device 义务与能力', () => {
  it('签名通道四端统一 browser-style（匿名/已登录同一 browser 分支；旧 session 不再返回）', () => {
    expect(resolveSignChannelMode(ClientType.ADMIN_WEB)).toBe('anonymous')
    expect(resolveSignChannelMode(ClientType.ADMIN_DESKTOP)).toBe('anonymous')
    expect(resolveSignChannelMode(ClientType.MINIAPP)).toBe('anonymous')
    expect(resolveSignChannelMode(ClientType.MOBILE_APP)).toBe('anonymous')
    expect(resolveSignChannelMode('bogus' as never)).toBe('anonymous')
  })

  it('cAP 义务：admin-web 默认 requireCap=true；策略关闭时跳过；读失败 fail-closed', () => {
    const base = resolveObligationDecision({
      realm: Realm.ADMIN,
      clientType: ClientType.ADMIN_WEB,
      occurrence: 'cap',
      policy: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB),
    })
    expect(base).toMatchObject({ required: true, source: 'client-policy', reason: 'allowed' })

    const off = resolveObligationDecision({
      realm: Realm.ADMIN,
      clientType: ClientType.ADMIN_WEB,
      occurrence: 'cap',
      policy: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, { requireCap: false }),
    })
    expect(off).toMatchObject({ required: false, reason: 'allowed' })

    const failed = resolveObligationDecision({
      realm: Realm.APP,
      clientType: ClientType.MINIAPP,
      occurrence: 'cap',
      policy: policyInput(Realm.APP, ClientType.MINIAPP, {}, true),
    })
    expect(failed).toMatchObject({
      required: true,
      source: 'policy-failure',
      reason: 'policy_read_failed',
    })

    const disabled = resolveObligationDecision({
      realm: Realm.ADMIN,
      clientType: ClientType.ADMIN_WEB,
      occurrence: 'cap',
      policy: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, { status: false }),
    })
    expect(disabled).toMatchObject({
      required: true,
      policyDisabled: true,
      reason: 'policy_disabled',
    })
  })

  it('sign / Device：策略关闭跳过；读失败按 floor / strict 都不放行（floor 仍要求 device/sign）', () => {
    for (const occurrence of ['sign', 'device'] as const) {
      const key = occurrence === 'sign' ? 'requireSign' : 'requireDevice'

      expect(
        resolveObligationDecision({
          realm: Realm.APP,
          clientType: ClientType.MINIAPP,
          occurrence,
          policy: policyInput(Realm.APP, ClientType.MINIAPP, { [key]: false }),
        }).required,
      ).toBe(false)

      expect(
        resolveObligationDecision({
          realm: Realm.APP,
          clientType: ClientType.MINIAPP,
          occurrence,
          policy: policyInput(Realm.APP, ClientType.MINIAPP, {}, true),
        }).required,
        occurrence,
      ).toBe(true)
    }
  })

  it('cAP 能力可满足性：四端都有 capSolver（miniapp 为 cap-wx）→ 恒可满足；未知载体不可满足', () => {
    for (const clientType of ALL_CLIENTS) {
      expect(resolveCapabilityObligation(clientType, true), clientType).toEqual({
        satisfiable: true,
        carrierSupportsCap: true,
        required: true,
      })
      expect(resolveCapabilityObligation(clientType, false).satisfiable, clientType).toBe(true)
    }

    expect(resolveCapabilityObligation('bogus' as never, true)).toEqual({
      satisfiable: false,
      carrierSupportsCap: false,
      required: true,
    })
  })
})

describe('resolver · 统一能力视图（公开、布尔 / 枚举）', () => {
  const settings: IWalnutAdminAuthCapabilitiesSettings = {
    otp: {
      email: { enabled: true, sendEnabled: true, configured: true, newUserSignup: true },
      sms: { enabled: false, sendEnabled: false, configured: false, newUserSignup: false },
    },
    opaque: { enabled: true },
    qr: { enabled: true },
    oauth: { providers: { google: true, github: false, gitee: false } },
    wechat: { enabled: true },
  }

  it('admin-web：载体能力齐全；admin 行启用时 OTP/OPAQUE/QR/OAuth 可用；app 占位行关闭 → 注册不可用', () => {
    const caps = resolveAuthCapabilities({
      clientType: ClientType.ADMIN_WEB,
      settings,
      policies: {
        admin: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB),
        app: policyInput(Realm.APP, ClientType.ADMIN_WEB, { status: false }),
      },
    })

    expect(caps.carrier).toMatchObject({
      clientType: 'admin-web',
      refreshToken: 'cookie',
      capSolver: 'cap-js',
      sign: 'browser',
      mfaFactorUi: true,
      qrConfirmUi: true,
      opaqueClient: true,
    })
    expect(caps.channels.otp.email).toEqual({ enabled: true, sendEnabled: true, configured: true })
    expect(caps.channels.otp.sms.enabled).toBe(false)
    expect(caps.channels.opaque.enabled).toBe(true)
    expect(caps.channels.qr.enabled).toBe(true)
    expect(caps.channels.oauth).toEqual({
      enabled: true,
      providers: { google: true, github: false, gitee: false },
    })
    expect(caps.channels.wechat.enabled).toBe(false)
    expect(caps.registration).toEqual({
      allowed: false,
      targetRealm: 'app',
      allowedRealms: ['app'],
    })
  })

  it('admin-web 启用 (app, admin-web) 行 → 注册可用；策略白名单关闭 opaque → opaque 不可用', () => {
    const caps = resolveAuthCapabilities({
      clientType: ClientType.ADMIN_WEB,
      settings,
      policies: {
        admin: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, {
          allowedLoginChannels: [LoginChannel.OTP, LoginChannel.QR],
        }),
        app: policyInput(Realm.APP, ClientType.ADMIN_WEB, {
          allowedLoginChannels: [LoginChannel.OTP, LoginChannel.QR],
        }),
      },
    })

    expect(caps.channels.opaque.enabled).toBe(false)
    expect(caps.channels.otp.email.enabled).toBe(true)
    expect(caps.channels.qr.enabled).toBe(true)
    expect(caps.registration.allowed).toBe(true)
  })

  it('miniapp：carrier capSolver=cap-wx / opaqueClient=true → opaque 可用；wechat 可用；不暴露 password 字段', () => {
    const caps = resolveAuthCapabilities({
      clientType: ClientType.MINIAPP,
      settings,
      policies: {
        admin: policyInput(Realm.ADMIN, ClientType.MINIAPP),
        app: policyInput(Realm.APP, ClientType.MINIAPP),
      },
    })

    expect(caps.carrier).toMatchObject({
      clientType: 'miniapp',
      capSolver: 'cap-wx',
      opaqueClient: true,
    })
    expect(caps.channels.opaque.enabled).toBe(true)
    expect(caps.channels.wechat.enabled).toBe(true)
    expect(caps.channels.oauth.enabled).toBe(false)
    expect(caps.registration.allowed).toBe(true)
    expect('password' in caps.channels).toBe(false)
  })

  it('策略读取失败 fail-closed：所有通道不可用、注册不可用', () => {
    const caps = resolveAuthCapabilities({
      clientType: ClientType.ADMIN_WEB,
      settings,
      policies: {
        admin: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB, {}, true),
        app: policyInput(Realm.APP, ClientType.ADMIN_WEB, {}, true),
      },
    })

    expect(caps.channels.otp.email.enabled).toBe(false)
    expect(caps.channels.otp.sms.enabled).toBe(false)
    expect(caps.channels.opaque.enabled).toBe(false)
    expect(caps.channels.qr.enabled).toBe(false)
    expect(caps.channels.oauth.enabled).toBe(false)
    expect(caps.channels.wechat.enabled).toBe(false)
    expect(caps.registration.allowed).toBe(false)
  })

  it('未知 clientType 回落默认 admin-web（公开探测不抛错）', () => {
    const caps = resolveAuthCapabilities({
      clientType: 'bogus' as never,
      settings,
      policies: {
        admin: policyInput(Realm.ADMIN, ClientType.ADMIN_WEB),
        app: policyInput(Realm.APP, ClientType.ADMIN_WEB),
      },
    })
    expect(caps.carrier.clientType).toBe('admin-web')
  })
})

describe('resolver · resolveMfaSetupRequiredByPolicy（AT UX hint 单一判据）', () => {
  it.each([
    [false, false, false],
    [true, false, true],
    [false, true, true],
    [true, true, true],
  ] as const)('requireMfa=%s requireMfaSetup=%s → %s', (requireMfa, requireMfaSetup, expected) => {
    expect(resolveMfaSetupRequiredByPolicy({ requireMfa, requireMfaSetup })).toBe(expected)
  })
})
