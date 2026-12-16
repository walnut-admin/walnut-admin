import type { IWalnutAdminClientContext } from '../../client/client-context'
import { Buffer } from 'node:buffer'
import {
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionUserBannedToSignin,
  WalnutAdminExceptionWechatRealmConflict,
} from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut-server/identity'
import { ClientType, Realm } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { WechatAuthService } from '../wechat-auth.service'

/**
 * 账号域边界 + 换绑写腿的口径：
 * - `/bind`、`/unbind`、`/phone/change` 只服务 **app realm** 用户（admin AT 走到这里会
 *   把微信绑定挂到管理员账号上，并让该 openid 之后固定 40136/40133）；
 * - `/phone/change` 对「新号尚未被任何人使用」的常见分支必须 **更新** 当前用户的唯一
 *   login 手机号行（`uq_identity (user_id, type, purpose)`），不能 `createIdentity` 撞唯一键。
 *
 * 全部经最小 mock 驱动，不发真实请求；真实 PG 路径由 api-spec 覆盖。
 */

const MINIAPP_CONTEXT: IWalnutAdminClientContext = {
  clientType: ClientType.MINIAPP,
  isBrowser: false,
  declared: true,
}

const EM = { query: vi.fn(async () => []) } as never

function makeService(options: {
  realm: string
  phones?: Record<string, string>
  openid?: string
  unionid?: string
  bindingUserId?: string
  unionUserIds?: string[]
  phoneIdentity?: { status?: boolean; verified?: boolean }
}) {
  const wechatApi = {
    code2Session: vi.fn(async () => {
      if (options.openid !== undefined) {
        return { openid: options.openid, unionid: options.unionid ?? null }
      }
      throw new Error('sentinel: code2Session reached')
    }),
    getAppId: vi.fn(() => 'wx-unit-appid'),
    getPhoneNumber: vi.fn(async (phoneCode: string) => {
      const phone = options.phones?.[phoneCode]
      if (phone !== undefined) {
        return { phoneNumber: phone, purePhoneNumber: phone, countryCode: '86' }
      }
      throw new Error('sentinel: getPhoneNumber reached')
    }),
  }
  const setting = { isAuthEnabled: vi.fn(async () => true) }
  const userRepo = {
    findUserByUserId: vi.fn(async () => ({ id: 'user-1', realm: options.realm })),
  }
  const phoneIdentityRow = {
    userId: 'user-1',
    status: options.phoneIdentity?.status ?? true,
    verified: options.phoneIdentity?.verified ?? true,
  }
  const identityRepo = {
    findManyByValueHash: vi.fn(async (_type: string, _purpose: string, valueHash: string) =>
      valueHash === 'hash:13900139000' ? [phoneIdentityRow] : [],
    ),
    createIdentity: vi.fn(async () => undefined),
    upsertIdentity: vi.fn(async () => undefined),
  }
  const identityShared = {
    findIdentity: vi.fn(async () => null),
    generateValueHash: vi.fn((value: string) => `hash:${value}`),
    prepareIdentityValue: vi.fn((_type: string, value: string) => ({
      value: `encrypted:${value}`,
      valueHash: `hash:${value}`,
      maskedValue: '138****8000',
    })),
  }
  const wechatRepo = {
    findByAppIdAndOpenId: vi.fn(async () =>
      options.bindingUserId === undefined
        ? null
        : { id: 'binding-1', userId: options.bindingUserId },
    ),
    findByUnionId: vi.fn(async () => (options.unionUserIds ?? []).map((userId) => ({ userId }))),
    findByUserId: vi.fn(async (): Promise<Array<{ appId: string; openid: string }>> => []),
    bind: vi.fn(async () => undefined),
    unbind: vi.fn(async () => undefined),
    touchLastLogin: vi.fn(async () => undefined),
  }
  const userShared = {
    getAccessTokenPayloadWhenUserExisted: vi.fn(async () => ({ userId: 'user-1' })),
    getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser: vi.fn(async () => ({
      userId: 'user-1',
      realm: Realm.APP,
    })),
  }
  const authShared = {
    generateAuthTokens: vi.fn(async () => ({
      accessToken: 'at-new',
      refreshTokenJti: 'rt-new',
      authSessionKey: Buffer.from('session-key').toString('base64'),
      clientType: 'miniapp',
      sessionId: 'newsid0000000000000000000000000',
    })),
    compensateIssuedSession: vi.fn(async () => undefined),
  }
  const miniAppSign = {
    issue: vi.fn(async () => ({ signKey: 'sign-key', signKeyId: 'key-id', expiresAt: 123456 })),
  }
  const clientPolicy = {
    resolve: vi.fn(async () => ({})),
    resolveAbsoluteTtlSeconds: vi.fn(async () => 3600),
  }
  const tokenService = { getRefreshTokenExpireSeconds: () => 3600 }
  const authSignoutService = {
    doSignout: vi.fn(async (..._args: unknown[]) => undefined),
  }

  const service = new WechatAuthService(
    wechatApi as never,
    {} as never,
    setting as never,
    userRepo as never,
    userShared as never,
    identityRepo as never,
    identityShared as never,
    wechatRepo as never,
    authShared as never,
    miniAppSign as never,
    clientPolicy as never,
    tokenService as never,
    authSignoutService as never,
    { emit: vi.fn() } as never,
    new AuthPolicyService(undefined, {
      resolveWithMeta: vi.fn(async () => ({
        policy: { status: true },
        readFailed: false,
        source: 'default' as const,
        version: 0,
      })),
    } as never),
  )

  return {
    service,
    wechatApi,
    userRepo,
    userShared,
    identityRepo,
    identityShared,
    wechatRepo,
    authShared,
    miniAppSign,
    authSignoutService,
    setting,
  }
}

