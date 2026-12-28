import type { ConfigService } from '@nestjs/config'
import type { IWalnutAdminAuthEntryPolicyInput } from '../auth-policy.service'
import {
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
} from '@walnut-server/exceptions/business/auth'
import { ClientType, LoginChannel } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { AuthClientPolicyService } from '../../client/client-policy.service'
import { AuthPolicyService } from '../auth-policy.service'

/**
 * 准入 PDP 的 entry / access / refresh 矩阵。
 *
 * 判据（auth-kernel-refactor-plan §1.4 / K2）：
 * - 声明非法只在**消费声明的入口**（有 clientType 允许集）产生 40099；
 * - 未声明按 admin-web 兼容；
 * - 策略键只有 clientType 一维；
 * - 端策略 status=false → 40122(policy_disabled)；读取失败 / 未装配 → 40122(policy_read_failed) fail-closed。
 * mode 解析默认 observe，禁止从旧开关推导。
 */

interface IPolicyOptions {
  mode?: string
  policyStatus?: boolean
  policyStatusThrows?: boolean
  policyStatusByKey?: Record<string, boolean | undefined>
  policyReadFailed?: boolean
  policyReadFailedByKey?: Record<string, boolean | undefined>
  noPolicyService?: boolean
  policyFieldsByKey?: Record<string, Record<string, unknown>>
}

function createPolicy(options: IPolicyOptions = {}): AuthPolicyService {
  const configService = {
    get: (key: string) => {
      if (key === 'auth.admission.mode') return options.mode
      return undefined
    },
  }

  const resolveWithMeta = async (clientType: string) => {
    if (options.policyStatusThrows === true) {
      throw new Error('policy read failed')
    }
    const status =
      options.policyStatusByKey !== undefined &&
      Object.hasOwn(options.policyStatusByKey, clientType)
        ? options.policyStatusByKey[clientType]
        : (options.policyStatus ?? true)
    const readFailed =
      options.policyReadFailedByKey !== undefined &&
      Object.hasOwn(options.policyReadFailedByKey, clientType)
        ? options.policyReadFailedByKey[clientType] === true
        : options.policyReadFailed === true
    const overrides =
      options.policyFieldsByKey !== undefined &&
      Object.hasOwn(options.policyFieldsByKey, clientType)
        ? options.policyFieldsByKey[clientType]
        : {}
    return {
      policy: { status: status ?? false, ...overrides },
      readFailed,
      source: 'default' as const,
      version: 0,
    }
  }

  const clientPolicyService = options.noPolicyService
    ? undefined
    : {
        resolveWithMeta,
        resolve: async (clientType: string) => (await resolveWithMeta(clientType)).policy,
      }

  return new AuthPolicyService(
    configService as unknown as ConfigService,
    clientPolicyService as unknown as AuthClientPolicyService,
  )
}

const ADMIN_DECLARATION: IWalnutAdminAuthEntryPolicyInput['declaration'] = {
  clientType: ClientType.ADMIN_WEB,
  raw: ClientType.ADMIN_WEB,
  valid: true,
}

const MINIAPP_DECLARATION: IWalnutAdminAuthEntryPolicyInput['declaration'] = {
  clientType: ClientType.MINIAPP,
  raw: ClientType.MINIAPP,
  valid: true,
}

const UNDECLARED: IWalnutAdminAuthEntryPolicyInput['declaration'] = {
  clientType: null,
  raw: null,
  valid: true,
}

const INVALID: IWalnutAdminAuthEntryPolicyInput['declaration'] = {
  clientType: null,
  raw: 'bogus',
  valid: false,
}

const WEB_LOGIN_METADATA = {
  clientTypes: [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP],
  authenticatedOnly: false,
  authFlow: 'login',
} as const

const NATIVE_LOGIN_METADATA = {
  clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP],
  authenticatedOnly: false,
  authFlow: 'login',
} as const

describe('auth policy · AUTH_ADMISSION_MODE 解析', () => {
  it('未装配 / 未配置 → observe（硬默认）', () => {
    expect(createPolicy().getAdmissionMode()).toBe('observe')
  })

  it('显式 entry / all / default-deny 原样返回（由准入策略消费）', () => {
    for (const mode of ['entry', 'all', 'default-deny'] as const) {
      expect(createPolicy({ mode }).getAdmissionMode()).toBe(mode)
    }
  })

  it('未知值回落 observe（不静默升级成 enforce）', () => {
    expect(createPolicy({ mode: 'bogus' }).getAdmissionMode()).toBe('observe')
  })
})

