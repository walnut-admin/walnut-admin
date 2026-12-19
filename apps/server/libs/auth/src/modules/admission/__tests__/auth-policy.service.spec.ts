import type { ConfigService } from '@nestjs/config'
import type { IWalnutAdminAuthEntryPolicyInput } from '../auth-policy.service'
import {
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionIdentityRealmConflict,
} from '@walnut-server/exceptions/business/auth'
import { ClientType, LoginChannel, Realm } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { AuthClientPolicyService } from '../../client/client-policy.service'
import { AuthPolicyService } from '../auth-policy.service'

/**
 * K2 · 准入 PDP 的 entry 矩阵。
 *
 * 判据（auth-kernel-refactor-plan §1.4 / K2）：
 * - 声明非法只在**消费声明的入口**（有 clientType 允许集）产生 40099；
 * - 未声明按 admin-web 兼容；
 * - realm 只由服务端签发的 clientType 推导；
 * - 端策略 status=false → 40122(policy_disabled)；读取失败 / 未装配 → 40122(policy_read_failed) fail-closed。
 * mode 解析默认 observe，禁止从旧开关推导。
 */

interface IPolicyOptions {
  mode?: string
  policyStatus?: boolean
  policyStatusThrows?: boolean
  /** 按 `realm:clientType` 覆盖 status（dual-realm 入口用；未命中回落到 policyStatus） */
  policyStatusByKey?: Record<string, boolean | undefined>
  /** 读表失败（readFailed=true，策略回落默认） */
  policyReadFailed?: boolean
  /** 按 `realm:clientType` 覆盖 readFailed（dual-realm 不对称故障） */
  policyReadFailedByKey?: Record<string, boolean | undefined>
  /** 不装配策略解析器（入口决策应 fail-closed） */
  noPolicyService?: boolean
  /** 按 `realm:clientType` 覆盖策略行其它字段（allowedLoginChannels 等） */
  policyFieldsByKey?: Record<string, Record<string, unknown>>
}

function createPolicy(options: IPolicyOptions = {}): AuthPolicyService {
  const configService = {
    get: (key: string) => {
      if (key === 'auth.admission.mode') return options.mode
      return undefined
    },
  }

  const resolveWithMeta = async (realm: string, clientType: string) => {
    if (options.policyStatusThrows === true) {
      throw new Error('policy read failed')
    }
    const key = `${realm}:${clientType}`
    const status =
      options.policyStatusByKey !== undefined && Object.hasOwn(options.policyStatusByKey, key)
        ? options.policyStatusByKey[key]
        : (options.policyStatus ?? true)
    const readFailed =
      options.policyReadFailedByKey !== undefined &&
      Object.hasOwn(options.policyReadFailedByKey, key)
        ? options.policyReadFailedByKey[key] === true
        : options.policyReadFailed === true
    const overrides =
      options.policyFieldsByKey !== undefined && Object.hasOwn(options.policyFieldsByKey, key)
        ? options.policyFieldsByKey[key]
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
        resolve: async (realm: string, clientType: string) =>
          (await resolveWithMeta(realm, clientType)).policy,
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

const ADMIN_LOGIN_METADATA = {
  realms: [Realm.ADMIN],
  clientTypes: [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP],
  authenticatedOnly: false,
  authFlow: 'login',
} as const

/** K7c dual-realm 载体入口（OTP 同时服务 admin / app） */
const DUAL_REALM_LOGIN_METADATA = {
  realms: [Realm.ADMIN, Realm.APP],
  clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP],
  authenticatedOnly: false,
  authFlow: 'login',
} as const

/** 单 realm 端点（只服务 admin）但允许 miniapp 声明 */
const ADMIN_ONLY_NATIVE_METADATA = {
  realms: [Realm.ADMIN],
  clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP],
  authenticatedOnly: false,
  authFlow: 'login',
} as const

describe('auth policy · AUTH_ADMISSION_MODE 解析', () => {
  it('未装配 / 未配置 → observe（硬默认）', () => {
    expect(new AuthPolicyService().getAdmissionMode()).toBe('observe')
    expect(createPolicy().getAdmissionMode()).toBe('observe')
  })

  it('显式 entry / all / default-deny 原样返回（由准入策略消费）', () => {
    expect(createPolicy({ mode: 'entry' }).getAdmissionMode()).toBe('entry')
    expect(createPolicy({ mode: 'all' }).getAdmissionMode()).toBe('all')
    expect(createPolicy({ mode: 'default-deny' }).getAdmissionMode()).toBe('default-deny')
  })

  it('未知值回落 observe（不静默升级成 enforce）', () => {
    expect(createPolicy({ mode: 'enforce-everything' }).getAdmissionMode()).toBe('observe')
  })
})