describe('wechatAuthService：绑定类端点的账号域边界', () => {
  it('bind：admin realm 用户 → 40122，且不调微信 / 不写绑定', async () => {
    const { service, wechatApi } = makeService({ realm: Realm.ADMIN })

    await expect(
      service.bind('admin-user', { loginCode: 'code', phoneCode: 'phone-code' }, 'device-1', EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    expect(wechatApi.code2Session).not.toHaveBeenCalled()
  })

  it('unbind：admin realm 用户 → 40122，且不消费 step-up 手机号 code', async () => {
    const { service, wechatApi } = makeService({ realm: Realm.ADMIN })

    await expect(service.unbind('admin-user', 'phone-code', 'device-1', EM)).rejects.toBeInstanceOf(
      WalnutAdminExceptionClientNotAllowed,
    )
    expect(wechatApi.getPhoneNumber).not.toHaveBeenCalled()
  })

  it('changePhone：admin realm 用户 → 40122，且不签发/不换绑', async () => {
    const { service, wechatApi, authSignoutService } = makeService({ realm: Realm.ADMIN })

    await expect(
      service.changePhone(
        'admin-user',
        { newPhoneCode: 'new-code', oldPhoneCode: 'old-code' },
        'device-1',
        MINIAPP_CONTEXT,
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    expect(wechatApi.getPhoneNumber).not.toHaveBeenCalled()
    expect(authSignoutService.doSignout).not.toHaveBeenCalled()
  })

  it('app realm 用户通过账号域检查（bind 继续走到 code2Session）', async () => {
    const { service } = makeService({ realm: Realm.APP })

    await expect(
      service.bind('app-user', { loginCode: 'code', phoneCode: 'phone-code' }, 'device-1', EM),
    ).rejects.toThrow('sentinel: code2Session reached')
  })
})

describe('wechatAuthService.login：已绑定微信指向非 app realm 用户', () => {
  it('已有 binding 指向 admin 用户 → 40136（不建号、不绑定、不签发 token）', async () => {
    const { service, identityRepo, wechatRepo, authShared } = makeService({
      realm: Realm.ADMIN,
      openid: 'openid-binding-unit',
      bindingUserId: 'user-1',
    })

    await expect(service.login('login-code', 'device-1', MINIAPP_CONTEXT)).rejects.toBeInstanceOf(
      WalnutAdminExceptionWechatRealmConflict,
    )

    // 40136 语义：入口直接拒绝，不建号、不绑定、不刷新绑定时间、不签发 token
    expect(identityRepo.createIdentity).not.toHaveBeenCalled()
    expect(identityRepo.upsertIdentity).not.toHaveBeenCalled()
    expect(wechatRepo.bind).not.toHaveBeenCalled()
    expect(wechatRepo.touchLastLogin).not.toHaveBeenCalled()
    expect(authShared.generateAuthTokens).not.toHaveBeenCalled()
  })
})

describe('wechatAuthService.phoneLogin：手机号归属非 app realm 用户', () => {
  it('手机号属于 admin 用户 → 40136（不建号、不绑定、不签发 token）', async () => {
    const { service, identityRepo, wechatRepo, authShared } = makeService({
      realm: Realm.ADMIN,
      phones: { 'phone-code': '13900139000' },
      openid: 'openid-phone-login-unit',
    })

    await expect(
      service.phoneLogin(
        { phoneCode: 'phone-code', loginCode: 'login-code' },
        'device-1',
        MINIAPP_CONTEXT,
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionWechatRealmConflict)

    // 40136 语义：入口直接拒绝，不建号、不绑定、不签发 token
    expect(identityRepo.createIdentity).not.toHaveBeenCalled()
    expect(identityRepo.upsertIdentity).not.toHaveBeenCalled()
    expect(wechatRepo.bind).not.toHaveBeenCalled()
    expect(authShared.generateAuthTokens).not.toHaveBeenCalled()
  })

  it('unionid 指向 admin 用户 → 40136（不建号、不绑定、不签发 token）', async () => {
    const { service, identityRepo, wechatRepo, authShared } = makeService({
      realm: Realm.ADMIN,
      phones: { 'phone-code': '13700137000' },
      openid: 'openid-unionid-unit',
      unionid: 'unionid-admin-unit',
      unionUserIds: ['user-1'],
    })

    await expect(
      service.phoneLogin(
        { phoneCode: 'phone-code', loginCode: 'login-code' },
        'device-1',
        MINIAPP_CONTEXT,
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionWechatRealmConflict)

    // unionid 归并命中 admin 用户同样按 40136 拒绝：不建号、不绑定、不签发 token
    expect(identityRepo.createIdentity).not.toHaveBeenCalled()
    expect(identityRepo.upsertIdentity).not.toHaveBeenCalled()
    expect(wechatRepo.bind).not.toHaveBeenCalled()
    expect(authShared.generateAuthTokens).not.toHaveBeenCalled()
  })
})

describe('wechatAuthService.changePhone：换绑写腿必须是 upsert', () => {
  it('新号未被任何人使用 → upsertIdentity（更新当前用户唯一 login 手机号行），不 createIdentity', async () => {
    const { service, identityRepo, identityShared, authSignoutService } = makeService({
      realm: Realm.APP,
      phones: { 'old-code': '13900139000', 'new-code': '13800138000' },
    })
    // 让流程在全端下线（doSignout）处停住：后面是 token 签发（本用例不关心），
    // 但 upsert 已经发生 —— 以此断言写腿形态。
    authSignoutService.doSignout.mockRejectedValueOnce(new Error('sentinel: after upsert'))

    await expect(
      service.changePhone(
        'user-1',
        { newPhoneCode: 'new-code', oldPhoneCode: 'old-code' },
        'device-1',
        MINIAPP_CONTEXT,
        EM,
      ),
    ).rejects.toThrow('sentinel: after upsert')

    expect(identityShared.prepareIdentityValue).toHaveBeenCalledWith(
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      '13800138000',
    )
    expect(identityRepo.upsertIdentity).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        type: WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
        purpose: WalnutAdminConstSysUserIdentityPurpose.LOGIN,
        valueHash: 'hash:13800138000',
      }),
      EM,
    )
    expect(identityRepo.createIdentity).not.toHaveBeenCalled()
  })

  it('换绑走 security-policy 全端下线，并在签发后保留新会话 sid（BE-05）', async () => {
    const { service, authSignoutService, authShared } = makeService({
      realm: Realm.APP,
      phones: { 'old-code': '13900139000', 'new-code': '13800138000' },
    })

    const result = await service.changePhone(
      'user-1',
      { newPhoneCode: 'new-code', oldPhoneCode: 'old-code' },
      'device-1',
      MINIAPP_CONTEXT,
      EM,
    )

    expect(result.status).toBe('bound')
    expect(authSignoutService.doSignout).toHaveBeenCalledExactlyOnceWith(
      'user-1',
      { trigger: 'security-policy', revokeReason: 'updatePhoneNumber' },
      EM,
      expect.objectContaining({ preserveSessionIds: expect.any(Set) }),
    )
    const options = authSignoutService.doSignout.mock.calls[0]?.[3] as {
      preserveSessionIds: Set<string>
    }
    // 新会话 sid 必须在提交前加入保留集（提交后 hook 清理旧会话时不能删新键）
    expect(options.preserveSessionIds.has('newsid0000000000000000000000000')).toBe(true)
    expect(authShared.generateAuthTokens).toHaveBeenCalledOnce()
  })

  it('换绑签发失败（如 reject 策略 40122）：错误原样抛出，事务回滚由 after-commit 语义保证旧会话不被删', async () => {
    const { service, authSignoutService, authShared } = makeService({
      realm: Realm.APP,
      phones: { 'old-code': '13900139000', 'new-code': '13800138000' },
    })
    authShared.generateAuthTokens.mockRejectedValueOnce(new Error('reject-policy-denied'))

    await expect(
      service.changePhone(
        'user-1',
        { newPhoneCode: 'new-code', oldPhoneCode: 'old-code' },
        'device-1',
        MINIAPP_CONTEXT,
        EM,
      ),
    ).rejects.toThrow('reject-policy-denied')

    // 旧会话清理只在 doSignout 的 after-commit hook 里（调用行本身已发生，但
    // 单元测试未执行 hook）；若签发失败，controller 事务回滚时 hook 不会运行 → 不删旧会话。
    expect(authSignoutService.doSignout).toHaveBeenCalledOnce()
    const options = authSignoutService.doSignout.mock.calls[0]?.[3] as {
      preserveSessionIds: Set<string>
    }
    expect(options.preserveSessionIds.size).toBe(0)
  })

  it('signKey 签发失败 → 补偿删除刚建 Redis 会话（BE-18）', async () => {
    const { service, miniAppSign, authShared } = makeService({
      realm: Realm.APP,
      phones: { 'old-code': '13900139000', 'new-code': '13800138000' },
    })
    miniAppSign.issue.mockRejectedValueOnce(new Error('sign key down'))

    await expect(
      service.changePhone(
        'user-1',
        { newPhoneCode: 'new-code', oldPhoneCode: 'old-code' },
        'device-1',
        MINIAPP_CONTEXT,
        EM,
      ),
    ).rejects.toThrow('sign key down')

    expect(authShared.compensateIssuedSession).toHaveBeenCalledExactlyOnceWith(
      'user-1',
      'device-1',
      'newsid0000000000000000000000000',
    )
  })
})

describe('wechatAuthService：unbind / phoneLogin 身份状态与撤销语义（BE-05 / BE-06）', () => {
  it('unbind：走 security-policy 全端下线（撤 RT + bump av + 提交后清缓存）', async () => {
    const { service, wechatRepo, authSignoutService } = makeService({
      realm: Realm.APP,
      phones: { 'phone-code': '13900139000' },
    })
    wechatRepo.findByUserId = vi.fn(async () => [{ appId: 'wx-unit-appid', openid: 'openid-1' }])

    await expect(service.unbind('user-1', 'phone-code', 'device-1', EM)).resolves.toBe(true)

    expect(authSignoutService.doSignout).toHaveBeenCalledExactlyOnceWith(
      'user-1',
      { trigger: 'security-policy', revokeReason: 'userKickOther' },
      EM,
    )
  })

  it('phoneLogin：禁用 phone identity → 40104（统一身份状态判据）', async () => {
    const { service } = makeService({
      realm: Realm.APP,
      phones: { 'phone-code': '13900139000' },
      openid: 'openid-phone-disabled',
      phoneIdentity: { status: false, verified: true },
    })

    await expect(
      service.phoneLogin(
        { phoneCode: 'phone-code', loginCode: 'login-code' },
        'device-1',
        MINIAPP_CONTEXT,
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionUserBannedToSignin)
  })

  it('phoneLogin：未验证 phone identity → 40104（统一身份状态判据）', async () => {
    const { service } = makeService({
      realm: Realm.APP,
      phones: { 'phone-code': '13900139000' },
      openid: 'openid-phone-unverified',
      phoneIdentity: { status: true, verified: false },
    })

    await expect(
      service.phoneLogin(
        { phoneCode: 'phone-code', loginCode: 'login-code' },
        'device-1',
        MINIAPP_CONTEXT,
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionUserBannedToSignin)
  })
})
