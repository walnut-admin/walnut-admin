import { Logger } from '@nestjs/common'
import { digestLogIdentifier } from '@walnut-server/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OAuthGiteeService } from '../gitee/gitee.service'
import { OAuthGiteeStrategy } from '../gitee/gitee.strategy'
import { OAuthGitHubService } from '../github/github.service'
import { OAuthGitHubStrategy } from '../github/github.strategy'
import { OAuthLoginService } from '../shared/oauth-login.service'

/**
 * Auth 内核审计（登录标识脱敏）：OAuth 自动注册日志不得打印 email 原文。
 * 统一流程 `OAuthLoginService.createNewUserWithOAuth` 的日志是「创建账号」事件里
 * 唯一的标识输出 —— 生产日志会被采集/转发，email 属于可直接联系到人的 PII。
 */

const EMAIL = 'oauth-sentinel@example.com'
const DEVICE_ID = 'device-1'

/** 真实 withWalnutRlsTransaction 的假 DataSource（走同一份事务生命周期） */
function createFakeDataSource() {
  const manager = { marker: 'manager', query: vi.fn(async () => []) }
  const queryRunner = {
    manager,
    isTransactionActive: true,
    connect: vi.fn(async () => undefined),
    startTransaction: vi.fn(async () => undefined),
    commitTransaction: vi.fn(async () => undefined),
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

function createOAuthHarness(provider: 'github' | 'gitee') {
  const fake = createFakeDataSource()
  const payload = { userId: 'user-1', realm: 'admin' }
  const userShared = {
    getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser: vi.fn(async () => payload),
    getAccessTokenPayloadWhenUserExisted: vi.fn(async () => payload),
  }
  const identityShared = {
    createIdentity: vi.fn(async () => undefined),
    generateValueHash: vi.fn((value: string) => `hash:${value}`),
  }
  const appSettings = {
    getAuthOAuthGitHubConfig: vi.fn(async () => ({ authEnable: 1, newUserSignup: 1 })),
    getAuthOAuthGiteeConfig: vi.fn(async () => ({ authEnable: 1, newUserSignup: 1 })),
  }
  const oauthLoginService = new OAuthLoginService(
    fake.dataSource as never,
    userShared as never,
    { findUserByUserId: vi.fn(async () => null) } as never,
    { findByValueHash: vi.fn(async () => null) } as never,
    identityShared as never,
    {
      findByProviderAndProviderId: vi.fn(async () => null),
      bindOAuthForUser: vi.fn(async () => undefined),
    } as never,
    { sendWelcomeByType: vi.fn(async () => true) } as never,
    appSettings as never,
    { generateAuthTokens: vi.fn(async () => ({})) } as never,
    { assertLoginEntryAllowed: vi.fn(async () => undefined) } as never,
  )
  const service =
    provider === 'github'
      ? new OAuthGitHubService(oauthLoginService)
      : new OAuthGiteeService(oauthLoginService)
  return service
}

function createStrategyConfig() {
  return {
    getOrThrow: vi.fn((key: string) => `${key}-test-value`),
    get: vi.fn((key: string) => `${key}-test-value`),
  }
}

function createGitHubStrategy() {
  return new OAuthGitHubStrategy(createStrategyConfig() as never)
}

function createGiteeStrategy() {
  return new OAuthGiteeStrategy(createStrategyConfig() as never)
}

function strategyRequest(): IWalnutAdminExpressRequest {
  return { signedCookies: {} } as unknown as IWalnutAdminExpressRequest
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('oAuth 自动注册日志：email 只留摘要', () => {
  it('gitHub：创建账号日志不含 email 原文', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const service = createOAuthHarness('github')

    await service.validateIdentity('gh-1', 'alice', EMAIL, '', 'zh_CN', DEVICE_ID)

    const logs = logSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')

    expect(logs).not.toContain(EMAIL)
    expect(logs).toContain(digestLogIdentifier(EMAIL))
  })

  it('gitee：创建账号日志不含 email 原文', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const service = createOAuthHarness('gitee')

    await service.validateIdentity('gitee-1', 'alice', EMAIL, '', 'zh_CN', DEVICE_ID)

    const logs = logSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')

    expect(logs).not.toContain(EMAIL)
    expect(logs).toContain(digestLogIdentifier(EMAIL))
  })
})

describe('oAuth strategy 日志：email 只留摘要', () => {
  it('gitHub strategy 的 validate 日志不含 email 原文，且只返回解析数据', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const strategy = createGitHubStrategy()

    const resolution = await strategy.validate(strategyRequest(), 'access-token', 'refresh-token', {
      id: 'gh-1',
      login: 'alice',
      email: EMAIL,
      avatar_url: '',
      provider: 'github',
    })

    expect(resolution).toEqual({
      provider: 'github',
      providerUserId: 'gh-1',
      userName: 'alice',
      email: EMAIL,
      avatar: '',
    })
    const logs = logSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')

    expect(logs).not.toContain(EMAIL)
    expect(logs).toContain(digestLogIdentifier(EMAIL))
  })

  it('gitee strategy 的 validate 日志不含 email 原文，且只返回解析数据', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const strategy = createGiteeStrategy()

    const resolution = await strategy.validate(strategyRequest(), 'access-token', 'refresh-token', {
      id: 'gitee-1',
      name: 'Alice',
      email: EMAIL,
      avatar_url: '',
      provider: 'gitee',
    })

    expect(resolution).toEqual({
      provider: 'gitee',
      providerUserId: 'gitee-1',
      userName: 'Alice',
      email: EMAIL,
      avatar: '',
    })
    const logs = logSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')

    expect(logs).not.toContain(EMAIL)
    expect(logs).toContain(digestLogIdentifier(EMAIL))
  })
})
