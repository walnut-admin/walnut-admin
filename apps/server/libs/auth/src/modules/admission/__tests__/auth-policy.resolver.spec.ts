import type {
  IWalnutAdminAuthCapabilitiesSettings,
  IWalnutAdminAuthResolverPolicyInput,
} from '../auth-policy.resolver'
import {
  ClientType,
  createDefaultClientPolicy,
  LoginChannel,
  PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
} from '@walnut/contract'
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
  toPolicySnapshot,
} from '../auth-policy.resolver'

/**
 * 纯函数 resolver 全矩阵：clientType × channel、策略收窄 / 读失败、
 * 注册、QR 确认、MFA（端策略 + 角色 require_mfa）、CAP/Sign/Device 义务、能力视图。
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
  clientType: (typeof ALL_CLIENTS)[number],
  patch: Partial<ReturnType<typeof createDefaultClientPolicy>> = {},
  readFailed = false,
): IWalnutAdminAuthResolverPolicyInput {
  return {
    policy: toPolicySnapshot({ ...createDefaultClientPolicy(clientType), ...patch }),
    readFailed,
  }
}

describe('resolver · 登录入口全矩阵', () => {
  it('静态矩阵：clientType × channel 精确匹配最终声明', () => {
    for (const clientType of ALL_CLIENTS) {
      for (const channel of ALL_CHANNELS) {
        const decision = resolveLoginEntry({ clientType, channel })

        // 期望：通道 allowedClientTypes ∩ 载体能力（OAuth 仅 Web/Desktop；WeChat 仅 miniapp）
        let expected = true
        if (channel === LoginChannel.OAUTH)
          expected = clientType === ClientType.ADMIN_WEB || clientType === ClientType.ADMIN_DESKTOP
        else if (channel === LoginChannel.WECHAT) expected = clientType === ClientType.MINIAPP
        // OPAQUE：四端均具备 opaqueClient（miniapp 经 WXWebAssembly 适配）

        expect(decision.allow, `${clientType}:${channel}`).toBe(expected)

        if (!expected) {
          expect(decision.code).toBe(40122)
          expect(decision.gate).toBe('channel')
        }
      }
    }
  })

  it('未知输入默认拒绝（bogus channel / bogus client）', () => {
    expect(
      resolveLoginEntry({
        clientType: 'bogus' as never,
        channel: LoginChannel.OTP,
      }),
    ).toMatchObject({ allow: false, code: 40122 })

    expect(
      resolveLoginEntry({
        clientType: ClientType.ADMIN_WEB,
        channel: 'bogus' as never,
      }),
    ).toMatchObject({ allow: false, code: 40122 })
  })

  it('策略行只能收窄：status=false / allowedLoginChannels=[] / 白名单 / readFailed', () => {
    // 默认 admin-web：OTP / OPAQUE / OAUTH / QR 允许
    for (const channel of [
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.OAUTH,
      LoginChannel.QR,
    ] as const) {
      expect(
        resolveLoginEntry({
          clientType: ClientType.ADMIN_WEB,
          channel,
          policy: policyInput(ClientType.ADMIN_WEB),
        }).allow,
        channel,
      ).toBe(true)
    }

    // status=false
    expect(
      resolveLoginEntry({
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
        policy: policyInput(ClientType.ADMIN_WEB, { status: false }),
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
          clientType: ClientType.ADMIN_WEB,
          channel,
          policy: policyInput(ClientType.ADMIN_WEB, { allowedLoginChannels: [] }),
        }),
        channel,
      ).toMatchObject({ allow: false, code: 40122, reason: 'policy_disabled' })
    }

    // 白名单收窄（仅 otp）：opaque 被拒
    expect(
      resolveLoginEntry({
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OPAQUE,
        policy: policyInput(ClientType.ADMIN_WEB, {
          allowedLoginChannels: [LoginChannel.OTP],
        }),
      }),
    ).toMatchObject({ allow: false, reason: 'policy_disabled' })

    // 白名单不能扩大静态矩阵：WeChat 在 admin-web 仍被拒（静态矩阵先于策略行）
    expect(
      resolveLoginEntry({
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.WECHAT,
        policy: policyInput(ClientType.ADMIN_WEB, {
          allowedLoginChannels: [LoginChannel.WECHAT],
        }),
      }),
    ).toMatchObject({ allow: false, code: 40122 })

    // readFailed fail-closed 40122
    expect(
      resolveLoginEntry({
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
        policy: policyInput(ClientType.ADMIN_WEB, {}, true),
      }),
    ).toMatchObject({ allow: false, code: 40122, reason: 'policy_read_failed' })
  })

  it('miniapp × OPAQUE 允许（WXWebAssembly 适配后具备 opaqueClient 能力）', () => {
    expect(
      resolveLoginEntry({
        clientType: ClientType.MINIAPP,
        channel: LoginChannel.OPAQUE,
        policy: policyInput(ClientType.MINIAPP, {
          allowedLoginChannels: [LoginChannel.OPAQUE],
        }),
      }),
    ).toEqual({ allow: true, reason: 'allowed' })
  })
})

describe('resolver · 注册策略', () => {
  it('所有载体 OTP 新账号统一授予最低权限角色（adminSignup=true 也不建 admin）', () => {
    for (const clientType of ALL_CLIENTS) {
      expect(
        resolveRegistration({
          channel: LoginChannel.OTP,
          clientType,
          newUserSignup: true,
          adminSignup: true,
          policy: policyInput(clientType),
        }),
        clientType,
      ).toEqual({
        allow: true,
        defaultRoleKey: PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
        reason: 'allowed',
        code: undefined,
      })
    }
  })

  it('策略行停用 → 40122；启用后允许自助注册', () => {
    for (const clientType of [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const) {
      expect(
        resolveRegistration({
          channel: LoginChannel.OTP,
          clientType,
          newUserSignup: true,
          policy: policyInput(clientType, { status: false }),
        }),
      ).toMatchObject({
        allow: false,
        defaultRoleKey: PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
        reason: 'policy_disabled',
        code: 40122,
      })

      expect(
        resolveRegistration({
          channel: LoginChannel.OTP,
          clientType,
          newUserSignup: true,
          policy: policyInput(clientType),
        }),
      ).toMatchObject({ allow: true, defaultRoleKey: PUBLIC_SIGNUP_DEFAULT_ROLE_KEY })
    }
  })

  it('开关关闭 / 不可注册通道 / 策略读失败 / 策略白名单不含 otp', () => {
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
        policy: policyInput(ClientType.MINIAPP, {}, true),
      }),
    ).toMatchObject({ allow: false, reason: 'policy_read_failed', code: 40122 })

    expect(
      resolveRegistration({
        channel: LoginChannel.OTP,
        clientType: ClientType.MINIAPP,
        newUserSignup: true,
        policy: policyInput(ClientType.MINIAPP, {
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

describe('resolver · QR 确认（clientType 能力）', () => {
  it('四端具备 qrConfirmUi → 全部允许确认；未知载体默认拒绝', () => {
    for (const confirmerClientType of ALL_CLIENTS) {
      expect(resolveQrConfirmationDecision({ confirmerClientType })).toEqual({
        allow: true,
        reason: 'allowed',
      })
    }
    expect(resolveQrConfirmationDecision({ confirmerClientType: 'bogus' as never })).toEqual({
      allow: false,
      reason: 'invalid_input',
    })
  })
})

describe('resolver · MFA（端策略 + 角色 require_mfa；fail-closed）', () => {
  it('端策略默认不要求 MFA；roleRequiresMfa=true 强制 MFA + setup', () => {
    const base = resolveMfaDecision({
      clientType: ClientType.ADMIN_WEB,
      roleRequiresMfa: false,
      policy: policyInput(ClientType.ADMIN_WEB),
    })
    expect(base).toMatchObject({ requireMfa: false, requireMfaSetup: false })

    const required = resolveMfaDecision({
      clientType: ClientType.ADMIN_WEB,
      roleRequiresMfa: true,
      policy: policyInput(ClientType.ADMIN_WEB),
    })
    expect(required).toMatchObject({ requireMfa: true, requireMfaSetup: true })
  })

  it('端策略 requireMfa=true → 要求 MFA；requireMfaSetup=true 单独生效', () => {
    expect(
      resolveMfaDecision({
        clientType: ClientType.MINIAPP,
        roleRequiresMfa: false,
        policy: policyInput(ClientType.MINIAPP, { requireMfa: true }),
      }),
    ).toMatchObject({ requireMfa: true, requireMfaSetup: true })

    expect(
      resolveMfaDecision({
        clientType: ClientType.MINIAPP,
        roleRequiresMfa: false,
        policy: policyInput(ClientType.MINIAPP, { requireMfaSetup: true }),
      }),
    ).toMatchObject({ requireMfa: false, requireMfaSetup: true })
  })

  it('roleRequiresMfa=null（角色读取失败）/ 策略读失败 / 停用 → fail-closed 要求 MFA + setup', () => {
    const cases = [
      { roleRequiresMfa: null, policy: policyInput(ClientType.ADMIN_WEB) },
      { roleRequiresMfa: false, policy: null },
      { roleRequiresMfa: false, policy: policyInput(ClientType.ADMIN_WEB, {}, true) },
      {
        roleRequiresMfa: false,
        policy: policyInput(ClientType.ADMIN_WEB, { status: false }),
      },
    ]
    for (const input of cases) {
      const decision = resolveMfaDecision({
        clientType: ClientType.ADMIN_WEB,
        roleRequiresMfa: input.roleRequiresMfa,
        policy: input.policy,
      })
      expect(decision.requireMfa).toBe(true)
      expect(decision.requireMfaSetup).toBe(true)
    }
  })

  it('不再有按角色名的 visitor 豁免：无论角色名集合如何，判定只看 roleRequiresMfa', () => {
    const decision = resolveMfaDecision({
      clientType: ClientType.ADMIN_WEB,
      roleRequiresMfa: false,
      policy: policyInput(ClientType.ADMIN_WEB, { requireMfa: false, requireMfaSetup: false }),
    })
    expect(decision).toMatchObject({ requireMfa: false, requireMfaSetup: false })
    expect(decision).not.toHaveProperty('visitorExempt')
  })
})

describe('resolver · CAP / Sign / Device 义务与能力', () => {
  it('cAP 义务：admin-web 默认 requireCap=true；策略关闭时跳过；读失败 fail-closed', () => {
    const base = resolveObligationDecision({
      clientType: ClientType.ADMIN_WEB,
      occurrence: 'cap',
      policy: policyInput(ClientType.ADMIN_WEB),
    })
    expect(base).toMatchObject({ required: true, source: 'client-policy', reason: 'allowed' })

    const off = resolveObligationDecision({
      clientType: ClientType.ADMIN_WEB,
      occurrence: 'cap',
      policy: policyInput(ClientType.ADMIN_WEB, { requireCap: false }),
    })
    expect(off).toMatchObject({ required: false, reason: 'allowed' })

    const failed = resolveObligationDecision({
      clientType: ClientType.MINIAPP,
      occurrence: 'cap',
      policy: policyInput(ClientType.MINIAPP, {}, true),
    })
    expect(failed).toMatchObject({
      required: true,
      source: 'policy-failure',
      reason: 'policy_read_failed',
    })

    const disabled = resolveObligationDecision({
      clientType: ClientType.ADMIN_WEB,
      occurrence: 'cap',
      policy: policyInput(ClientType.ADMIN_WEB, { status: false }),
    })
    expect(disabled).toMatchObject({
      required: true,
      policyDisabled: true,
      reason: 'policy_disabled',
    })
  })

  it('sign / Device：策略关闭跳过；读失败一律要求', () => {
    for (const occurrence of ['sign', 'device'] as const) {
      const key = occurrence === 'sign' ? 'requireSign' : 'requireDevice'

      expect(
        resolveObligationDecision({
          clientType: ClientType.MINIAPP,
          occurrence,
          policy: policyInput(ClientType.MINIAPP, { [key]: false }),
        }).required,
      ).toBe(false)

      expect(
        resolveObligationDecision({
          clientType: ClientType.MINIAPP,
          occurrence,
          policy: policyInput(ClientType.MINIAPP, {}, true),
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

  it('admin-web：载体能力齐全；OTP/OPAQUE/QR/OAuth 可用；WECHAT 不可用；注册可用', () => {
    const caps = resolveAuthCapabilities({
      clientType: ClientType.ADMIN_WEB,
      settings,
      policy: policyInput(ClientType.ADMIN_WEB),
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
      allowed: true,
      defaultRoleKey: PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
    })
  })

  it('策略白名单关闭 opaque → opaque 不可用；只留 OTP/QR', () => {
    const caps = resolveAuthCapabilities({
      clientType: ClientType.ADMIN_WEB,
      settings,
      policy: policyInput(ClientType.ADMIN_WEB, {
        allowedLoginChannels: [LoginChannel.OTP, LoginChannel.QR],
      }),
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
      policy: policyInput(ClientType.MINIAPP),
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
      policy: policyInput(ClientType.ADMIN_WEB, {}, true),
    })

    expect(caps.channels.otp.email.enabled).toBe(false)
    expect(caps.channels.otp.sms.enabled).toBe(false)
    expect(caps.channels.opaque.enabled).toBe(false)
    expect(caps.channels.qr.enabled).toBe(false)
    expect(caps.channels.oauth.enabled).toBe(false)
    expect(caps.channels.wechat.enabled).toBe(false)
    expect(caps.registration.allowed).toBe(false)
    expect(caps.registration.defaultRoleKey).toBeNull()
  })

  it('未知 clientType 回落默认 admin-web（公开探测不抛错）', () => {
    const caps = resolveAuthCapabilities({
      clientType: 'bogus' as never,
      settings,
      policy: policyInput(ClientType.ADMIN_WEB),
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