describe('auth policy · evaluateEntry 矩阵', () => {
  it('无元数据 → allow(metadata_missing)，不查策略', async () => {
    const decision = await createPolicy({ policyStatusThrows: true }).evaluateEntry({
      declaration: ADMIN_DECLARATION,
      metadata: null,
    })
    expect(decision).toEqual({ allow: true, reason: 'metadata_missing' })
  })

  it('非 @AuthFlow 端点 → allow(not_auth_flow)，即使声明非法也不判 40099', async () => {
    const decision = await createPolicy({ policyStatusThrows: true }).evaluateEntry({
      declaration: INVALID,
      metadata: {
        clientTypes: [ClientType.ADMIN_WEB],
        authenticatedOnly: false,
        authFlow: null,
        isPublic: true,
      },
    })
    expect(decision).toEqual({ allow: true, reason: 'not_auth_flow' })
  })

  it('非 @AuthFlow 端点但声明了 @RequireClientType：声明端不在允许集 → 40122(client_not_allowed)', async () => {
    const decision = await createPolicy().evaluateEntry({
      declaration: MINIAPP_DECLARATION,
      metadata: {
        clientTypes: [ClientType.ADMIN_WEB],
        authenticatedOnly: false,
        authFlow: null,
        isPublic: true,
      },
    })
    expect(decision).toEqual({ allow: false, code: 40122, reason: 'client_not_allowed' })
  })

  it('消费声明的入口 + 非法声明 → 40099', async () => {
    const decision = await createPolicy().evaluateEntry({
      declaration: INVALID,
      metadata: WEB_LOGIN_METADATA,
    })
    expect(decision).toEqual({ allow: false, code: 40099, reason: 'declaration_invalid' })
  })

  it('声明端不在允许集 → 40122(client_not_allowed)', async () => {
    const decision = await createPolicy().evaluateEntry({
      declaration: MINIAPP_DECLARATION,
      metadata: WEB_LOGIN_METADATA,
    })
    expect(decision).toEqual({ allow: false, code: 40122, reason: 'client_not_allowed' })
  })

  it('未声明 → admin-web 兼容（Web 入口放行；native-only 入口拒绝）', async () => {
    expect(
      await createPolicy().evaluateEntry({ declaration: UNDECLARED, metadata: WEB_LOGIN_METADATA }),
    ).toEqual({ allow: true, reason: 'allowed' })

    expect(
      await createPolicy().evaluateEntry({
        declaration: UNDECLARED,
        metadata: NATIVE_LOGIN_METADATA,
      }),
    ).toMatchObject({ allow: false, code: 40122, reason: 'client_not_allowed' })
  })

  it('policyStatus=false → 40122(policy_disabled)；显式 true 放行', async () => {
    expect(
      await createPolicy({ policyStatus: false }).evaluateEntry({
        declaration: ADMIN_DECLARATION,
        metadata: WEB_LOGIN_METADATA,
      }),
    ).toMatchObject({ allow: false, code: 40122, reason: 'policy_disabled' })

    expect(
      await createPolicy().evaluateEntry({
        declaration: ADMIN_DECLARATION,
        metadata: WEB_LOGIN_METADATA,
        policyStatus: true,
      }),
    ).toEqual({ allow: true, reason: 'allowed' })
  })

  it('policyStatus 未提供时由 AuthClientPolicyService 解析：status=false → 40122', async () => {
    expect(
      await createPolicy({ policyStatusByKey: { 'admin-web': false } }).evaluateEntry({
        declaration: ADMIN_DECLARATION,
        metadata: WEB_LOGIN_METADATA,
      }),
    ).toMatchObject({ allow: false, code: 40122, reason: 'policy_disabled' })
  })

  it('策略读取抛错 / readFailed=true / 未装配策略解析器 → fail-closed policy_read_failed', async () => {
    for (const policy of [
      createPolicy({ policyStatusThrows: true }),
      createPolicy({ policyReadFailed: true }),
      createPolicy({ noPolicyService: true }),
    ]) {
      expect(
        await policy.evaluateEntry({
          declaration: ADMIN_DECLARATION,
          metadata: WEB_LOGIN_METADATA,
        }),
      ).toMatchObject({ allow: false, code: 40122, reason: 'policy_read_failed' })
    }
  })

  it('refresh 元数据：全端允许集下 miniapp 放行（消费者不是 entry guard）', async () => {
    expect(
      await createPolicy().evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        metadata: {
          clientTypes: [
            ClientType.ADMIN_WEB,
            ClientType.ADMIN_DESKTOP,
            ClientType.MINIAPP,
            ClientType.MOBILE_APP,
          ],
          authenticatedOnly: false,
          authFlow: 'refresh',
        },
      }),
    ).toEqual({ allow: true, reason: 'allowed' })
  })
})

