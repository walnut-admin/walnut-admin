/* eslint-disable turbo/no-undeclared-env-vars -- 本文件用进程级 env 验证 AUTH_REALM_ENFORCE / AUTH_CLIENT_ENFORCE 的真实配置接线（ConfigModule 在 app 装配时求值），afterAll 还原 */
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import * as process from 'node:process'
import { AuthClientPolicyService } from '@walnut-server/auth'
import { AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstAppRealmDefaultRole } from '@walnut-server/const/role'
import { SysUserIdentitySharedService, SysUserSharedService } from '@walnut-server/identity'
import { ClientType } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { registerRootUserFixture } from '../helpers/auth-login'
import {
  attemptHttpOpaqueLoginWithClient,
  decodeJwtPayload,
  performHttpOpaqueLoginWithClient,
  resignAccessToken,
} from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * F 段：登录/账号域的多端矩阵（真实 HTTP + PG/Redis），钉 §5.4 列出的缺口。
 * - admin-desktop 入口：AT `ct` / RT 行 / 会话 / 刷新响应四方一致；入口白名单（miniapp / mobile-app → 40122）与非法 clientType（40099）。
 * - `AUTH_REALM_ENFORCE`：admin 入口登录 app realm 用户 → 40121（观察模式由 `shared.service.spec` 单测覆盖）。
 * - `AUTH_CLIENT_ENFORCE`：claims / 刷新声明与会话、RT 行不一致 → 40121，`share_token=true` 是唯一放行腿；`status=false` → 40122；app realm 自助注册建号并授 app-user；admin realm 注册开关 40108 由入口 `newUserSignup` 判定。
 * 两个强制开关是进程级 env：`createApiApp()` 前写入、afterAll 还原（`fileParallelism:false`）。
 * 同进程后续 spec 重新装配 app 时读到还原值。
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/database-and-api-changes.md
 */

const SESSION_KEY_PREFIX = 'AUTH:SESSIONS'