describe('auth policy · evaluateEntry 矩阵', () => {
  it('无元数据 → allow(metadata_missing)，不查策略', async () => {
    const policy = createPolicy({ policyStatus: false })

    await expect(policy.evaluateEntry({ declaration: INVALID, metadata: null })).resolves.toEqual({
      allow: true,
      reason: 'metadata_missing',
    })
  })

  it('非 @AuthFlow 端点 → allow(not_auth_flow)，即使声明非法也不判 40099', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({
        declaration: INVALID,
        metadata: { ...ADMIN_LOGIN_METADATA, authFlow: null },
      }),
    ).resolves.toEqual({ allow: true, reason: 'not_auth_flow' })
  })

  it('非 @AuthFlow 端点但声明了 @RequireClientType：声明端不在允许集 → 40122(client_not_allowed)', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        // R1：RSA 握手端点是 Public + 非 AuthFlow，但只允许 Web / Desktop。
        metadata: { ...ADMIN_LOGIN_METADATA, authFlow: null },
      }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'client_not_allowed' })
  })

  it('非 @AuthFlow 端点 + 声明端在允许集 → allow(not_auth_flow)，不读端策略', async () => {
    const policy = createPolicy({ policyStatus: false })

    await expect(
      policy.evaluateEntry({
        declaration: ADMIN_DECLARATION,
        metadata: { ...ADMIN_LOGIN_METADATA, authFlow: null },
      }),
    ).resolves.toEqual({ allow: true, reason: 'not_auth_flow' })
  })

  it('消费声明的入口 + 非法声明 → 40099', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({ declaration: INVALID, metadata: ADMIN_LOGIN_METADATA }),
    ).resolves.toEqual({ allow: false, code: 40099, reason: 'declaration_invalid' })
  })

  it('只有 @RequireRealm 的入口不消费声明：非法声明也只按 admin-web 回落', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({
        declaration: INVALID,
        metadata: {
          realms: [Realm.ADMIN],
          clientTypes: [],
          authenticatedOnly: false,
          authFlow: 'login',
        },
      }),
    ).resolves.toEqual({ allow: true, reason: 'allowed' })
  })

  it('声明端不在允许集 → 40122(client_not_allowed)', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({ declaration: MINIAPP_DECLARATION, metadata: ADMIN_LOGIN_METADATA }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'client_not_allowed' })
  })

  it('端点 realms 含未知域 → 40122(realm_not_allowed)（默认拒绝）', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({
        declaration: ADMIN_DECLARATION,
        metadata: {
          realms: ['bogus' as never],
          clientTypes: [ClientType.ADMIN_WEB],
          authenticatedOnly: false,
          authFlow: 'login',
        },
      }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'realm_not_allowed' })
  })

  it('未声明 → admin-web 兼容（admin 入口放行）', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({ declaration: UNDECLARED, metadata: ADMIN_LOGIN_METADATA }),
    ).resolves.toEqual({ allow: true, reason: 'allowed' })
  })

  it('未声明打 app-only 入口 → 40122（默认 admin-web 不在允许集）', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({
        declaration: UNDECLARED,
        metadata: {
          realms: [Realm.APP],
          clientTypes: [ClientType.MINIAPP],
          authenticatedOnly: false,
          authFlow: 'login',
        },
      }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'client_not_allowed' })
  })

  it('policyStatus=false → 40122(policy_disabled)；显式 true 放行', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({
        declaration: ADMIN_DECLARATION,
        metadata: ADMIN_LOGIN_METADATA,
        policyStatus: false,
      }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'policy_disabled' })

    await expect(
      policy.evaluateEntry({
        declaration: ADMIN_DECLARATION,
        metadata: ADMIN_LOGIN_METADATA,
        policyStatus: true,
      }),
    ).resolves.toEqual({ allow: true, reason: 'allowed' })
  })

  it('policyStatus 未提供时由 AuthClientPolicyService 解析：status=false → 40122', async () => {
    const policy = createPolicy({ policyStatus: false })

    await expect(
      policy.evaluateEntry({ declaration: ADMIN_DECLARATION, metadata: ADMIN_LOGIN_METADATA }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'policy_disabled' })
  })

  it('策略读取抛错 → fail-closed 40122(policy_read_failed)', async () => {
    const policy = createPolicy({ policyStatusThrows: true })

    await expect(
      policy.evaluateEntry({ declaration: ADMIN_DECLARATION, metadata: ADMIN_LOGIN_METADATA }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'policy_read_failed' })
  })

  it('策略 readFailed=true（表读取失败回落默认）→ fail-closed 40122(policy_read_failed)', async () => {
    const policy = createPolicy({ policyReadFailed: true })

    await expect(
      policy.evaluateEntry({ declaration: ADMIN_DECLARATION, metadata: ADMIN_LOGIN_METADATA }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'policy_read_failed' })
  })

  it('未装配策略解析器 → 入口策略无法确认，fail-closed 40122(policy_read_failed)', async () => {
    const policy = createPolicy({ noPolicyService: true })

    await expect(
      policy.evaluateEntry({ declaration: ADMIN_DECLARATION, metadata: ADMIN_LOGIN_METADATA }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'policy_read_failed' })
  })

  it('k7c dual realm：任一 eligible realm 启用即放行入口（app 停用不误杀 admin）', async () => {
    const policy = createPolicy({
      policyStatusByKey: { 'app:miniapp': false, 'admin:miniapp': true },
    })

    await expect(
      policy.evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        metadata: DUAL_REALM_LOGIN_METADATA,
      }),
    ).resolves.toEqual({ allow: true, reason: 'allowed' })
  })

  it('k7c dual realm：全部 eligible realm 停用 → 40122(policy_disabled)', async () => {
    const policy = createPolicy({
      policyStatusByKey: { 'app:miniapp': false, 'admin:miniapp': false },
    })

    await expect(
      policy.evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        metadata: DUAL_REALM_LOGIN_METADATA,
      }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'policy_disabled' })
  })

  it('k7c dual realm：一个停用、一个读取失败且无启用行 → fail-closed policy_read_failed', async () => {
    const policy = createPolicy({
      policyStatusByKey: { 'app:miniapp': false, 'admin:miniapp': true },
      policyReadFailedByKey: { 'admin:miniapp': true },
    })

    await expect(
      policy.evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        metadata: DUAL_REALM_LOGIN_METADATA,
      }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'policy_read_failed' })
  })

  it('k7c dual realm：一个实际启用、另一个读取失败 → 仍可进入登录链（具体账号由 access policy 判定）', async () => {
    const policy = createPolicy({
      policyStatusByKey: { 'app:miniapp': true, 'admin:miniapp': true },
      policyReadFailedByKey: { 'admin:miniapp': true },
    })

    await expect(
      policy.evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        metadata: DUAL_REALM_LOGIN_METADATA,
      }),
    ).resolves.toEqual({ allow: true, reason: 'allowed' })
  })

  it('k7c dual realm：忽略调用方 policyStatus 覆盖，按 eligible realms 自行解析', async () => {
    const enabled = createPolicy({
      policyStatusByKey: { 'app:miniapp': false, 'admin:miniapp': true },
    })
    await expect(
      enabled.evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        metadata: DUAL_REALM_LOGIN_METADATA,
        policyStatus: false,
      }),
    ).resolves.toEqual({ allow: true, reason: 'allowed' })

    const disabled = createPolicy({
      policyStatusByKey: { 'app:miniapp': false, 'admin:miniapp': false },
    })
    await expect(
      disabled.evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        metadata: DUAL_REALM_LOGIN_METADATA,
        policyStatus: true,
      }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'policy_disabled' })
  })

  it('k7c 单 realm 端点：只读该 realm 的 status（app 启用不能救 admin 停用）', async () => {
    const adminEnabled = createPolicy({
      policyStatusByKey: { 'app:miniapp': false, 'admin:miniapp': true },
    })
    await expect(
      adminEnabled.evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        metadata: ADMIN_ONLY_NATIVE_METADATA,
      }),
    ).resolves.toEqual({ allow: true, reason: 'allowed' })

    const adminDisabled = createPolicy({
      policyStatusByKey: { 'app:miniapp': true, 'admin:miniapp': false },
    })
    await expect(
      adminDisabled.evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        metadata: ADMIN_ONLY_NATIVE_METADATA,
      }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'policy_disabled' })
  })

  it('k7c admin-web 单 realm 行为不变（只看 admin 行）', async () => {
    const enabled = createPolicy({
      policyStatusByKey: { 'app:admin-web': false, 'admin:admin-web': true },
    })
    await expect(
      enabled.evaluateEntry({ declaration: ADMIN_DECLARATION, metadata: ADMIN_LOGIN_METADATA }),
    ).resolves.toEqual({ allow: true, reason: 'allowed' })

    const disabled = createPolicy({
      policyStatusByKey: { 'app:admin-web': true, 'admin:admin-web': false },
    })
    await expect(
      disabled.evaluateEntry({ declaration: ADMIN_DECLARATION, metadata: ADMIN_LOGIN_METADATA }),
    ).resolves.toEqual({ allow: false, code: 40122, reason: 'policy_disabled' })
  })

  it('refresh 元数据：全端允许集下 miniapp 放行（消费者不是 RealmGuard entry）', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({
        declaration: MINIAPP_DECLARATION,
        metadata: {
          realms: [Realm.ADMIN, Realm.APP],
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
    ).resolves.toEqual({ allow: true, reason: 'allowed' })
  })
})

