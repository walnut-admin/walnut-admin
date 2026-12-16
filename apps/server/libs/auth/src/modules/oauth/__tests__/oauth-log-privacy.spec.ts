import type { EntityManager } from 'typeorm'
import { Logger } from '@nestjs/common'
import { digestLogIdentifier } from '@walnut-server/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OAuthGiteeService } from '../gitee/gitee.service'
import { OAuthGiteeStrategy } from '../gitee/gitee.strategy'
import { OAuthGitHubService } from '../github/github.service'
import { OAuthGitHubStrategy } from '../github/github.strategy'

/**
 * Auth 内核审计（登录标识脱敏）：OAuth 自动注册日志不得打印 email 原文。
 * `createNewUserWithOAuth` 的日志是「创建账号」事件里唯一的标识输出 ——
 * 生产日志会被采集/转发，email 属于可直接联系到人的 PII。
 */

const EMAIL = 'oauth-sentinel@example.com'
const DEVICE_ID = 'device-1'
const EM = { marker: 'entity-manager' } as unknown as EntityManager

type CreateNewUserWithOAuth = (
  providerUserId: string,
  userName: string,
  email: string,
  avatar: string,
  language: string,
  deviceId: string,
  em: EntityManager,
) => Promise<unknown>

function createGitHubHarness() {
  const service = new OAuthGitHubService(
    {} as never,
    {
      getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser: vi.fn(async () => ({
        userId: 'user-1',
        realm: 'admin',
      })),
    } as never,
    {} as never,
    {} as never,
    {
      createIdentity: vi.fn(async () => undefined),
      generateValueHash: vi.fn((value: string) => `hash:${value}`),
    } as never,
    { bindOAuthForUser: vi.fn(async () => undefined) } as never,
    { sendWelcomeByType: vi.fn(async () => true) } as never,
    {} as never,
    { generateAuthTokens: vi.fn(async () => ({})) } as never,
    { assertLoginEntryAllowed: vi.fn(async () => undefined) } as never,
  )

  return service
}

function createGiteeHarness() {
  const service = new OAuthGiteeService(
    {} as never,
    {
      getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser: vi.fn(async () => ({
        userId: 'user-1',
        realm: 'admin',
      })),
    } as never,
    {} as never,
    {} as never,
    {
      createIdentity: vi.fn(async () => undefined),
      generateValueHash: vi.fn((value: string) => `hash:${value}`),
    } as never,
    { bindOAuthForUser: vi.fn(async () => undefined) } as never,
    { sendWelcomeByType: vi.fn(async () => true) } as never,
    {} as never,
    { generateAuthTokens: vi.fn(async () => ({})) } as never,
    { assertLoginEntryAllowed: vi.fn(async () => undefined) } as never,
  )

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

describe('oAuth 自动注册日志：email 只留摘要 ', () => {
  it('gitHub：创建账号日志不含 email 原文', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const service = createGitHubHarness()

    await (
      service as unknown as { createNewUserWithOAuth: CreateNewUserWithOAuth }
    ).createNewUserWithOAuth('gh-1', 'alice', EMAIL, '', 'zh_CN', DEVICE_ID, EM)

    const logs = logSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')

    expect(logs).not.toContain(EMAIL)
    expect(logs).toContain(digestLogIdentifier(EMAIL))
  })

  it('gitee：创建账号日志不含 email 原文', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const service = createGiteeHarness()

    await (
      service as unknown as { createNewUserWithOAuth: CreateNewUserWithOAuth }
    ).createNewUserWithOAuth('gitee-1', 'alice', EMAIL, '', 'zh_CN', DEVICE_ID, EM)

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