describe('auth policy · access / identity / refresh 决策', () => {
  const accessMetadata = {
    clientTypes: [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP],
    authenticatedOnly: false,
    authFlow: null,
    access: true,
  } as const

  it('evaluateAccess：subject 缺失 → 40101(subject_missing)', () => {
    expect(
      createPolicy().evaluateAccess({ subject: null, metadata: accessMetadata }),
    ).toMatchObject({ allow: false, code: 40101, reason: 'subject_missing' })
  })

  it('evaluateAccess：all 缺元数据 → allow(metadata_missing)；default-deny → 40122', () => {
    expect(
      createPolicy().evaluateAccess({
        subject: { clientType: ClientType.ADMIN_WEB },
        metadata: null,
      }),
    ).toEqual({ allow: true, reason: 'metadata_missing' })

    expect(
      createPolicy().evaluateAccess({
        subject: { clientType: ClientType.ADMIN_WEB },
        metadata: null,
        failClosedOnMissingMetadata: true,
      }),
    ).toEqual({ allow: false, code: 40122, reason: 'metadata_missing' })
  })

  it('evaluateAccess：端点 clientType 不允许 → 40122(client_not_allowed)；允许 → allowed', () => {
    expect(
      createPolicy().evaluateAccess({
        subject: { clientType: ClientType.MINIAPP },
        metadata: accessMetadata,
      }),
    ).toEqual({ allow: false, code: 40122, reason: 'client_not_allowed' })

    expect(
      createPolicy().evaluateAccess({
        subject: { clientType: ClientType.ADMIN_WEB },
        metadata: accessMetadata,
      }),
    ).toEqual({ allow: true, reason: 'allowed' })
  })

  it('evaluateIdentityConsistency：只比较 clientType；shareAllowed 放宽不一致', () => {
    expect(
      createPolicy().evaluateIdentityConsistency({
        tokenClientType: ClientType.ADMIN_WEB,
        sessionClientType: ClientType.ADMIN_WEB,
        shareAllowed: false,
      }),
    ).toEqual({ consistent: true, clientMismatch: false })

    expect(
      createPolicy().evaluateIdentityConsistency({
        tokenClientType: ClientType.ADMIN_WEB,
        sessionClientType: ClientType.MINIAPP,
        shareAllowed: false,
      }),
    ).toEqual({ consistent: false, clientMismatch: true })

    expect(
      createPolicy().evaluateIdentityConsistency({
        tokenClientType: ClientType.ADMIN_WEB,
        sessionClientType: ClientType.MINIAPP,
        shareAllowed: true,
      }),
    ).toEqual({ consistent: true, clientMismatch: false })
  })

  it('evaluateRefresh：请求声明 × 行 clientType；shareAllowed 放宽不一致', () => {
    expect(
      createPolicy().evaluateRefresh({
        rowClientType: ClientType.ADMIN_WEB,
        requestClientType: ClientType.ADMIN_WEB,
        shareAllowed: false,
      }),
    ).toEqual({ allow: true, clientMismatch: false })

    expect(
      createPolicy().evaluateRefresh({
        rowClientType: ClientType.ADMIN_WEB,
        requestClientType: ClientType.MINIAPP,
        shareAllowed: false,
      }),
    ).toEqual({ allow: false, code: 40121, clientMismatch: true })

    expect(
      createPolicy().evaluateRefresh({
        rowClientType: ClientType.ADMIN_WEB,
        requestClientType: ClientType.MINIAPP,
        shareAllowed: true,
      }),
    ).toEqual({ allow: true, clientMismatch: false })

    expect(
      createPolicy().evaluateRefresh({
        rowClientType: ClientType.ADMIN_WEB,
        shareAllowed: false,
      }),
    ).toEqual({ allow: true, clientMismatch: false })
  })
})