describe('auth policy · access / identity / refresh 决策', () => {
  const ACCESS_ADMIN = {
    realms: [Realm.ADMIN],
    clientTypes: [],
    authenticatedOnly: false,
    authFlow: null,
  } as const
  const SUBJECT = { realm: Realm.ADMIN, clientType: ClientType.ADMIN_WEB } as const

  it('evaluateAccess：all 缺元数据 → allow(metadata_missing)（不 fail-closed）', () => {
    expect(
      createPolicy({ mode: 'all' }).evaluateAccess({
        subject: SUBJECT,
        realmFacts: { consistent: true },
        metadata: null,
      }),
    ).toEqual({ allow: true, reason: 'metadata_missing' })
  })

  it('evaluateAccess：default-deny 缺元数据 → 40122(metadata_missing)', () => {
    expect(
      createPolicy({ mode: 'default-deny' }).evaluateAccess({
        subject: SUBJECT,
        realmFacts: { consistent: true },
        metadata: null,
        failClosedOnMissingMetadata: true,
      }),
    ).toEqual({ allow: false, code: 40122, reason: 'metadata_missing' })
  })

  it('evaluateAccess：身份不一致 → 40121(realm_inconsistent)（先于端点约束）', () => {
    expect(
      createPolicy({ mode: 'all' }).evaluateAccess({
        subject: SUBJECT,
        realmFacts: { consistent: false },
        metadata: { ...ACCESS_ADMIN, realms: [Realm.APP] },
      }),
    ).toEqual({ allow: false, code: 40121, reason: 'realm_inconsistent' })
  })

  it('evaluateAccess：端点 clientType 不允许 → 40122(client_not_allowed)', () => {
    expect(
      createPolicy({ mode: 'all' }).evaluateAccess({
        subject: { realm: Realm.ADMIN, clientType: ClientType.ADMIN_DESKTOP },
        realmFacts: { consistent: true },
        metadata: {
          realms: [Realm.ADMIN],
          clientTypes: [ClientType.ADMIN_WEB],
          authenticatedOnly: false,
          authFlow: null,
        },
      }),
    ).toEqual({ allow: false, code: 40122, reason: 'client_not_allowed' })
  })

  it('assertLoginEntryRealm：admin 账号 × OTP 在所有可承载 admin 的载体放行', () => {
    for (const clientType of [
      ClientType.ADMIN_WEB,
      ClientType.ADMIN_DESKTOP,
      ClientType.MINIAPP,
      ClientType.MOBILE_APP,
    ] as const) {
      expect(() =>
        createPolicy().assertLoginEntryRealm({
          userRealm: Realm.ADMIN,
          clientType,
          channel: LoginChannel.OTP,
          userId: 'u1',
        }),
      ).not.toThrow()
    }
  })

  it('assertLoginEntryRealm：app 账号 × OTP 在 miniapp / mobile-app 放行', () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      expect(() =>
        createPolicy().assertLoginEntryRealm({
          userRealm: Realm.APP,
          clientType,
          channel: LoginChannel.OTP,
          userId: 'u1',
        }),
      ).not.toThrow()
    }
  })

  it('assertLoginEntryRealm：上限放开后 app 账号走 admin-web / admin-desktop OTP 静态放行（由策略行收窄）', () => {
    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.ADMIN,
        clientType: ClientType.MINIAPP,
        channel: LoginChannel.OTP,
        userId: 'u1',
      }),
    ).not.toThrow()

    for (const clientType of [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const) {
      expect(() =>
        createPolicy().assertLoginEntryRealm({
          userRealm: Realm.APP,
          clientType,
          channel: LoginChannel.OTP,
          userId: 'u1',
        }),
      ).not.toThrow()
    }
  })

  it('assertLoginEntryRealm：最终通道矩阵（OPAQUE/QR 双域 + 载体能力；OAuth admin；WeChat app）', () => {
    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.APP,
        clientType: ClientType.MINIAPP,
        channel: LoginChannel.WECHAT,
      }),
    ).not.toThrow()

    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.ADMIN,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.WECHAT,
      }),
    ).toThrow(WalnutAdminExceptionIdentityRealmConflict)

    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.ADMIN,
        clientType: ClientType.MINIAPP,
        channel: LoginChannel.WECHAT,
      }),
    ).toThrow(WalnutAdminExceptionIdentityRealmConflict)

    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.APP,
        clientType: ClientType.MINIAPP,
        channel: 'bogus' as never,
      }),
    ).toThrow(WalnutAdminExceptionIdentityRealmConflict)

    // OPAQUE 双域且四端均具备 opaqueClient 能力（miniapp 经 WXWebAssembly 适配）→ 全部放行
    for (const userRealm of [Realm.ADMIN, Realm.APP] as const) {
      for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
        expect(() =>
          createPolicy().assertLoginEntryRealm({
            userRealm,
            clientType,
            channel: LoginChannel.OPAQUE,
          }),
        ).not.toThrow()
      }
    }

    // OAuth admin only
    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.APP,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OAUTH,
      }),
    ).toThrow(WalnutAdminExceptionIdentityRealmConflict)

    // QR 双域
    for (const userRealm of [Realm.ADMIN, Realm.APP] as const) {
      expect(() =>
        createPolicy().assertLoginEntryRealm({
          userRealm,
          clientType: ClientType.MINIAPP,
          channel: LoginChannel.QR,
        }),
      ).not.toThrow()
    }
  })

  it('assertCarrierRealm：纵深断言仍是 40121（未知载体 / realm 默认拒绝）', () => {
    expect(() =>
      createPolicy().assertCarrierRealm({
        userRealm: 'bogus' as never,
        clientType: ClientType.ADMIN_WEB,
        userId: 'u1',
      }),
    ).toThrow(WalnutAdminExceptionClientMismatch)

    expect(() =>
      createPolicy().assertCarrierRealm({
        userRealm: Realm.ADMIN,
        clientType: ClientType.MINIAPP,
        userId: 'u1',
      }),
    ).not.toThrow()
  })

  it('evaluateIdentityConsistency：只比较 realm / ct（无 derived realm 分支）', () => {
    const consistent = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.ADMIN,
      tokenClientType: ClientType.ADMIN_WEB,
      sessionRealm: Realm.ADMIN,
      sessionClientType: ClientType.ADMIN_WEB,
      shareAllowed: false,
    })
    expect(consistent).toEqual({ consistent: true, clientMismatch: false })

    const share = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.ADMIN,
      tokenClientType: ClientType.ADMIN_DESKTOP,
      sessionRealm: Realm.ADMIN,
      sessionClientType: ClientType.ADMIN_WEB,
      shareAllowed: true,
    })
    expect(share).toEqual({ consistent: true, clientMismatch: false })

    const mismatch = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.ADMIN,
      tokenClientType: ClientType.ADMIN_DESKTOP,
      sessionRealm: Realm.ADMIN,
      sessionClientType: ClientType.ADMIN_WEB,
      shareAllowed: false,
    })
    expect(mismatch).toEqual({ consistent: false, clientMismatch: true })

    // K7c：miniapp / mobile-app 可承载 admin → admin × miniapp 一致
    const adminMini = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.ADMIN,
      tokenClientType: ClientType.MINIAPP,
      sessionRealm: Realm.ADMIN,
      sessionClientType: ClientType.MINIAPP,
      shareAllowed: false,
    })
    expect(adminMini).toEqual({ consistent: true, clientMismatch: false })

    // 上限放开：app 账号可出现在 admin-web 载体（策略行负责收窄），静态一致
    const appAdminWeb = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.APP,
      tokenClientType: ClientType.ADMIN_WEB,
      sessionRealm: Realm.APP,
      sessionClientType: ClientType.ADMIN_WEB,
      shareAllowed: false,
    })
    expect(appAdminWeb).toEqual({ consistent: true, clientMismatch: false })

    // 未知载体仍算不一致（默认拒绝）
    const unknownCarrier = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.APP,
      tokenClientType: 'bogus' as never,
      sessionRealm: Realm.APP,
      sessionClientType: ClientType.MINIAPP,
      shareAllowed: true,
    })
    expect(unknownCarrier).toEqual({ consistent: false, clientMismatch: true })

    const appMini = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.APP,
      tokenClientType: ClientType.MINIAPP,
      sessionRealm: Realm.APP,
      sessionClientType: ClientType.MINIAPP,
      shareAllowed: false,
    })
    expect(appMini).toEqual({ consistent: true, clientMismatch: false })

    // shareToken 只放宽 ct 不一致，不放宽未知载体 / 非法 realm
    const sharedButInvalidCarrier = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.APP,
      tokenClientType: 'bogus' as never,
      sessionRealm: Realm.APP,
      sessionClientType: ClientType.MINIAPP,
      shareAllowed: true,
    })
    expect(sharedButInvalidCarrier).toEqual({ consistent: false, clientMismatch: true })
  })

  it('evaluateRefresh：请求声明 × 行 ct + 行 (realm, clientType) 载体矩阵', () => {
    expect(
      createPolicy().evaluateRefresh({
        rowRealm: Realm.ADMIN,
        rowClientType: ClientType.ADMIN_WEB,
        requestClientType: ClientType.MINIAPP,
        shareAllowed: false,
      }),
    ).toEqual({ allow: false, code: 40121, clientMismatch: true })

    // 上限放开：app 行在 admin-web 静态允许；未知载体仍 40121
    expect(
      createPolicy().evaluateRefresh({
        rowRealm: Realm.APP,
        rowClientType: ClientType.ADMIN_WEB,
        shareAllowed: false,
      }),
    ).toEqual({ allow: true, clientMismatch: false })

    expect(
      createPolicy().evaluateRefresh({
        rowRealm: Realm.APP,
        rowClientType: 'bogus' as never,
        shareAllowed: false,
      }),
    ).toEqual({ allow: false, code: 40121, clientMismatch: true })

    // K7c：miniapp 可承载 admin；admin × miniapp 行放行
    expect(
      createPolicy().evaluateRefresh({
        rowRealm: Realm.ADMIN,
        rowClientType: ClientType.MINIAPP,
        shareAllowed: false,
      }),
    ).toEqual({ allow: true, clientMismatch: false })

    // 合法组合：admin-web + admin / miniapp + app
    expect(
      createPolicy().evaluateRefresh({
        rowRealm: Realm.ADMIN,
        rowClientType: ClientType.ADMIN_WEB,
        shareAllowed: false,
      }),
    ).toEqual({ allow: true, clientMismatch: false })

    expect(
      createPolicy().evaluateRefresh({
        rowRealm: Realm.APP,
        rowClientType: ClientType.MINIAPP,
        shareAllowed: false,
      }),
    ).toEqual({ allow: true, clientMismatch: false })

    expect(
      createPolicy().evaluateRefresh({
        rowRealm: Realm.ADMIN,
        rowClientType: ClientType.ADMIN_WEB,
        requestClientType: ClientType.MINIAPP,
        shareAllowed: true,
      }),
    ).toEqual({ allow: true, clientMismatch: false })
  })
})

