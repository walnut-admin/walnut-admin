import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutApiClient } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AuthGoogleStrategy, AuthSessionService, AuthSharedService } from '@walnut-server/auth'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { SysUserDeviceSharedService, SysUserIdentitySharedService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient as WalnutApiClientClass } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import { registerRootUserFixture } from '../helpers/auth-login'
import { decodeJwtPayload } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * F 段：Google FedCM 账号解析矩阵（真实 HTTP + PG/Redis，只把外部签名校验换成桩）。
 * `AuthGoogleService.validateGoogle` 有三条分支 + 两个安全门槛：
 * 1. `(provider, provider_id=sub)` 已绑定 → 复用该用户（同一 Google 账号重复登录不建新号）；
 * 2. 未绑定但同邮箱 login 身份存在 → **必须 verified && status** 才复用并补绑定（未验证/停用的行在「Google 已证明邮箱所有权」的等价性上不成立，一律 40108）；
 * 3. 都没有 → 按 `app.auth.google.newUserSignup` 决定建号；关闭时 40108。
 * 外部 IdP 不进回归：`AuthGoogleStrategy.prototype.verify`（JWKS + RS256 + email_verified） 由 spy 换成固定 payload；guard 链 / 控制器 / 服务 / RLS 事务 / PG 写入全部真实。
 * 绑定后的账号被停用 → 40104（`checkUserAndRoleStatus`），不是 40108。
 */

const GOOGLE_PROVIDER = 'google-one-tap'