describe('F 段：登录/账号域多端矩阵（admin-desktop / 40121 / 40122 / app realm 注册）', () => {
  let app: NestExpressApplication
  /** 主线客户端（admin-web 登录 / 刷新 / 40121 claims 用例） */
  let api: WalnutApiClient
  /** admin-desktop 声明客户端（与主线不同设备，避免同设备多端干扰 40109） */
  let desktop: WalnutApiClient
  /** 负路径 / 服务层闸门用客户端（不保留会话） */
  let probe: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  let fixture: WalnutRootUserFixture
  let appRealmFixture: WalnutRootUserFixture
  let appRealmRoleId = ''

  const deviceIds: string[] = []
  const createdUserIds: string[] = []
  const createdRoleIds: string[] = []

  function clientPolicy(): AuthClientPolicyService {
    return app.get(AuthClientPolicyService)
  }

  async function patchPolicy(
    clientType: string,
    patch: { shareToken?: boolean; status?: boolean },
  ): Promise<void> {
    await api.pgDataSource.query(
      `UPDATE auth_client_policy
          SET share_token = COALESCE($2, share_token),
              status = COALESCE($3, status)
        WHERE client_type = $1`,
      [clientType, patch.shareToken ?? null, patch.status ?? null],
    )
    clientPolicy().invalidate()
  }

  afterAll(async () => {
    if (api !== undefined) {
      await patchPolicy(ClientType.ADMIN_WEB, { shareToken: false, status: true })
      await patchPolicy(ClientType.ADMIN_DESKTOP, { shareToken: false, status: true })

      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [
        createdUserIds,
      ])
      await api.pgDataSource.query('DELETE FROM sys_role WHERE id = ANY($1::uuid[])', [
        createdRoleIds,
      ])
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        deviceIds,
      ])
      await api.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...createdUserIds)
    }

    delete process.env.AUTH_REALM_ENFORCE
    delete process.env.AUTH_CLIENT_ENFORCE
    await app?.close()
  })

  beforeAll(async () => {
    // 两个强制开关必须在 ConfigModule 的 registerAs 工厂第一次求值之前落到 process.env
    process.env.AUTH_REALM_ENFORCE = 'true'
    process.env.AUTH_CLIENT_ENFORCE = 'true'

    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    desktop = await WalnutApiClient.create(app)
    probe = await WalnutApiClient.create(app)
    deviceIds.push(api.deviceId, desktop.deviceId, probe.deviceId)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `client-${seed8}`)
    appRealmFixture = await registerRootUserFixture(app, api.pgDataSource, `client-app-${seed8}`)
    createdUserIds.push(fixture.userId, appRealmFixture.userId)

    // app realm 用户：角色轴必须也落在 app realm（读路径按 user.realm 过滤），否则登录
    // 会先被 checkUserAndRoleStatus 以 40104 拒绝，走不到 generateAuthTokens 的 realm 闸。
    appRealmRoleId = randomUUID()
    createdRoleIds.push(appRealmRoleId)
    await api.pgDataSource.query(
      `INSERT INTO sys_role (id, role_name, realm, status, data_scope)
       VALUES ($1, $2, 'app', true, 1)`,
      [appRealmRoleId, `client-acct-app-${seed8}`],
    )
    await api.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [
      appRealmFixture.userId,
    ])
    await api.pgDataSource.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      appRealmFixture.userId,
      appRealmRoleId,
    ])
    await api.pgDataSource.query(
      `UPDATE sys_user
          SET realm = 'app', role_mode = 'combinable', current_role_id = $2, mfa_setup = true
        WHERE id = $1`,
      [appRealmFixture.userId, appRealmRoleId],
    )
  })

  it('admin-desktop 登录：AT ct/realm、RT 行、会话列表、刷新响应四方一致', async () => {
    const tokens = await performHttpOpaqueLoginWithClient(desktop, app, fixture, {
      'x-client-type': ClientType.ADMIN_DESKTOP,
    })
    desktop.setAuth(tokens)
    await desktop.seedMfaVerifiedCache(fixture.userId)

    const payload = decodeJwtPayload(tokens.accessToken)
    expect(payload.ct).toBe(ClientType.ADMIN_DESKTOP)
    expect(payload.realm).toBe('admin')

    const rows: Array<{ client_type: string; realm: string; revoked: boolean }> =
      await desktop.pgDataSource.query(
        `SELECT client_type, realm, revoked
           FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2`,
        [fixture.userId, desktop.deviceId],
      )
    expect(rows).toEqual([{ client_type: 'admin-desktop', realm: 'admin', revoked: false }])

    const sessions = await desktop.root('GET', desktop.apiPath('/auth/sessions'))
    expectOk(sessions, 'desktop session list')
    const items = bodyOf<{ items: Array<{ clientType: string; current: boolean }> }>(sessions).data
      .items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ clientType: 'admin-desktop', current: true })

    // 浏览器/桌面壳：新 jti 走 Set-Cookie，响应体不带 refreshToken
    const refreshed = await desktop.root('POST', desktop.apiPath('/auth/refresh'), undefined, {
      'x-client-type': ClientType.ADMIN_DESKTOP,
    })
    expectOk(refreshed, 'desktop refresh')
    const refreshedData = bodyOf<{ clientType?: string; refreshToken?: string }>(refreshed).data
    expect(refreshedData.clientType).toBe('admin-desktop')
    // 浏览器/桌面壳不把 jti 放进响应体（键整体不出现，不是 null）
    expect(Object.hasOwn(refreshedData, 'refreshToken')).toBe(false)

    expectOk(await desktop.root('POST', desktop.apiPath('/auth/signout')), 'desktop signout')
    desktop.setAuth(null)
  })

  it('入口白名单：miniapp / mobile-app → 40122；非法 clientType → 40099；均不落 RT', async () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP]) {
      const attempt = await attemptHttpOpaqueLoginWithClient(probe, app, fixture, {
        'x-client-type': clientType,
      })
      expect(attempt.code, `clientType=${clientType}`).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      )
    }

    const invalid = await attemptHttpOpaqueLoginWithClient(probe, app, fixture, {
      'x-client-type': 'smart-fridge',
    })
    expect(invalid.code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)

    const rows: Array<{ c: number }> = await probe.pgDataSource.query(
      'SELECT count(*)::int AS c FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2',
      [fixture.userId, probe.deviceId],
    )
    expect(rows[0]?.c).toBe(0)
  })

  it('AUTH_REALM_ENFORCE=true：admin 入口登录 app realm 用户 → 40121，且不建会话/RT 行', async () => {
    const beforeSessions: Array<{ c: number }> = await probe.pgDataSource.query(
      "SELECT count(*)::int AS c FROM auth_refresh_token WHERE user_id = $1 AND realm = 'app'",
      [appRealmFixture.userId],
    )

    const attempt = await attemptHttpOpaqueLoginWithClient(probe, app, appRealmFixture)
    expect(attempt.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH)

    const afterSessions: Array<{ c: number }> = await probe.pgDataSource.query(
      "SELECT count(*)::int AS c FROM auth_refresh_token WHERE user_id = $1 AND realm = 'app'",
      [appRealmFixture.userId],
    )
    expect(afterSessions).toEqual(beforeSessions)

    // Redis 会话键是 generateAuthTokens 的第 1 步写入；realm 闸在它之前，会话键必不出现
    const redis = app.get(AppTechRedisService).getClient()
    const keys: string[] = []
    for await (const key of redis.scanIterator({
      MATCH: `*${SESSION_KEY_PREFIX}:${appRealmFixture.userId}*`,
      COUNT: 200,
    })) {
      keys.push(...key)
    }
    expect(keys).toEqual([])
  })

  it('AUTH_CLIENT_ENFORCE=true：AT claims × 会话记录不一致 → 40121；share_token 放宽后放行', async () => {
    const tokens = await performHttpOpaqueLoginWithClient(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)

    const forged = await resignAccessToken(app, tokens.accessToken, {
      ct: ClientType.ADMIN_DESKTOP,
    })
    api.setAuth({ ...tokens, accessToken: forged })

    const denied = await api.root('GET', api.apiPath('/auth/permissions'))
    expect(bodyOf(denied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH)

    // share_token 是唯一放行腿：同一枚 AT、同一会话，策略显式允许跨端共享后 20000
    await patchPolicy(ClientType.ADMIN_WEB, { shareToken: true })
    try {
      expectOk(
        await api.root('GET', api.apiPath('/auth/permissions')),
        'share_token allows ct drift',
      )
    } finally {
      await patchPolicy(ClientType.ADMIN_WEB, { shareToken: false })
    }

    expectOk(await api.root('POST', api.apiPath('/auth/signout')), 'signout after claims drift')
    api.setAuth(null)
  })

  it('刷新声明 × RT 行不一致 → 40121 且不轮换；share_token=true 时放行', async () => {
    const tokens = await performHttpOpaqueLoginWithClient(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)

    const activeRows = async () =>
      api.pgDataSource.query<Array<{ jti: string }>>(
        `SELECT jti FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
        [fixture.userId, api.deviceId],
      )
    const before = await activeRows()
    expect(before).toHaveLength(1)

    const denied = await api.root('POST', api.apiPath('/auth/refresh'), undefined, {
      'x-client-type': ClientType.ADMIN_DESKTOP,
    })
    expect(bodyOf(denied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH)
    expect(await activeRows()).toEqual(before)

    await patchPolicy(ClientType.ADMIN_WEB, { shareToken: true })
    try {
      const allowed = await api.root('POST', api.apiPath('/auth/refresh'), undefined, {
        'x-client-type': ClientType.ADMIN_DESKTOP,
      })
      expectOk(allowed, 'refresh with share_token')
      // share 只放宽校验，不迁移会话归属：响应 clientType 与 AT claims 一样取 **RT 行**
      expect(bodyOf<{ clientType?: string }>(allowed).data.clientType).toBe(ClientType.ADMIN_WEB)
      // 行上的端不被声明改写：share 只放宽校验，不迁移会话归属
      const after = await api.pgDataSource.query<Array<{ client_type: string }>>(
        `SELECT client_type FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
        [fixture.userId, api.deviceId],
      )
      expect(after).toEqual([{ client_type: ClientType.ADMIN_WEB }])
    } finally {
      await patchPolicy(ClientType.ADMIN_WEB, { shareToken: false })
    }

    expectOk(await api.root('POST', api.apiPath('/auth/signout')), 'signout after share refresh')
    api.setAuth(null)
  })

  it('端策略 status=false：admin-desktop 新登录 → 40122；恢复后同一账号可登录', async () => {
    desktop.setAuth(null)
    await patchPolicy(ClientType.ADMIN_DESKTOP, { status: false })
    try {
      const denied = await attemptHttpOpaqueLoginWithClient(desktop, app, fixture, {
        'x-client-type': ClientType.ADMIN_DESKTOP,
      })
      expect(denied.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
    } finally {
      await patchPolicy(ClientType.ADMIN_DESKTOP, { status: true })
    }

    const tokens = await performHttpOpaqueLoginWithClient(desktop, app, fixture, {
      'x-client-type': ClientType.ADMIN_DESKTOP,
    })
    desktop.setAuth(tokens)
    await desktop.seedMfaVerifiedCache(fixture.userId)
    expectOk(
      await desktop.root('POST', desktop.apiPath('/auth/signout')),
      'desktop signout restored',
    )
    desktop.setAuth(null)
  })

  it('app realm 自助注册：允许建号并授予 app-user（不再 40108）；不写 identity 行', async () => {
    const userShared = app.get(SysUserSharedService)
    const identityShared = app.get(SysUserIdentitySharedService)
    const probeIdentifier = `client-signup-${seed8}@example.com`
    const identityHash = identityShared.generateValueHash(probeIdentifier)

    const beforeUsers: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    const beforeIdentities: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE value_hash = $1',
      [identityHash],
    )

    // Batch A：app realm 的 40108 临时闸由「授予 app-user 默认角色」取代。
    // admin realm 的注册开关 40108 在登录入口（newUserSignup）判定，不在本服务方法内；
    // 因此这里只钉 app realm 的服务层语义。
    const payload = await userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
      {},
      probe.deviceId,
      undefined,
      ClientType.MINIAPP,
    )

    try {
      expect(payload.realm).toBe('app')
      expect(payload.ct).toBe(ClientType.MINIAPP)
      expect(payload.roleNames).toContain(WalnutAdminConstAppRealmDefaultRole.NAME)

      const afterUsers: Array<{ c: number }> = await api.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_user',
      )
      expect(afterUsers[0]?.c).toBe((beforeUsers[0]?.c ?? 0) + 1)

      const userRows: Array<{ realm: string }> = await api.pgDataSource.query(
        'SELECT realm FROM sys_user WHERE id = $1',
        [payload.userId],
      )
      expect(userRows[0]?.realm).toBe('app')

      const roleRows: Array<{ role_name: string }> = await api.pgDataSource.query(
        `SELECT r.role_name
           FROM sys_user_role ur
           JOIN sys_role r ON r.id = ur.role_id
          WHERE ur.user_id = $1`,
        [payload.userId],
      )
      expect(roleRows.map((row) => row.role_name)).toEqual([
        WalnutAdminConstAppRealmDefaultRole.NAME,
      ])

      // 本方法只建 user（手机号 identity 由微信手机号验证链在建号前写入）；这里传空 payload，
      // identity 行必须仍是 0 —— 不能靠「先建号再补身份」留下半可用账号。
      const afterIdentities: Array<{ c: number }> = await api.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_user_identity WHERE value_hash = $1',
        [identityHash],
      )
      expect(afterIdentities).toEqual(beforeIdentities)
    } finally {
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [payload.userId])
    }
  })
})