describe('auth policy · assertLoginEntryAllowed（静态 + 策略行收窄，fail-closed）', () => {
  it('静态矩阵放行且策略行启用 / 白名单包含通道 → 放行（app × admin-web OTP）', async () => {
    await expect(
      createPolicy({
        policyFieldsByKey: {
          'app:admin-web': { allowedLoginChannels: ['otp', 'opaque', 'qr'] },
        },
      }).assertLoginEntryAllowed({
        userRealm: Realm.APP,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
        userId: 'u1',
      }),
    ).resolves.toBeUndefined()
  })

  it('allowed_login_channels 排除 otp → 40122（ClientNotAllowed），如 app/admin-web 关闭 OTP', async () => {
    await expect(
      createPolicy({
        policyFieldsByKey: {
          'app:admin-web': { allowedLoginChannels: ['qr'] },
        },
      }).assertLoginEntryAllowed({
        userRealm: Realm.APP,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
        userId: 'u1',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
  })

  it('策略行 status=false → 40122', async () => {
    await expect(
      createPolicy({ policyStatus: false }).assertLoginEntryAllowed({
        userRealm: Realm.ADMIN,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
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
          userRealm: Realm.APP,
          clientType: ClientType.ADMIN_WEB,
          channel: LoginChannel.OTP,
        }),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    }
  })

  it('静态矩阵不允许仍优先 40137（即使策略行启用且白名单放行）', async () => {
    await expect(
      createPolicy({
        policyFieldsByKey: {
          'app:admin-web': { allowedLoginChannels: ['otp', 'oauth'] },
        },
      }).assertLoginEntryAllowed({
        userRealm: Realm.APP,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OAUTH,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionIdentityRealmConflict)
  })
})

describe('auth policy · shared 端点跨 realm 准入（realm 是账号域，clientType 是载体）', () => {
  const ALL_CLIENT_TYPES = [
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  ] as const

  it('shared 端点声明 [admin, app] 且不限端：两个账号域 × 四端全部放行', () => {
    const metadata = {
      realms: [Realm.ADMIN, Realm.APP],
      clientTypes: [],
      authenticatedOnly: false,
      authFlow: null,
    } as const

    for (const realm of [Realm.ADMIN, Realm.APP] as const) {
      for (const clientType of ALL_CLIENT_TYPES) {
        expect(
          createPolicy({ mode: 'all' }).evaluateAccess({
            subject: { realm, clientType },
            realmFacts: { consistent: true },
            metadata,
          }),
          `${realm} × ${clientType} 应放行（权限 / 角色由 AuthorizationGuard 另行判定）`,
        ).toEqual({ allow: true, reason: 'allowed' })
      }
    }
  })

  it('历史 @RequireRealm(ADMIN) 的 shared 端点：app realm 在准入层 40122(realm_not_allowed)，先于权限判定', () => {
    // 对照：这不是 40109（同设备重复认证）也不是 40121（身份不一致），而是端点 realm 白名单拒绝。
    const metadata = {
      realms: [Realm.ADMIN],
      clientTypes: [],
      authenticatedOnly: false,
      authFlow: null,
    } as const

    for (const clientType of ALL_CLIENT_TYPES) {
      expect(
        createPolicy({ mode: 'all' }).evaluateAccess({
          subject: { realm: Realm.APP, clientType },
          realmFacts: { consistent: true },
          metadata,
        }),
        `app × ${clientType}`,
      ).toEqual({ allow: false, code: 40122, reason: 'realm_not_allowed' })
    }
  })

  it('若仅在「加密响应能力」上收窄 clientType：app realm 的 Web/Desktop 仍放行，native 被 40122(client_not_allowed)', () => {
    // 证明 clientType 收窄与 realm 正交：app realm 不因账号域被拒；native 的拒绝理由是能力而非 realm。
    const metadata = {
      realms: [Realm.ADMIN, Realm.APP],
      clientTypes: [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP],
      authenticatedOnly: false,
      authFlow: null,
    } as const

    for (const realm of [Realm.ADMIN, Realm.APP] as const) {
      for (const clientType of [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const) {
        expect(
          createPolicy({ mode: 'all' }).evaluateAccess({
            subject: { realm, clientType },
            realmFacts: { consistent: true },
            metadata,
          }),
          `${realm} × ${clientType}`,
        ).toEqual({ allow: true, reason: 'allowed' })
      }

      for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
        expect(
          createPolicy({ mode: 'all' }).evaluateAccess({
            subject: { realm, clientType },
            realmFacts: { consistent: true },
            metadata,
          }),
          `${realm} × ${clientType}`,
        ).toEqual({ allow: false, code: 40122, reason: 'client_not_allowed' })
      }
    }
  })
})
