import {
  WalnutAdminExceptionIdentityRealmConflict,
  WalnutAdminExceptionSignupBanned,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'

import { AuthPolicyService } from '../../admission/auth-policy.service'
import { OAuthLoginService } from '../../oauth/shared/oauth-login.service'
import { AuthGoogleService } from '../google.service'

/**
 * Google 同邮箱复用的前提是 identity `verified === true && status === true`。
 * 判定口径（与 google.service Step 2 一一对应）：
 * - 已验证 + 启用 → 复用该用户并补 OAuth 绑定；
 * - 未验证 / 停用 → 拒绝（同邮箱不能建第二行 identity，也不允许 OAuth 复活停用行）；
 * - 只有「无同邮箱 identity」才进入注册开关 / 建号分支；
 * - realm 主判定（OAuth 通道只服务 admin）先于邮箱复用 / 补绑，拒绝时不产生绑定副作用。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const GOOGLE_SUB = 'google-sub-1'
const EMAIL = 'a@example.com'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

interface IIdentityRow {
  userId: string
  verified: boolean
  status: boolean
}

/**
 * 真实 `withWalnutRlsTransaction` 的假 DataSource：走 libs/db 的同一份生命周期，
 * 只把连接/事务换成内存桩。**不用模块级 `vi.mock`** —— 共享测试预设是
 * `isolate: false`，模块 mock 会泄漏给其它文件（全量跑时反而失效）。
 */
function createFakeDataSource(options: { commitError?: Error } = {}) {
  const manager = { marker: 'manager', query: vi.fn(async () => []) }
  const queryRunner = {
    manager,
    isTransactionActive: true,
    connect: vi.fn(async () => undefined),
    startTransaction: vi.fn(async () => undefined),
    commitTransaction: vi.fn(async () => {
      if (options.commitError !== undefined) {
        throw options.commitError
      }
    }),
    rollbackTransaction: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    query: vi.fn(async () => []),
  }

  return {
    manager,
    queryRunner,
    dataSource: { createQueryRunner: vi.fn(() => queryRunner) },
  }
}

function createService(
  options: {
    identity?: IIdentityRow | null
    newUserSignup?: number
    userRealm?: string
    commitError?: Error
  } = {},
) {
  const payload = { userId: USER_ID, userName: 'spec-user' }
  const fake = createFakeDataSource({ commitError: options.commitError })

  const userRepo = {
    findUserByUserId: vi.fn(async () => ({
      id: USER_ID,
      userName: 'spec-user',
      status: true,
      realm: options.userRealm ?? 'admin',
    })),
  }
  const identityRepo = {
    findByValueHash: vi.fn(async () => options.identity ?? null),
    createIdentity: vi.fn(async () => ({})),
  }
  const identityShared = {
    generateValueHash: vi.fn((value: string) => `hash:${value}`),
    prepareIdentityValue: vi.fn((type: string, value: string) => ({
      value: `enc:${value}`,
      valueHash: `hash:${value}`,
      maskedValue: `mask:${type}`,
    })),
  }
  const oauthRepo = {
    findByProviderAndProviderId: vi.fn(async () => null),
    bindOAuthForUser: vi.fn(async () => ({})),
  }
  const userShared = {
    getAccessTokenPayloadWhenUserExisted: vi.fn(async () => payload),
    getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser: vi.fn(async () => payload),
  }
  const appSettings = {
    getAuthOAuthGoogleConfig: vi.fn(async () => ({
      authEnable: 1,
      newUserSignup: options.newUserSignup ?? 0,
    })),
  }
  const clientPolicyService = {
    resolveWithMeta: vi.fn(async () => ({
      policy: { status: true },
      readFailed: false,
      source: 'default' as const,
      version: 0,
    })),
  }
  const authPolicyService = new AuthPolicyService(undefined, clientPolicyService as never)
  const authShared = {
    generateAuthTokens: vi.fn(async () => ({
      userId: USER_ID,
      accessToken: 'at-1',
      refreshTokenJti: 'jti-1',
      clientType: 'admin-web',
      authSessionKey: 'sk-1',
      sessionId: 'session-1',
    })),
    compensateIssuedSession: vi.fn(async () => undefined),
  }

  const welcomeService = { sendWelcomeByType: vi.fn(async () => undefined) }
  const oauthLoginService = new OAuthLoginService(
    fake.dataSource as never,
    userShared as never,
    userRepo as never,
    identityRepo as never,
    identityShared as never,
    oauthRepo as never,
    welcomeService as never,
    appSettings as never,
    authShared as never,
    authPolicyService,
  )
  const service = new AuthGoogleService(oauthLoginService)

  return {
    service,
    oauthLoginService,
    userShared,
    userRepo,
    identityRepo,
    identityShared,
    oauthRepo,
    welcomeService,
    appSettings,
    authPolicyService,
    authShared,
    queryRunner: fake.queryRunner,
    payload,
    manager: fake.manager,
  }
}

describe('google service：同邮箱复用必须 verified + status', () => {
  it('已验证且启用 → 复用既有用户并补 OAuth 绑定', async () => {
    const mocks = createService({ identity: { userId: USER_ID, verified: true, status: true } })

    await expect(
      mocks.service.validateGoogle(GOOGLE_SUB, EMAIL, 'zh_CN', DEVICE_ID),
    ).resolves.toEqual(mocks.payload)

    expect(mocks.identityRepo.findByValueHash).toHaveBeenCalledWith(
      'emailAddress',
      'login',
      `hash:${EMAIL}`,
      mocks.manager,
    )
    expect(mocks.oauthRepo.bindOAuthForUser).toHaveBeenCalledWith(
      USER_ID,
      'google-one-tap',
      GOOGLE_SUB,
      mocks.manager,
    )
    expect(mocks.userShared.getAccessTokenPayloadWhenUserExisted).toHaveBeenCalledOnce()
  })

  it('未验证 identity → 拒绝，不复用、不绑定、不建号', async () => {
    const mocks = createService({ identity: { userId: USER_ID, verified: false, status: true } })

    await expect(
      mocks.service.validateGoogle(GOOGLE_SUB, EMAIL, 'zh_CN', DEVICE_ID),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)

    expect(mocks.oauthRepo.bindOAuthForUser).not.toHaveBeenCalled()
    expect(mocks.userShared.getAccessTokenPayloadWhenUserExisted).not.toHaveBeenCalled()
    expect(
      mocks.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).not.toHaveBeenCalled()
  })

  it('停用 identity → 拒绝（OAuth 不能复活停用身份）', async () => {
    const mocks = createService({ identity: { userId: USER_ID, verified: true, status: false } })

    await expect(
      mocks.service.validateGoogle(GOOGLE_SUB, EMAIL, 'zh_CN', DEVICE_ID),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)

    expect(mocks.oauthRepo.bindOAuthForUser).not.toHaveBeenCalled()
    expect(mocks.userShared.getAccessTokenPayloadWhenUserExisted).not.toHaveBeenCalled()
  })

  it('无同邮箱 identity + 注册关闭 → 拒绝建号（原语义不变）', async () => {
    const mocks = createService({ identity: null, newUserSignup: 0 })

    await expect(
      mocks.service.validateGoogle(GOOGLE_SUB, EMAIL, 'zh_CN', DEVICE_ID),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)

    expect(
      mocks.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).not.toHaveBeenCalled()
  })
})

describe('google service：realm 判定先于邮箱复用 / 补绑', () => {
  it('app 账号的同邮箱 identity → 40137，且不补写 OAuth 绑定', async () => {
    const mocks = createService({
      identity: { userId: USER_ID, verified: true, status: true },
      userRealm: 'app',
    })
    const assertSpy = vi.spyOn(mocks.authPolicyService, 'assertLoginEntryAllowed')

    await expect(
      mocks.service.validateGoogle(GOOGLE_SUB, EMAIL, 'zh_CN', DEVICE_ID),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionIdentityRealmConflict)

    expect(assertSpy).toHaveBeenCalledWith({
      userRealm: 'app',
      clientType: 'admin-web',
      channel: 'oauth',
      userId: USER_ID,
    })
    expect(mocks.oauthRepo.bindOAuthForUser).not.toHaveBeenCalled()
    expect(mocks.userShared.getAccessTokenPayloadWhenUserExisted).not.toHaveBeenCalled()
  })

  it('app 账号已绑定 Google → 40137（不进入 payload 组装 / 会话签发）', async () => {
    const mocks = createService({ userRealm: 'admin' })
    mocks.oauthRepo.findByProviderAndProviderId.mockResolvedValueOnce({
      userId: USER_ID,
      provider: 'google-one-tap',
      providerId: GOOGLE_SUB,
    } as never)
    mocks.userRepo.findUserByUserId.mockResolvedValueOnce({
      id: USER_ID,
      userName: 'spec-user',
      status: true,
      realm: 'app',
    })

    await expect(
      mocks.service.validateGoogle(GOOGLE_SUB, EMAIL, 'zh_CN', DEVICE_ID),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionIdentityRealmConflict)

    expect(mocks.userShared.getAccessTokenPayloadWhenUserExisted).not.toHaveBeenCalled()
  })
})

describe('google service：登录事务失败补偿', () => {
  it('令牌签发后事务提交失败 → 补偿删除 Redis 会话并原样抛出', async () => {
    const mocks = createService({
      identity: null,
      newUserSignup: 1,
      commitError: new Error('commit failed'),
    })

    await expect(
      mocks.service.loginWithGoogle({
        googleUserId: GOOGLE_SUB,
        email: EMAIL,
        language: 'zh_CN',
        deviceId: DEVICE_ID,
        clientContext: { clientType: 'admin-web', isBrowser: true, declared: false },
      }),
    ).rejects.toThrow('commit failed')

    expect(mocks.authShared.generateAuthTokens).toHaveBeenCalledOnce()
    expect(mocks.authShared.compensateIssuedSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      'session-1',
    )
    expect(mocks.queryRunner.rollbackTransaction).toHaveBeenCalledOnce()
    expect(mocks.queryRunner.release).toHaveBeenCalledOnce()
    expect(mocks.welcomeService.sendWelcomeByType).not.toHaveBeenCalled()
  })

  it('登录成功：新账号邮箱身份落 verified + 绑定 + 事务提交后才投递欢迎信', async () => {
    const mocks = createService({ identity: null, newUserSignup: 1 })

    await mocks.service.loginWithGoogle({
      googleUserId: GOOGLE_SUB,
      email: EMAIL,
      language: 'zh_CN',
      deviceId: DEVICE_ID,
      clientContext: { clientType: 'admin-web', isBrowser: true, declared: false },
    })

    expect(mocks.identityRepo.createIdentity).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        type: 'emailAddress',
        purpose: 'login',
        verified: true,
      }),
      mocks.manager,
    )
    expect(mocks.oauthRepo.bindOAuthForUser).toHaveBeenCalledWith(
      USER_ID,
      'google-one-tap',
      GOOGLE_SUB,
      mocks.manager,
    )
    expect(mocks.welcomeService.sendWelcomeByType).toHaveBeenCalledExactlyOnceWith(
      'email',
      EMAIL,
      'zh_CN',
    )
    expect(mocks.queryRunner.commitTransaction).toHaveBeenCalledOnce()
    expect(mocks.queryRunner.release).toHaveBeenCalledOnce()
  })
})