describe('F 段：Google 同邮箱复用与注册门槛（真实 HTTP + PG）', () => {
  let app: NestExpressApplication
  let client: WalnutApiClient
  let restoreSettings: (() => Promise<void>) | null = null

  const seed8 = randomUUID().slice(0, 8)
  const createdUserIds: string[] = []
  const deviceIds: string[] = []
  let fixtureVerified: WalnutRootUserFixture
  let fixtureUnverified: WalnutRootUserFixture
  let fixtureDisabledIdentity: WalnutRootUserFixture
  /** 已建立 Google 绑定的 userId（由「新账号」用例写入，停用账号 40104 用例复用；按声明序，勿重排） */
  let boundUserId = ''
  let boundSub = ''

  /**
   * 外部签名校验桩：每次请求现建 spy。
   *
   * 不能放到 beforeAll —— 共享 vitest 预设开了 `restoreMocks: true`，它会在**每个用例
   * 之前**恢复所有 spy（同 worker 的隔离纪律），beforeAll 的 spy 到第一条用例已失效。
   */
  async function googleLogin(email: string, sub: string) {
    const strategy = app.get(AuthGoogleStrategy)
    const spy = vi.spyOn(strategy, 'verify').mockResolvedValue({
      sub,
      email,
      email_verified: true,
      name: 'It Google User',
      picture: '',
    })

    try {
      return await client.anon('POST', client.apiPath('/auth/google'), {
        credential: 'stub-id-token',
      })
    } finally {
      spy.mockRestore()
    }
  }

  async function signOutLoggedIn(): Promise<void> {
    expectOk(await client.root('POST', client.apiPath('/auth/signout')), 'google session signout')
    client.setAuth(null)
  }

  async function createVerifiedEmailIdentity(userId: string, email: string, status = true) {
    const identityShared = app.get(SysUserIdentitySharedService)
    await identityShared.createIdentity(userId, 'emailAddress', 'login', email)
    await client.pgDataSource.query(
      `UPDATE sys_user_identity
          SET verified = true, verified_at = now(), status = $3
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'
          AND value_hash = $2`,
      [userId, identityShared.generateValueHash(email), status],
    )
  }

  /** 直接种一个普通账号（不含 oauth 绑定） */
  async function createPlainUser(label: string): Promise<string> {
    const rows: Array<{ id: string }> = await client.pgDataSource.query(
      `INSERT INTO sys_user (user_name) VALUES ($1) RETURNING id`,
      [`google-plain-${label}-${seed8}`],
    )
    const userId = rows[0]!.id
    createdUserIds.push(userId)
    return userId
  }

  async function countRows(table: string, where: string, params: unknown[]): Promise<number> {
    const rows: Array<{ c: number }> = await client.pgDataSource.query(
      `SELECT count(*)::int AS c FROM ${table} WHERE ${where}`,
      params,
    )
    return rows[0]?.c ?? 0
  }

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (client !== undefined) {
      await client.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [
        createdUserIds,
      ])
      await client.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        deviceIds,
      ])
      await client.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...createdUserIds)
    }
    await app?.close()
  })

  beforeAll(async () => {
    app = await createApiApp()
    client = await WalnutApiClientClass.create(app)
    deviceIds.push(client.deviceId)

    fixtureVerified = await registerRootUserFixture(app, client.pgDataSource, `google-v-${seed8}`)
    fixtureUnverified = await registerRootUserFixture(app, client.pgDataSource, `google-u-${seed8}`)
    fixtureDisabledIdentity = await registerRootUserFixture(
      app,
      client.pgDataSource,
      `google-d-${seed8}`,
    )
    createdUserIds.push(
      fixtureVerified.userId,
      fixtureUnverified.userId,
      fixtureDisabledIdentity.userId,
    )

    await createVerifiedEmailIdentity(
      fixtureVerified.userId,
      `google-verified-${seed8}@example.com`,
    )
    await app
      .get(SysUserIdentitySharedService)
      .createIdentity(
        fixtureUnverified.userId,
        'emailAddress',
        'login',
        `google-unverified-${seed8}@example.com`,
      )
    await createVerifiedEmailIdentity(
      fixtureDisabledIdentity.userId,
      `google-disabled-identity-${seed8}@example.com`,
      false,
    )

    restoreSettings = await overrideAppSettings(app, {
      'app.auth.google': JSON.stringify({ authEnable: 1, newUserSignup: 1 }),
    })
  })

  it('新账号（newUserSignup=1）：建号 + verified 邮箱身份 + oauth 绑定；同 sub 再登录复用同一用户', async () => {
    const email = `google-new-${seed8}@example.com`
    const sub = `google-sub-new-${seed8}`

    const first = await googleLogin(email, sub)
    expectOk(first, 'google first login (new user)')
    const firstData = bodyOf<{ accessToken: string; sessionKey: string }>(first).data
    const userId = String(decodeJwtPayload(firstData.accessToken).userId)
    createdUserIds.push(userId)
    boundUserId = userId
    boundSub = sub

    const users: Array<{ c: number }> = await client.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user WHERE id = $1',
      [userId],
    )
    expect(users[0]?.c).toBe(1)

    const identityShared = app.get(SysUserIdentitySharedService)
    const identities: Array<{ verified: boolean; status: boolean }> =
      await client.pgDataSource.query(
        `SELECT verified, status FROM sys_user_identity
          WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login' AND value_hash = $2`,
        [userId, identityShared.generateValueHash(email)],
      )
    expect(identities).toEqual([{ verified: true, status: true }])

    const bindings: Array<{ provider: string; provider_id: string }> =
      await client.pgDataSource.query(
        'SELECT provider, provider_id FROM sys_user_oauth WHERE user_id = $1',
        [userId],
      )
    expect(bindings).toEqual([{ provider: GOOGLE_PROVIDER, provider_id: sub }])

    client.setAuth({
      userId,
      userName: email,
      accessToken: firstData.accessToken,
      sessionKey: firstData.sessionKey,
    })
    await signOutLoggedIn()

    // 同一 sub 再登录：复用原用户，不新增 oauth 行/用户
    const second = await googleLogin(email, sub)
    expectOk(second, 'google second login (same sub)')
    expect(
      String(decodeJwtPayload(bodyOf<{ accessToken: string }>(second).data.accessToken).userId),
    ).toBe(userId)

    const bindingCount: Array<{ c: number }> = await client.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_oauth WHERE provider = $1 AND provider_id = $2',
      [GOOGLE_PROVIDER, sub],
    )
    expect(bindingCount[0]?.c).toBe(1)

    client.setAuth({
      userId,
      userName: email,
      accessToken: bodyOf<{ accessToken: string; sessionKey: string }>(second).data.accessToken,
      sessionKey: bodyOf<{ sessionKey: string }>(second).data.sessionKey,
    })
    await signOutLoggedIn()
  })

  it('同邮箱复用（verified + status=true）：不新建用户，补写 oauth 绑定', async () => {
    const email = `google-verified-${seed8}@example.com`
    const sub = `google-sub-reuse-${seed8}`
    const usersBefore: Array<{ c: number }> = await client.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )

    const res = await googleLogin(email, sub)
    expectOk(res, 'google reuse verified email')
    const data = bodyOf<{ accessToken: string; sessionKey: string }>(res).data
    expect(String(decodeJwtPayload(data.accessToken).userId)).toBe(fixtureVerified.userId)

    const usersAfter: Array<{ c: number }> = await client.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    expect(usersAfter).toEqual(usersBefore)

    const bindings: Array<{ provider_id: string }> = await client.pgDataSource.query(
      'SELECT provider_id FROM sys_user_oauth WHERE user_id = $1',
      [fixtureVerified.userId],
    )
    expect(bindings).toEqual([{ provider_id: sub }])

    client.setAuth({
      userId: fixtureVerified.userId,
      userName: email,
      accessToken: data.accessToken,
      sessionKey: data.sessionKey,
    })
    await signOutLoggedIn()
  })

  it('同邮箱但身份未验证 → 40108，且不写绑定/不建号', async () => {
    const email = `google-unverified-${seed8}@example.com`
    const sub = `google-sub-unverified-${seed8}`
    const usersBefore: Array<{ c: number }> = await client.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )

    const res = await googleLogin(email, sub)
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED)

    const bindings: Array<{ c: number }> = await client.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_oauth WHERE provider_id = $1',
      [sub],
    )
    expect(bindings[0]?.c).toBe(0)
    const usersAfter: Array<{ c: number }> = await client.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    expect(usersAfter).toEqual(usersBefore)
  })

  it('同邮箱但身份被停用（status=false）→ 40108，不复活停用行', async () => {
    const email = `google-disabled-identity-${seed8}@example.com`
    const sub = `google-sub-disabled-identity-${seed8}`

    const res = await googleLogin(email, sub)
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED)

    const bindings: Array<{ c: number }> = await client.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_oauth WHERE provider_id = $1',
      [sub],
    )
    expect(bindings[0]?.c).toBe(0)
  })

  it('已绑定 Google 的账号被停用 → 40104（账号状态闸，不是注册闸）', async () => {
    await client.pgDataSource.query('UPDATE sys_user SET status = false WHERE id = $1', [
      boundUserId,
    ])
    try {
      const res = await googleLogin(`google-new-${seed8}@example.com`, boundSub)
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED)
    } finally {
      await client.pgDataSource.query('UPDATE sys_user SET status = true WHERE id = $1', [
        boundUserId,
      ])
    }
  })

  it('newUserSignup=0 + 全新邮箱 → 40108，建号前拒绝', async () => {
    const email = `google-blocked-${seed8}@example.com`
    const sub = `google-sub-blocked-${seed8}`
    const restoreSignup = await overrideAppSettings(app, {
      'app.auth.google': JSON.stringify({ authEnable: 1, newUserSignup: 0 }),
    })
    const usersBefore: Array<{ c: number }> = await client.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )

    try {
      const res = await googleLogin(email, sub)
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED)

      const usersAfter: Array<{ c: number }> = await client.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_user',
      )
      expect(usersAfter).toEqual(usersBefore)
    } finally {
      await restoreSignup()
    }
  })

  it('任意账号同邮箱（verified）：复用该账号并补写 oauth 绑定（不再按账号类别拒绝）', async () => {
    const userId = await createPlainUser('reuse')
    const email = `google-plain-reuse-${seed8}@example.com`
    const sub = `google-sub-plain-reuse-${seed8}`
    await createVerifiedEmailIdentity(userId, email)

    const res = await googleLogin(email, sub)
    expectOk(res, 'google reuse verified email for any account')
    const data = bodyOf<{ accessToken: string; sessionKey: string }>(res).data
    expect(String(decodeJwtPayload(data.accessToken).userId)).toBe(userId)

    expect(
      await countRows('sys_user_oauth', 'provider = $1 AND provider_id = $2', [
        GOOGLE_PROVIDER,
        sub,
      ]),
    ).toBe(1)
    expect(await countRows('sys_user_oauth', 'user_id = $1', [userId])).toBe(1)

    client.setAuth({
      userId,
      userName: email,
      accessToken: data.accessToken,
      sessionKey: data.sessionKey,
    })
    await signOutLoggedIn()
  })

  it('任意账号已绑定 Google：同 sub 登录复用账号并签发会话（不再按账号类别拒绝）', async () => {
    const userId = await createPlainUser('bound')
    const email = `google-plain-bound-${seed8}@example.com`
    const sub = `google-sub-plain-bound-${seed8}`
    await client.pgDataSource.query(
      `INSERT INTO sys_user_oauth (user_id, provider, provider_id) VALUES ($1, $2, $3)`,
      [userId, GOOGLE_PROVIDER, sub],
    )
    const createSpy = vi.spyOn(AuthSessionService.prototype, 'createAuthSession')

    try {
      const res = await googleLogin(email, sub)
      expectOk(res, 'google bound account login for any account')
      const data = bodyOf<{ accessToken: string; sessionKey: string }>(res).data
      expect(String(decodeJwtPayload(data.accessToken).userId)).toBe(userId)
      expect(createSpy).toHaveBeenCalled()

      client.setAuth({
        userId,
        userName: email,
        accessToken: data.accessToken,
        sessionKey: data.sessionKey,
      })
      await signOutLoggedIn()
    } finally {
      createSpy.mockRestore()
    }
  })

  it('令牌签发失败：新账号 / 身份 / 绑定全部回滚（登录单事务）', async () => {
    const email = `google-token-fail-${seed8}@example.com`
    const sub = `google-sub-token-fail-${seed8}`
    const identityHash = app.get(SysUserIdentitySharedService).generateValueHash(email)
    const usersBefore = await countRows('sys_user', '1 = 1', [])
    const spy = vi
      .spyOn(AuthSharedService.prototype, 'generateAuthTokens')
      .mockRejectedValueOnce(new Error('token issuance failed'))

    try {
      const res = await googleLogin(email, sub)
      expect(bodyOf(res).code).not.toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    } finally {
      spy.mockRestore()
    }

    expect(await countRows('sys_user', '1 = 1', [])).toBe(usersBefore)
    expect(await countRows('sys_user_identity', 'value_hash = $1', [identityHash])).toBe(0)
    expect(
      await countRows('sys_user_oauth', 'provider = $1 AND provider_id = $2', [
        GOOGLE_PROVIDER,
        sub,
      ]),
    ).toBe(0)
  })

  it('Redis 会话创建后设备绑定失败：PG 全回滚 + Redis 会话补偿删除', async () => {
    const email = `google-session-fail-${seed8}@example.com`
    const sub = `google-sub-session-fail-${seed8}`
    const authSession = app.get(AuthSessionService)
    const originalCreate = authSession.createAuthSession.bind(authSession)
    let captured: { userId: string; deviceId: string; sessionId: string } | null = null
    const createSpy = vi
      .spyOn(AuthSessionService.prototype, 'createAuthSession')
      .mockImplementation(async (...args: Parameters<AuthSessionService['createAuthSession']>) => {
        const result = await originalCreate(...args)
        captured = {
          userId: args[0],
          deviceId: args[1],
          sessionId: result.sessionId,
        }
        return result
      })
    const bindSpy = vi
      .spyOn(SysUserDeviceSharedService.prototype, 'bindDeviceForUser')
      .mockRejectedValueOnce(new Error('bind device failed'))
    const identityHash = app.get(SysUserIdentitySharedService).generateValueHash(email)
    const usersBefore = await countRows('sys_user', '1 = 1', [])

    try {
      const res = await googleLogin(email, sub)
      expect(bodyOf(res).code).not.toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    } finally {
      createSpy.mockRestore()
      bindSpy.mockRestore()
    }

    expect(captured).not.toBeNull()
    const issued = captured as unknown as { userId: string; deviceId: string; sessionId: string }
    // 新会话的 Redis 键已被补偿删除（不是孤儿）
    expect(
      await authSession.getAuthSessionState(issued.userId, issued.deviceId, issued.sessionId),
    ).toBe('missing')
    // PG 事务整体回滚：user / identity / oauth 绑定 / RT 行零残留
    expect(await countRows('sys_user', '1 = 1', [])).toBe(usersBefore)
    expect(await countRows('sys_user', 'id = $1', [issued.userId])).toBe(0)
    expect(await countRows('sys_user_identity', 'value_hash = $1', [identityHash])).toBe(0)
    expect(
      await countRows('sys_user_oauth', 'provider = $1 AND provider_id = $2', [
        GOOGLE_PROVIDER,
        sub,
      ]),
    ).toBe(0)
    expect(await countRows('auth_refresh_token', 'user_id = $1', [issued.userId])).toBe(0)
  })

  it('脏 defaultRole=root：全新 Google 账号 40000，建号前拒绝（不产出 root junction）', async () => {
    const safeRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRoleId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    const email = `google-dirty-role-${seed8}@example.com`
    const sub = `google-sub-dirty-role-${seed8}`
    const restore = await overrideAppSettings(app, {
      'app.auth.google': JSON.stringify({ authEnable: 1, newUserSignup: 1 }),
      // 绕过设置写通道直接种缓存：模拟「修复前已落库的脏 defaultRole」
      'app.functional.role': JSON.stringify({
        scope: 'global',
        globalValue: 'combinable',
        localKey: 'roleMode',
        defaultRole: safeRoleId,
      }),
    })
    const usersBefore: Array<{ c: number }> = await client.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )

    try {
      const res = await googleLogin(email, sub)
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

      const usersAfter: Array<{ c: number }> = await client.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_user',
      )
      expect(usersAfter).toEqual(usersBefore)

      const identityHash = app.get(SysUserIdentitySharedService).generateValueHash(email)
      const identities: Array<{ c: number }> = await client.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_user_identity WHERE value_hash = $1',
        [identityHash],
      )
      expect(identities[0]?.c).toBe(0)

      const bindings: Array<{ c: number }> = await client.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_user_oauth WHERE provider_id = $1',
        [sub],
      )
      expect(bindings[0]?.c).toBe(0)
    } finally {
      await restore()
    }
  })
})
