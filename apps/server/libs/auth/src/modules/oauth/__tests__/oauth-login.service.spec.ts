import type {
  IWalnutOAuthIdentityInput,
  IWalnutOAuthProviderSpec,
} from '../shared/oauth-login.service'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import {
  WalnutAdminExceptionIdentityRealmConflict,
  WalnutAdminExceptionSignupBanned,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthGoogleProvider, AuthGoogleService } from '../../google/google.service'
import { OAuthGiteeProvider, OAuthGiteeService } from '../gitee/gitee.service'
import { OAuthGitHubProvider, OAuthGitHubService } from '../github/github.service'
import { OAuthLoginService } from '../shared/oauth-login.service'

/**
 * 统一 OAuth 流程（AU-02）：Gitee / GitHub / Google 共用同一个 `OAuthLoginService`
 * 事务/补偿/after-commit 流程，provider 差异只在 spec 声明；兼容入口
 * (`validateIdentity` / `validateGoogle`) 是薄包装，与登录入口走同一解析逻辑。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const PROVIDER_USER = 'provider-user-1'
const EMAIL = 'oauth-flow@example.com'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const EMPTY_IDENTITY = null

interface IIdentityRow {
  userId: string
  verified: boolean
  status: boolean
}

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

function createHarness(
  options: {
    provider?: 'gitee' | 'github' | 'google'
    identity?: IIdentityRow | null
    existingBinding?: { userId: string } | null
    boundUser?: { id: string; userName: string; status: boolean; realm: string } | null
    newUserSignup?: number
    commitError?: Error
    assertEntryError?: Error
  } = {},
) {
  const provider = options.provider ?? 'gitee'
  const payload = { userId: USER_ID, userName: 'spec-user', realm: 'admin' }
  const fake = createFakeDataSource({ commitError: options.commitError })

  const userRepo = {
    findUserByUserId: vi.fn(async () =>
      options.boundUser === undefined
        ? {
            id: USER_ID,
            userName: 'spec-user',
            status: true,
            realm: 'admin',
          }
        : options.boundUser,
    ),
  }
  const identityRepo = {
    findByValueHash: vi.fn(async () =>
      options.identity === undefined ? EMPTY_IDENTITY : options.identity,
    ),
    createIdentity: vi.fn(async (_payload: unknown, _em?: unknown) => ({})),
  }
  const identityShared = {
    generateValueHash: vi.fn((value: string) => `hash:${value}`),
    createIdentity: vi.fn(async () => ({})),
    verifyIdentity: vi.fn(async () => ({})),
    prepareIdentityValue: vi.fn((type: string, value: string) => ({
      value: `enc:${value}`,
      valueHash: `hash:${value}`,
      maskedValue: `mask:${type}`,
    })),
  }
  const oauthRepo = {
    findByProviderAndProviderId: vi.fn(async () =>
      options.existingBinding === undefined ? null : options.existingBinding,
    ),
    bindOAuthForUser: vi.fn(async () => ({})),
  }
  const userShared = {
    getAccessTokenPayloadWhenUserExisted: vi.fn(async () => payload),
    getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser: vi.fn(async () => payload),
  }
  const configValue = { authEnable: 1, newUserSignup: options.newUserSignup ?? 1 }
  const appSettings = {
    getAuthOAuthGitHubConfig: vi.fn(async () => configValue),
    getAuthOAuthGiteeConfig: vi.fn(async () => configValue),
    getAuthOAuthGoogleConfig: vi.fn(async () => configValue),
  }
  const welcomeService = { sendWelcomeByType: vi.fn(async () => undefined) }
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
  const authPolicyService = {
    assertLoginEntryAllowed: vi.fn(async () => {
      if (options.assertEntryError !== undefined) {
        throw options.assertEntryError
      }
    }),
  }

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
    authPolicyService as never,
  )

  const facade =
    provider === 'gitee'
      ? new OAuthGiteeService(oauthLoginService)
      : provider === 'github'
        ? new OAuthGitHubService(oauthLoginService)
        : new AuthGoogleService(oauthLoginService)

  return {
    provider,
    oauthLoginService,
    facade,
    fake,
    userRepo,
    identityRepo,
    identityShared,
    oauthRepo,
    userShared,
    appSettings,
    welcomeService,
    authShared,
    authPolicyService,
    payload,
  }
}

function input(overrides: Partial<IWalnutOAuthIdentityInput> = {}): IWalnutOAuthIdentityInput {
  return {
    providerUserId: PROVIDER_USER,
    email: EMAIL,
    userName: 'alice',
    avatar: '',
    language: 'zh_CN',
    deviceId: DEVICE_ID,
    clientContext: { clientType: 'admin-web', isBrowser: true, declared: false },
    ...overrides,
  }
}

function providerSpec(provider: 'gitee' | 'github' | 'google'): IWalnutOAuthProviderSpec {
  return provider === 'gitee'
    ? OAuthGiteeProvider
    : provider === 'github'
      ? OAuthGitHubProvider
      : AuthGoogleProvider
}

describe('oAuthLoginService：provider 规则与统一流程', () => {
  it('gitee：未绑定且注册关闭 → 先判注册开关（同邮箱 identity 存在也按 SignupBanned，不泄露占用）', async () => {
    const h = createHarness({
      provider: 'gitee',
      newUserSignup: 0,
      identity: { userId: USER_ID, verified: true, status: true },
    })

    await expect(
      h.oauthLoginService.validateIdentity(OAuthGiteeProvider, input()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)

    expect(h.identityRepo.findByValueHash).not.toHaveBeenCalled()
    expect(h.oauthRepo.bindOAuthForUser).not.toHaveBeenCalled()
  })

  it('gitee：同邮箱占用 → BadRequest(emailAlreadyBound)，不建号/不绑定', async () => {
    const h = createHarness({
      provider: 'gitee',
      identity: { userId: USER_ID, verified: true, status: true },
    })

    await expect(
      h.oauthLoginService.validateIdentity(OAuthGiteeProvider, input()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    expect(
      h.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).not.toHaveBeenCalled()
    expect(h.oauthRepo.bindOAuthForUser).not.toHaveBeenCalled()
  })

  it('gitee 登录：新建 user + 未验证邮箱 identity（shared.createIdentity）+ 绑定 + verify + 令牌 + 提交后欢迎信', async () => {
    const h = createHarness({ provider: 'gitee' })

    const result = await (h.facade as OAuthGiteeService).loginWithOAuth({
      provider: 'gitee',
      ...input(),
    })

    expect(result).toMatchObject({
      userId: USER_ID,
      accessToken: 'at-1',
      refreshTokenJti: 'jti-1',
      accessPayload: h.payload,
    })
    expect(
      h.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).toHaveBeenCalledWith(
      { realm: 'admin', userName: 'alice', avatar: '' },
      DEVICE_ID,
      h.fake.manager,
    )
    expect(h.identityShared.createIdentity).toHaveBeenCalledWith(
      USER_ID,
      'emailAddress',
      'login',
      EMAIL,
      h.fake.manager,
    )
    expect(h.oauthRepo.bindOAuthForUser).toHaveBeenCalledWith(
      USER_ID,
      'gitee',
      PROVIDER_USER,
      h.fake.manager,
    )
    expect(h.identityShared.verifyIdentity).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      'emailAddress',
      'login',
      h.fake.manager,
    )
    expect(h.authPolicyService.assertLoginEntryAllowed).toHaveBeenCalledWith({
      userRealm: 'admin',
      clientType: 'admin-web',
      channel: 'oauth',
      userId: USER_ID,
    })
    expect(h.authShared.generateAuthTokens).toHaveBeenCalledOnce()
    expect(h.welcomeService.sendWelcomeByType).toHaveBeenCalledExactlyOnceWith(
      'email',
      EMAIL,
      'zh_CN',
    )
    expect(h.fake.queryRunner.commitTransaction).toHaveBeenCalledOnce()
  })

  it('github 登录：已绑定账号直接复用，不再建号/不投递欢迎信；缺用户时 SignupBanned', async () => {
    const h = createHarness({
      provider: 'github',
      existingBinding: { userId: USER_ID },
    })

    const result = await (h.facade as OAuthGitHubService).loginWithOAuth({
      provider: 'github',
      ...input(),
    })

    expect(result.userId).toBe(USER_ID)
    expect(h.identityShared.createIdentity).not.toHaveBeenCalled()
    expect(h.oauthRepo.bindOAuthForUser).not.toHaveBeenCalled()
    expect(h.welcomeService.sendWelcomeByType).not.toHaveBeenCalled()
    expect(h.identityShared.verifyIdentity).toHaveBeenCalledOnce()

    const missing = createHarness({
      provider: 'github',
      existingBinding: { userId: USER_ID },
      boundUser: null,
    })
    await expect(
      missing.oauthLoginService.loginWithOAuth(OAuthGitHubProvider, input()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)
    expect(missing.authShared.generateAuthTokens).not.toHaveBeenCalled()
  })

  it('github 登录提交失败：PG 回滚 + Redis 会话补偿，欢迎信不投递', async () => {
    const h = createHarness({
      provider: 'github',
      commitError: new Error('commit failed'),
    })

    await expect(
      (h.facade as OAuthGitHubService).loginWithOAuth({ provider: 'github', ...input() }),
    ).rejects.toThrow('commit failed')

    expect(h.authShared.compensateIssuedSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      'session-1',
    )
    expect(h.fake.queryRunner.rollbackTransaction).toHaveBeenCalledOnce()
    expect(h.fake.queryRunner.release).toHaveBeenCalledOnce()
    expect(h.welcomeService.sendWelcomeByType).not.toHaveBeenCalled()
  })

  it('入口 realm 断言失败：不绑定/不签发/不投递欢迎信（含新账号先建号但整体回滚）', async () => {
    const h = createHarness({
      provider: 'gitee',
      assertEntryError: new WalnutAdminExceptionIdentityRealmConflict(),
    })

    await expect(
      h.oauthLoginService.loginWithOAuth(OAuthGiteeProvider, input()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionIdentityRealmConflict)

    expect(h.oauthRepo.bindOAuthForUser).not.toHaveBeenCalled()
    expect(h.authShared.generateAuthTokens).not.toHaveBeenCalled()
    expect(h.welcomeService.sendWelcomeByType).not.toHaveBeenCalled()
    expect(h.fake.queryRunner.rollbackTransaction).toHaveBeenCalledOnce()
  })

  it('google：同邮箱已验证身份复用（即使注册开关关闭也可复用），补绑 + 不调用 verifyIdentity', async () => {
    const h = createHarness({
      provider: 'google',
      newUserSignup: 0,
      identity: { userId: USER_ID, verified: true, status: true },
    })

    const result = await (h.facade as AuthGoogleService).loginWithGoogle({
      googleUserId: PROVIDER_USER,
      email: EMAIL,
      language: 'zh_CN',
      deviceId: DEVICE_ID,
      clientContext: { clientType: 'admin-web', isBrowser: true, declared: false },
    })

    expect(result.userId).toBe(USER_ID)
    expect(h.oauthRepo.bindOAuthForUser).toHaveBeenCalledWith(
      USER_ID,
      'google-one-tap',
      PROVIDER_USER,
      h.fake.manager,
    )
    expect(h.identityShared.verifyIdentity).not.toHaveBeenCalled()
    expect(
      h.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).not.toHaveBeenCalled()
    expect(h.welcomeService.sendWelcomeByType).not.toHaveBeenCalled()
  })

  it('google：新账号邮箱身份直接 preset verified（repo.createIdentity）', async () => {
    const h = createHarness({ provider: 'google' })

    await h.oauthLoginService.validateIdentity(AuthGoogleProvider, input())

    expect(h.identityShared.createIdentity).not.toHaveBeenCalled()
    expect(h.identityRepo.createIdentity).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        type: 'emailAddress',
        purpose: 'login',
        value: `enc:${EMAIL}`,
        valueHash: `hash:${EMAIL}`,
        verified: true,
        metadata: {},
      }),
      h.fake.manager,
    )
    const createdIdentity = h.identityRepo.createIdentity.mock.calls[0]?.[0] as
      | { verifiedAt?: unknown }
      | undefined
    expect(createdIdentity?.verifiedAt).toBeInstanceOf(Date)
  })

  it('兼容入口 validateIdentity / validateGoogle 不签发令牌、不调 generateAuthTokens，但欢迎信随提交后执行', async () => {
    for (const provider of ['gitee', 'github', 'google'] as const) {
      const h = createHarness({ provider })
      const spec = providerSpec(provider)
      const facade = h.facade
      const payload =
        provider === 'google'
          ? await (facade as AuthGoogleService).validateGoogle(
              PROVIDER_USER,
              EMAIL,
              'zh_CN',
              DEVICE_ID,
            )
          : provider === 'gitee'
            ? await (facade as OAuthGiteeService).validateIdentity(
                PROVIDER_USER,
                'alice',
                EMAIL,
                '',
                'zh_CN',
                DEVICE_ID,
              )
            : await (facade as OAuthGitHubService).validateIdentity(
                PROVIDER_USER,
                'alice',
                EMAIL,
                '',
                'zh_CN',
                DEVICE_ID,
              )

      expect(payload.userId).toBe(USER_ID)
      expect(h.authShared.generateAuthTokens).not.toHaveBeenCalled()
      expect(h.welcomeService.sendWelcomeByType).toHaveBeenCalledOnce()
      expect(spec.provider).toBeTruthy()
    }
  })

  it('validateIdentity 回滚时不投递欢迎信（after-commit 语义）', async () => {
    const h = createHarness({ provider: 'github', commitError: new Error('commit boom') })

    await expect(
      h.oauthLoginService.validateIdentity(OAuthGitHubProvider, input()),
    ).rejects.toThrow('commit boom')

    expect(h.welcomeService.sendWelcomeByType).not.toHaveBeenCalled()
    expect(h.fake.queryRunner.rollbackTransaction).toHaveBeenCalledOnce()
  })

  it('authGoogleService.authWithGoogleFedCM 保留既有签名并委托令牌签发', async () => {
    const h = createHarness({ provider: 'google' })
    const payload = { userId: USER_ID, userName: 'spec-user' } as never

    await (h.facade as AuthGoogleService).authWithGoogleFedCM(payload, DEVICE_ID)

    expect(h.authShared.generateAuthTokens).toHaveBeenCalledWith(
      payload,
      DEVICE_ID,
      undefined,
      undefined,
      undefined,
    )
  })

  it('provider spec 差异锁定：gitee/github 拒绝占用+登录补验；google 复用+预设 verified', () => {
    expect(OAuthGiteeProvider).toMatchObject({
      provider: 'gitee',
      reuseExistingEmailIdentity: false,
      verifyEmailIdentityOnLogin: true,
      presetVerifiedEmailIdentity: false,
    })
    expect(OAuthGitHubProvider).toMatchObject({
      provider: 'github',
      reuseExistingEmailIdentity: false,
      verifyEmailIdentityOnLogin: true,
      presetVerifiedEmailIdentity: false,
    })
    expect(AuthGoogleProvider).toMatchObject({
      provider: 'google-one-tap',
      reuseExistingEmailIdentity: true,
      verifyEmailIdentityOnLogin: false,
      presetVerifiedEmailIdentity: true,
    })
  })
})