describe('auth policy · assertLoginEntry / assertLoginEntryAllowed', () => {
  it('静态矩阵：四端 × 通道（OAuth 仅 Web/Desktop；WeChat 仅 miniapp）', () => {
    const policy = createPolicy()
    expect(() =>
      policy.assertLoginEntry({ clientType: ClientType.ADMIN_WEB, channel: LoginChannel.OAUTH }),
    ).not.toThrow()
    expect(() =>
      policy.assertLoginEntry({ clientType: ClientType.MINIAPP, channel: LoginChannel.WECHAT }),
    ).not.toThrow()

    expect(() =>
      policy.assertLoginEntry({ clientType: ClientType.MINIAPP, channel: LoginChannel.OAUTH }),
    ).toThrow(WalnutAdminExceptionClientNotAllowed)
    expect(() =>
      policy.assertLoginEntry({ clientType: ClientType.ADMIN_WEB, channel: LoginChannel.WECHAT }),
    ).toThrow(WalnutAdminExceptionClientNotAllowed)
  })

  it('静态矩阵放行且策略行启用 → 放行', async () => {
    await expect(
      createPolicy().assertLoginEntryAllowed({
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
        userId: 'u-1',
      }),
    ).resolves.toBeUndefined()
  })

  it('allowed_login_channels 排除 otp → 40122（ClientNotAllowed）', async () => {
    await expect(
      createPolicy({
        policyFieldsByKey: { 'admin-web': { allowedLoginChannels: [LoginChannel.QR] } },
      }).assertLoginEntryAllowed({
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
        userId: 'u-1',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
  })

  it('策略行 status=false → 40122', async () => {
    await expect(
      createPolicy({ policyStatusByKey: { 'admin-web': false } }).assertLoginEntryAllowed({
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
        userId: 'u-1',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
  })

  it('读取失败 / 抛错 / 未装配策略服务 → 40122 fail-closed', async () => {
    for (const policy of [
      createPolicy({ policyReadFailed: true }),
      createPolicy({ policyStatusThrows: true }),
      createPolicy({ noPolicyService: true }),
    ]) {
      await expect(
        policy.assertLoginEntryAllowed({
          clientType: ClientType.ADMIN_WEB,
          channel: LoginChannel.OTP,
          userId: 'u-1',
        }),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    }
  })

  it('静态矩阵不允许仍优先 40122（即使策略行启用且白名单放行）', async () => {
    await expect(
      createPolicy({
        policyFieldsByKey: { 'admin-web': { allowedLoginChannels: [LoginChannel.WECHAT] } },
      }).assertLoginEntryAllowed({
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.WECHAT,
        userId: 'u-1',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
  })
})

describe('auth policy · evaluateRegistration', () => {
  it('允许自助注册统一返回最低权限角色 key；策略停用 / 读失败 fail-closed', async () => {
    await expect(
      createPolicy().evaluateRegistration({
        clientType: ClientType.MINIAPP,
        newUserSignup: true,
        channel: LoginChannel.OTP,
      }),
    ).resolves.toMatchObject({ allow: true, defaultRoleKey: 'app-user' })

    await expect(
      createPolicy({ policyStatusByKey: { miniapp: false } }).evaluateRegistration({
        clientType: ClientType.MINIAPP,
        newUserSignup: true,
        channel: LoginChannel.OTP,
      }),
    ).resolves.toMatchObject({ allow: false, code: 40122 })

    await expect(
      createPolicy({ policyReadFailed: true }).evaluateRegistration({
        clientType: ClientType.MINIAPP,
        newUserSignup: true,
        channel: LoginChannel.OTP,
      }),
    ).resolves.toMatchObject({ allow: false, code: 40122 })
  })
})

// 防止 ClientMismatch 在仅导入类型时被误删：该异常由 JWT 层抛出，本服务只产出决策。
void WalnutAdminExceptionClientMismatch
