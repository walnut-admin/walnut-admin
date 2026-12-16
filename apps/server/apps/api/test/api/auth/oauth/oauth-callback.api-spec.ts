import type { NestExpressApplication } from '@nestjs/platform-express'
import { randomUUID } from 'node:crypto'
import {
  AuthSessionService,
  AuthSharedService,
  OAuthGiteeStrategy,
  OAuthGitHubStrategy,
} from '@walnut-server/auth'
import { SysUserDeviceSharedService, SysUserIdentitySharedService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { bodyOf, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { createApiApp } from '../../helpers/create-api-app'

/**
 * OAuth 回调（gitee / github）HTTP 全链事务边界（真实 HTTP + PG/Redis，外部 IdP 换成桩）：
 * - guard 阶段 strategy 只解析外部 profile，不写库；
 * - 账号解析/建号/绑定 + 邮箱校验 + 令牌签发在 service 自有事务内原子提交；
 * - 失败时 PG 整体回滚、Redis 会话补偿删除，handler 在事务外返回同一个 HTML 结果页；
 * - 回调成功的 SSE 载荷已在 controller 单测覆盖，这里钉 HTML 结果页与库/会话残留。
 *
 * 只需拦 passport-oauth2 的两个外部点（换 token + 拉 profile），state 签发/消费、
 * RLS 系统事务、generateAuthTokens、身份与绑定写腿全部走真实实现。
 */

type OAuthProvider = 'gitee' | 'github'

interface IStubbedStrategy {
  _oauth2: {
    getOAuthAccessToken: (...args: any[]) => unknown
  }
  userProfile: (...args: any[]) => unknown
}

function stubExternalOAuth(strategy: IStubbedStrategy, profile: Record<string, unknown>) {
  const originalGetToken = strategy._oauth2.getOAuthAccessToken
  const originalUserProfile = strategy.userProfile

  strategy._oauth2.getOAuthAccessToken = (
    _code: unknown,
    _params: unknown,
    callback: (err: null, accessToken: string, refreshToken: string, params: object) => void,
  ) => callback(null, 'stub-access-token', 'stub-refresh-token', {})
  strategy.userProfile = (
    _accessToken: unknown,
    done: (err: null, profile: Record<string, unknown>) => void,
  ) => done(null, profile)

  return () => {
    strategy._oauth2.getOAuthAccessToken = originalGetToken
    strategy.userProfile = originalUserProfile
  }
}

describe('OAuth 回调事务边界：失败回滚 + HTML 结果页 + Redis 会话补偿', () => {
  let app: NestExpressApplication
  let client: WalnutApiClient
  let restoreSettings: (() => Promise<void>) | null = null

  const seed8 = randomUUID().slice(0, 8)
  const createdUserIds: string[] = []
  const deviceIds: string[] = []

  async function countRows(table: string, where: string, params: unknown[]): Promise<number> {
    const rows: Array<{ c: number }> = await client.pgDataSource.query(
      `SELECT count(*)::int AS c FROM ${table} WHERE ${where}`,
      params,
    )
    return rows[0]?.c ?? 0
  }

  async function issueState(provider: OAuthProvider): Promise<string> {
    const res = await client.anon('GET', client.apiPath(`/auth/oauth/${provider}/url`))
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    const url = bodyOf<string>(res).data
    const state = new URL(url).searchParams.get('state')
    if (state === null || state === '') {
      throw new Error(`${provider} authorize url missing state`)
    }
    return state
  }

  async function invokeCallback(
    provider: OAuthProvider,
    state: string,
    profile: Record<string, unknown>,
  ) {
    const strategy =
      provider === 'gitee' ? app.get(OAuthGiteeStrategy) : app.get(OAuthGitHubStrategy)
    const restore = stubExternalOAuth(strategy as unknown as IStubbedStrategy, profile)
    try {
      return await client.anon(
        'GET',
        client.apiPath(
          `/auth/oauth/${provider}/callback?code=stub-${seed8}&state=${encodeURIComponent(state)}`,
        ),
      )
    } finally {
      restore()
    }
  }

  type CallbackResponse = Awaited<ReturnType<typeof invokeCallback>>

  function expectResultPage(res: CallbackResponse) {
    expect(res.status).toBe(200)
    expect(String(res.headers['content-type'] ?? '')).toContain('text/html')
    expect(res.text).toContain('OAuth Done')
  }

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (client !== undefined) {
      if (createdUserIds.length > 0) {
        await client.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [
          createdUserIds,
        ])
      }
      await client.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        deviceIds,
      ])
      await client.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...createdUserIds)
    }
    await app?.close()
  })

  beforeAll(async () => {
    app = await createApiApp()
    client = await WalnutApiClient.create(app)
    deviceIds.push(client.deviceId)

    restoreSettings = await overrideAppSettings(app, {
      'app.auth.gitee': JSON.stringify({ authEnable: 1, newUserSignup: 1 }),
      'app.auth.github': JSON.stringify({ authEnable: 1, newUserSignup: 1 }),
    })
  })

  it.each(['gitee', 'github'] as const)(
    '%s 回调成功：guard 解析 profile → service 单事务建号/绑定/签发 → 返回 HTML 结果页',
    async (provider) => {
      const providerId = `oauth-${provider}-new-${seed8}`
      const email = `oauth-${provider}-new-${seed8}@example.com`
      const state = await issueState(provider)
      const profile =
        provider === 'gitee'
          ? { id: providerId, name: `gitee-user-${seed8}`, email, avatar_url: '', provider }
          : { id: providerId, login: `github-user-${seed8}`, email, avatar_url: '', provider }

      const res = await invokeCallback(provider, state, profile)
      expectResultPage(res)

      const bindings: Array<{ user_id: string }> = await client.pgDataSource.query(
        'SELECT user_id FROM sys_user_oauth WHERE provider = $1 AND provider_id = $2',
        [provider, providerId],
      )
      expect(bindings).toHaveLength(1)
      const userId = bindings[0]!.user_id
      createdUserIds.push(userId)

      const identities: Array<{ verified: boolean }> = await client.pgDataSource.query(
        `SELECT verified FROM sys_user_identity
          WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login' AND value_hash = $2`,
        [userId, app.get(SysUserIdentitySharedService).generateValueHash(email)],
      )
      expect(identities).toEqual([{ verified: true }])
      expect(
        await countRows('sys_user_oauth', 'provider = $1 AND provider_id = $2', [
          provider,
          providerId,
        ]),
      ).toBe(1)
    },
  )

  it('令牌签发失败：新账号 / identity / 绑定全部回滚，HTML 结果页照常返回', async () => {
    const providerId = `oauth-gitee-token-fail-${seed8}`
    const email = `oauth-gitee-token-fail-${seed8}@example.com`
    const state = await issueState('gitee')
    const identityHash = app.get(SysUserIdentitySharedService).generateValueHash(email)
    const usersBefore = await countRows('sys_user', '1 = 1', [])
    const spy = vi
      .spyOn(AuthSharedService.prototype, 'generateAuthTokens')
      .mockRejectedValueOnce(new Error('token issuance failed'))

    try {
      const res = await invokeCallback('gitee', state, {
        id: providerId,
        name: `gitee-token-fail-${seed8}`,
        email,
        avatar_url: '',
        provider: 'gitee',
      })
      expectResultPage(res)
      expect(spy).toHaveBeenCalledOnce()
    } finally {
      spy.mockRestore()
    }

    expect(await countRows('sys_user', '1 = 1', [])).toBe(usersBefore)
    expect(await countRows('sys_user_identity', 'value_hash = $1', [identityHash])).toBe(0)
    expect(
      await countRows('sys_user_oauth', 'provider = $1 AND provider_id = $2', [
        'gitee',
        providerId,
      ]),
    ).toBe(0)
  })

  it('Redis 会话创建后设备绑定失败：PG 全回滚 + Redis 会话补偿删除（BE-18）', async () => {
    const providerId = `oauth-github-bind-fail-${seed8}`
    const email = `oauth-github-bind-fail-${seed8}@example.com`
    const state = await issueState('github')
    const authSession = app.get(AuthSessionService)
    const originalCreate = authSession.createAuthSession.bind(authSession)
    let captured: { userId: string; deviceId: string; sessionId: string } | null = null
    const createSpy = vi
      .spyOn(AuthSessionService.prototype, 'createAuthSession')
      .mockImplementation(async (...args: Parameters<AuthSessionService['createAuthSession']>) => {
        const result = await originalCreate(...args)
        captured = { userId: args[0], deviceId: args[1], sessionId: result.sessionId }
        return result
      })
    const bindSpy = vi
      .spyOn(SysUserDeviceSharedService.prototype, 'bindDeviceForUser')
      .mockRejectedValueOnce(new Error('bind device failed'))
    let bindCalls = 0
    const identityHash = app.get(SysUserIdentitySharedService).generateValueHash(email)
    const usersBefore = await countRows('sys_user', '1 = 1', [])

    try {
      const res = await invokeCallback('github', state, {
        id: providerId,
        login: `github-bind-fail-${seed8}`,
        email,
        avatar_url: '',
        provider: 'github',
      })
      expectResultPage(res)
    } finally {
      // mockRestore 会清空调用记录：在还原前记录调用次数用于断言
      bindCalls = bindSpy.mock.calls.length
      createSpy.mockRestore()
      bindSpy.mockRestore()
    }

    expect(bindCalls).toBe(1)
    expect(captured).not.toBeNull()
    const issued = captured as unknown as { userId: string; deviceId: string; sessionId: string }
    expect(
      await authSession.getAuthSessionState(issued.userId, issued.deviceId, issued.sessionId),
    ).toBe('missing')
    expect(await countRows('sys_user', '1 = 1', [])).toBe(usersBefore)
    expect(await countRows('sys_user', 'id = $1', [issued.userId])).toBe(0)
    expect(await countRows('sys_user_identity', 'value_hash = $1', [identityHash])).toBe(0)
    expect(
      await countRows('sys_user_oauth', 'provider = $1 AND provider_id = $2', [
        'github',
        providerId,
      ]),
    ).toBe(0)
    expect(await countRows('auth_refresh_token', 'user_id = $1', [issued.userId])).toBe(0)
  })
})
