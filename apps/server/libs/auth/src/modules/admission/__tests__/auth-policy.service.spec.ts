import type { ConfigService } from '@nestjs/config'
import type { IWalnutAdminAuthEntryPolicyInput } from '../auth-policy.service'
import {
  WalnutAdminExceptionClientMismatch,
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
 * - 端策略 status=false → 40122（读取失败 / 未装配不据此拒绝）。
 * mode 解析默认 observe，禁止从旧开关推导。
 */

interface IPolicyOptions {
  mode?: string
  policyStatus?: boolean
  policyStatusThrows?: boolean
}

function createPolicy(options: IPolicyOptions = {}): AuthPolicyService {
  const configService = {
    get: (key: string) => {
      if (key === 'auth.admission.mode') return options.mode
      return undefined
    },
  }

  const clientPolicyService =
    options.policyStatus === undefined && options.policyStatusThrows !== true
      ? undefined
      : {
          resolve: async () => {
            if (options.policyStatusThrows === true) {
              throw new Error('policy read failed')
            }
            return { status: options.policyStatus ?? true }
          },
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

describe('auth policy · AUTH_ADMISSION_MODE 解析', () => {
  it('未装配 / 未配置 → observe（K2 硬默认）', () => {
    expect(new AuthPolicyService().getAdmissionMode()).toBe('observe')
    expect(createPolicy().getAdmissionMode()).toBe('observe')
  })

  it('显式 entry / all / default-deny 原样返回（all/default-deny 由 K4/K5 消费）', () => {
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

  it('推导 realm 不在允许集 → 40122(realm_not_allowed)', async () => {
    const policy = createPolicy()

    await expect(
      policy.evaluateEntry({
        declaration: ADMIN_DECLARATION,
        metadata: {
          realms: [Realm.APP],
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

  it('策略读取失败 → 不据此拒绝（既有登录链可用性语义）', async () => {
    const policy = createPolicy({ policyStatusThrows: true })

    await expect(
      policy.evaluateEntry({ declaration: ADMIN_DECLARATION, metadata: ADMIN_LOGIN_METADATA }),
    ).resolves.toEqual({ allow: true, reason: 'allowed' })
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

describe('auth policy · K4 access / identity / refresh 决策', () => {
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

  it('assertLoginEntryRealm：K7c admin 账号走 miniapp 放行 / app 账号走 admin-web → 40137', () => {
    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.ADMIN,
        clientType: ClientType.MINIAPP,
        channel: LoginChannel.OTP,
        userId: 'u1',
      }),
    ).not.toThrow()

    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.APP,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.OTP,
        userId: 'u1',
      }),
    ).toThrow(WalnutAdminExceptionIdentityRealmConflict)
  })

  it('assertLoginEntryRealm：通道矩阵 —— APP_PASSWORD / WECHAT 只服务 app，OPAQUE / OAUTH / QR 只服务 admin', () => {
    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.APP,
        clientType: ClientType.MINIAPP,
        channel: LoginChannel.APP_PASSWORD,
      }),
    ).not.toThrow()

    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.ADMIN,
        clientType: ClientType.ADMIN_WEB,
        channel: LoginChannel.APP_PASSWORD,
      }),
    ).toThrow(WalnutAdminExceptionIdentityRealmConflict)

    expect(() =>
      createPolicy().assertLoginEntryRealm({
        userRealm: Realm.ADMIN,
        clientType: ClientType.MINIAPP,
        channel: LoginChannel.WECHAT,
      }),
    ).toThrow(WalnutAdminExceptionIdentityRealmConflict)

    for (const channel of [LoginChannel.OPAQUE, LoginChannel.OAUTH, LoginChannel.QR] as const) {
      expect(() =>
        createPolicy().assertLoginEntryRealm({
          userRealm: Realm.APP,
          clientType: ClientType.MINIAPP,
          channel,
        }),
      ).toThrow(WalnutAdminExceptionIdentityRealmConflict)
    }
  })

  it('assertCarrierRealm：纵深断言仍是 40121（登录入口主判定是 40137）', () => {
    expect(() =>
      createPolicy().assertCarrierRealm({
        userRealm: Realm.APP,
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

    // 载体不允许该域同样算不一致（app 账号不能出现在 admin-web 载体）
    const appAdminWeb = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.APP,
      tokenClientType: ClientType.ADMIN_WEB,
      sessionRealm: Realm.APP,
      sessionClientType: ClientType.ADMIN_WEB,
      shareAllowed: false,
    })
    expect(appAdminWeb).toEqual({ consistent: false, clientMismatch: true })

    const appMini = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.APP,
      tokenClientType: ClientType.MINIAPP,
      sessionRealm: Realm.APP,
      sessionClientType: ClientType.MINIAPP,
      shareAllowed: false,
    })
    expect(appMini).toEqual({ consistent: true, clientMismatch: false })

    // shareToken 只放宽 ct 不一致，不放宽「载体不能承载该域」
    const sharedButInvalidCarrier = createPolicy().evaluateIdentityConsistency({
      tokenRealm: Realm.APP,
      tokenClientType: ClientType.ADMIN_WEB,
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

    // admin-web 只承载 admin；app 行必须 40121
    expect(
      createPolicy().evaluateRefresh({
        rowRealm: Realm.APP,
        rowClientType: ClientType.ADMIN_WEB,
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
