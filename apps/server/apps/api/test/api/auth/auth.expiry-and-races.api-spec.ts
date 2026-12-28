import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { createHash, randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { AuthClientPolicyService } from '@walnut-server/auth'
import {
  AppTechCacheAuthzService,
  AppTechCacheVerifyCodeService,
  AppTechRedisService,
} from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { AppPermissions } from '@walnut/contract'
import { DataScope } from '@walnut/contract/data-scope'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCacheKey } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import {
  cleanupRootUserFixture,
  obtainOpaqueReauthTicket,
  registerRootUserFixture,
} from '../helpers/auth-login'
import {
  createAuthPolicyFixture,
  EMAIL_SETTING_KEY,
  emailSetting,
  OPAQUE_SETTING_KEY,
  opaqueSetting,
} from '../helpers/auth-policy-fixtures'
import { decodeJwtPayload, performHttpOpaqueLoginWithClient } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * R2-C · 过期边界与并发竞态（真实 HTTP + PG/Redis）。
 * 过期：OTP 码、reauth ticket、password reset 码/resetToken 的到期拒绝与不可重放。
 * 并发：两设备 refresh/一端被踢、refresh vs revoke-all、refresh during 角色/用户/
 * 策略停用、并发 switchRole + switchRoleMode、并发 role 菜单更新。
 */

describe('过期边界与并发竞态（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let apiA: WalnutApiClient
  let apiB: WalnutApiClient
  let rootClient: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []
  const userIds: string[] = []
  const emails: string[] = []
  const customRoleIds: string[] = []
  const customMenuIds: string[] = []

  let rootFixture: WalnutRootUserFixture
  const extraRootFixtures: WalnutRootUserFixture[] = []
  const raceRoundFixtures: WalnutRootUserFixture[] = []
  let raceFixture: WalnutRootUserFixture
  let actorFixture: WalnutRootUserFixture
  let otpFixture: WalnutRootUserFixture
  let resetFixture: WalnutRootUserFixture
  let updateRoleFixture: WalnutRootUserFixture

  let actorRoleId = ''
  let updateRoleId = ''
  let menuSettingReadId = ''
  let menuLoggerListId = ''
  let restoreSettings: (() => Promise<void>) | null = null
  let policyFixture: Awaited<ReturnType<typeof createAuthPolicyFixture>>

  const otpEmail = `expiry-otp-${seed8}@example.com`
  const reauthEmail = `expiry-reauth-${seed8}@example.com`
  const resetEmail = `expiry-reset-${seed8}@example.com`

  function pg() {
    return apiA.pgDataSource
  }

  function verifyCodeService(): AppTechCacheVerifyCodeService {
    return app.get(AppTechCacheVerifyCodeService)
  }

  function cacheAuthz(): AppTechCacheAuthzService {
    return app.get(AppTechCacheAuthzService)
  }

  async function resetPolicies(): Promise<void> {
    await policyFixture.reset()
  }

  /** 默认 on_new_login=replace 下同端新设备会替换旧设备；并发竞态用例需要两台设备并存。 */
  async function allowMultiDeviceAdminWeb(): Promise<void> {
    await policyFixture.setColumns('admin-web', { on_new_login: 'allow' })
  }

  async function logout(client: WalnutApiClient): Promise<void> {
    const current = client.getAuth()
    if (current !== null) {
      const res = await client.root('POST', client.apiPath('/auth/signout')).catch(() => null)
      if (res === null || bodyOf(res).code !== WalnutAdminConstAppResponseCode.SUCCESS) {
        await pg().query(
          `UPDATE auth_refresh_token SET revoked = true
            WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
          [current.userId, client.deviceId],
        )
      }
    }
    client.setAuth(null)
    client.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
  }

  async function loginClient(
    client: WalnutApiClient,
    fixture: Pick<WalnutRootUserFixture, 'userName' | 'password' | 'userId'>,
    clientType: string = 'admin-web',
  ) {
    await logout(client)
    const tokens = await performHttpOpaqueLoginWithClient(client, app, fixture, {
      'x-client-type': clientType,
    })
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(fixture.userId)
    return tokens
  }

  async function loginRoot(fixture: WalnutRootUserFixture = rootFixture) {
    return loginClient(rootClient, fixture, 'admin-web')
  }

  async function activeRows(userId: string, deviceId: string, clientType?: string) {
    return pg().query<Array<{ jti: string; revoked: boolean; revoke_reason: string | null }>>(
      `SELECT jti, revoked, revoke_reason FROM auth_refresh_token
        WHERE user_id = $1 AND device_id = $2
          AND ($3::text IS NULL OR client_type = $3)
        ORDER BY created_at ASC`,
      [userId, deviceId, clientType ?? null],
    )
  }

  function registrationRequest(): string {
    return opaque.client.startRegistration({ password: `Race-${randomUUID()}#71` })
      .registrationRequest
  }

  async function insertElementMenu(permission: string, suffix: string): Promise<string> {
    // sys_menu.permission 全局唯一（Round18）：集成库已带 seed 菜单时复用该权限行，
    // 只有不存在的权限才在本用例的 catalog 下新建；复用的 seed 行不进入 customMenuIds（不清理）。
    const existing: Array<{ id: string }> = await pg().query(
      'SELECT id FROM sys_menu WHERE permission = $1 LIMIT 1',
      [permission],
    )
    if (existing[0]?.id !== undefined) return existing[0].id

    const catalogId = customMenuIds[0]!
    const id = randomUUID()
    await pg().query(
      `INSERT INTO sys_menu (id, pid, type, name, title, sort_order, permission, status)
       VALUES ($1, $2, 'element', $3, $4, 0, $5, true)`,
      [id, catalogId, `it-races-${suffix}-${seed8}`, `it.races.${suffix}`, permission],
    )
    customMenuIds.push(id)
    return id
  }

  async function createRole(name: string, menuIds: string[], dataScope = DataScope.SELF) {
    const rows: Array<{ id: string }> = await pg().query(
      `INSERT INTO sys_role (role_name, description, data_scope, status, sort_order)
       VALUES ($1, $2, $3, true, 0) RETURNING id`,
      [name, `R2-C race role ${name}`, dataScope],
    )
    const id = rows[0]!.id
    customRoleIds.push(id)
    for (const menuId of menuIds) {
      await pg().query('INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2)', [id, menuId])
    }
    return id
  }

  async function setUserAccess(
    userId: string,
    roleIds: string[],
    options: { roleMode: string; currentRoleId: string },
  ): Promise<void> {
    await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
    for (const roleId of roleIds) {
      await pg().query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
        userId,
        roleId,
      ])
    }
    await pg().query(
      `UPDATE sys_user
          SET role_mode = $2, current_role_id = $3, mfa_setup = true
        WHERE id = $1`,
      [userId, options.roleMode, options.currentRoleId],
    )
  }

  async function createUser(prefix: string): Promise<WalnutRootUserFixture> {
    const fixture = await registerRootUserFixture(app, pg(), `${prefix}-${seed8}`)
    userIds.push(fixture.userId)
    return fixture
  }

  async function verifyOtp(client: WalnutApiClient, email: string, code: string) {
    client.setAuth(null)
    return client.anon('POST', client.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier: email,
      verifyCode: code,
    })
  }

  beforeAll(async () => {
    app = await createApiApp()
    apiA = await WalnutApiClient.create(app)
    apiB = await WalnutApiClient.create(app)
    rootClient = await WalnutApiClient.create(app)
    deviceIds.push(apiA.deviceId, apiB.deviceId, rootClient.deviceId)

    rootFixture = await createUser('races-root')
    for (let i = 0; i < 4; i++) {
      extraRootFixtures.push(await createUser(`races-root-aux-${i}`))
    }
    raceFixture = await createUser('races-refresh')
    // 竞态多轮重复需要每轮独立账号：同一账号短时间多次 OPAQUE 登录会命中登录限流（42901）
    for (let i = 0; i < 4; i++) {
      raceRoundFixtures.push(await createUser(`races-round-${i}`))
    }
    actorFixture = await createUser('races-actor')
    otpFixture = await createUser('races-otp')
    resetFixture = await createUser('races-reset')
    updateRoleFixture = await createUser('races-update-role')

    // 自定义菜单树：setting:read / logger:list
    const catalogId = randomUUID()
    await pg().query(
      `INSERT INTO sys_menu (id, pid, type, name, title, sort_order, status)
       VALUES ($1, NULL, 'catalog', $2, $3, 0, true)`,
      [catalogId, `it-races-cat-${seed8}`, 'it.races.catalog'],
    )
    customMenuIds.push(catalogId)
    menuSettingReadId = await insertElementMenu(AppPermissions.SETTING.READ, 'setting-read')
    menuLoggerListId = await insertElementMenu(AppPermissions.LOGGER.LIST, 'logger-list')

    actorRoleId = await createRole(`it-races-actor-role-${seed8}`, [menuSettingReadId])
    updateRoleId = await createRole(`it-races-update-role-${seed8}`, [menuSettingReadId])

    await setUserAccess(actorFixture.userId, [actorRoleId], {
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRoleId: actorRoleId,
    })
    await setUserAccess(updateRoleFixture.userId, [updateRoleId], {
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleId: updateRoleId,
    })

    // 身份邮箱：OTP 用户（verified=false 留给 OTP 达成）、reauth/reset 用户已验证
    const identityService = app.get(SysUserIdentitySharedService)
    await identityService.createIdentity(otpFixture.userId, 'emailAddress', 'login', otpEmail)
    emails.push(otpEmail)

    await identityService.createIdentity(rootFixture.userId, 'emailAddress', 'login', reauthEmail)
    await pg().query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [rootFixture.userId],
    )
    emails.push(reauthEmail)

    await identityService.createIdentity(resetFixture.userId, 'emailAddress', 'login', resetEmail)
    await pg().query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [resetFixture.userId],
    )
    emails.push(resetEmail)

    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting(),
      [OPAQUE_SETTING_KEY]: opaqueSetting(),
    })
    policyFixture = await createAuthPolicyFixture({
      pg: pg(),
      invalidate: (clientType) => app.get(AuthClientPolicyService).invalidate(clientType),
    })
    await resetPolicies()
  })

  afterEach(async () => {
    for (const client of [apiA, apiB, rootClient]) {
      await logout(client)
    }
    for (const fixture of [raceFixture, actorFixture, updateRoleFixture]) {
      await pg().query(`UPDATE sys_user SET status = true WHERE id = $1`, [fixture.userId])
      await pg().query('UPDATE sys_role SET status = true WHERE id = ANY($1::uuid[])', [
        [actorRoleId, updateRoleId],
      ])
    }
    await resetPolicies()
    await cacheAuthz().invalidateAllAuthzSnapshots()
    await pg().query('DELETE FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])', [userIds])
    await apiA.cleanupWalnutCacheKeys(seed8, ...userIds, ...emails)
  })

  afterAll(async () => {
    if (restoreSettings !== null) await restoreSettings()

    if (app !== undefined) {
      await resetPolicies()
      await pg().query('DELETE FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])', [userIds])
      await pg().query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      await pg().query('DELETE FROM sys_role_menu WHERE role_id = ANY($1::uuid[])', [customRoleIds])
      await pg().query('DELETE FROM sys_role WHERE id = ANY($1::uuid[])', [customRoleIds])
      await pg().query('DELETE FROM sys_menu WHERE id = ANY($1::uuid[]) AND pid IS NOT NULL', [
        customMenuIds,
      ])
      await pg().query('DELETE FROM sys_menu WHERE id = ANY($1::uuid[])', [customMenuIds])
      for (const fixture of [
        rootFixture,
        ...extraRootFixtures,
        ...raceRoundFixtures,
        raceFixture,
        actorFixture,
        otpFixture,
        resetFixture,
        updateRoleFixture,
      ]) {
        await cleanupRootUserFixture(pg(), fixture)
      }
      await pg().query('DELETE FROM sys_log_auth WHERE device_id = ANY($1::text[])', [deviceIds])
      await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      await apiA.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...userIds, ...emails)
    }
    await app?.close()
  })

  it('OTP 验证码过期边界：TTL 内可用；强制过期后拒绝且重放仍拒绝、不签发会话', async () => {
    const codeKey = `${WalnutAdminConstAppCacheKeys.AUTH_VERIFY_CODE}:visitor:login:${otpEmail}`

    // 正例：TTL 内可用
    await verifyCodeService().setVerifyCodeForVisitorCache(otpEmail, 123456, 300, 'login')
    const valid = await verifyOtp(apiA, otpEmail, '123456')
    expectOk(valid, 'otp verify valid code')
    const validRows = await activeRows(otpFixture.userId, apiA.deviceId)
    expect(validRows.filter((row) => !row.revoked)).toHaveLength(1)
    // 成功消费后码删除
    expect(await verifyCodeService().getVerifyCodeForVisitorCache(otpEmail)).toBeNull()

    // 清场：撤销本次 OTP 会话并丢弃 RT cookie
    await pg().query('UPDATE auth_refresh_token SET revoked = true WHERE user_id = $1', [
      otpFixture.userId,
    ])
    await apiA.cleanupWalnutCacheKeys(otpFixture.userId)
    apiA.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)

    // 过期边界：写入 1s TTL 后强制键到期（pExpire + 短轮询，不固定 sleep）
    await verifyCodeService().setVerifyCodeForVisitorCache(otpEmail, 654321, 1, 'login')
    const redis = app.get(AppTechRedisService).getClient()
    await redis.pExpire(walnutCacheKey(codeKey), 1)
    const deadline = Date.now() + 2000
    while (Date.now() < deadline && (await redis.exists(walnutCacheKey(codeKey))) > 0) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(await verifyCodeService().getVerifyCodeForVisitorCache(otpEmail)).toBeNull()

    // 过期码拒绝，且重放仍拒绝；不新增任何 RT 行
    const beforeCount = (await activeRows(otpFixture.userId, apiA.deviceId)).length
    const expired = await verifyOtp(apiA, otpEmail, '654321')
    expect(bodyOf(expired).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    const replay = await verifyOtp(apiA, otpEmail, '654321')
    expect(bodyOf(replay).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((await activeRows(otpFixture.userId, apiA.deviceId)).length).toBe(beforeCount)
  })

  it('reauth ticket 过期边界：Redis 键过期与 payload.expiresAt 过期均 40103，口令身份不变', async () => {
    await loginRoot()
    const identityRows: Array<{ value: string; value_hash: string }> = await pg().query(
      `SELECT value, value_hash FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [rootFixture.userId],
    )
    expect(identityRows).toHaveLength(1)
    const beforeIdentity = identityRows[0]!

    const sid = String(decodeJwtPayload(rootClient.getAuth()!.accessToken).sid)
    const ticketKeyOf = (token: string) =>
      `${WalnutAdminConstAppCacheKeys.AUTH_REAUTH_TICKET}:${rootFixture.userId}:${rootClient.deviceId}:${sid}:any:${createHash('sha256').update(token).digest('hex')}`

    // 1) Redis 键 TTL 到期（模拟 300s 过去）
    const ticket1 = await obtainOpaqueReauthTicket(rootClient, app, rootFixture)
    const key1 = ticketKeyOf(ticket1)
    expect(await rootClient.hasWalnutCacheKey(key1)).toBe(true)
    const redis = app.get(AppTechRedisService).getClient()
    await redis.pExpire(walnutCacheKey(key1), 1)
    const deadline = Date.now() + 2000
    while (Date.now() < deadline && (await redis.exists(walnutCacheKey(key1))) > 0) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(await rootClient.hasWalnutCacheKey(key1)).toBe(false)

    const expired1 = await rootClient.root(
      'POST',
      rootClient.apiPath('/auth/opaque/user/register/start'),
      { start: registrationRequest(), reauthToken: ticket1 },
    )
    expect(bodyOf(expired1).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    // 重放仍拒
    const replay1 = await rootClient.root(
      'POST',
      rootClient.apiPath('/auth/opaque/user/register/start'),
      { start: registrationRequest(), reauthToken: ticket1 },
    )
    expect(bodyOf(replay1).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )

    // 2) 键在但 payload.expiresAt 已过期（TTL 与 expiresAt 不一致的边界）
    const ticket2 = await obtainOpaqueReauthTicket(rootClient, app, rootFixture)
    const key2 = ticketKeyOf(ticket2)
    const rawKey2 = walnutCacheKey(key2)
    const raw = await redis.get(rawKey2)
    const remainingTtl = await redis.pTTL(rawKey2)
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw!) as { v: Record<string, unknown>; [k: string]: unknown }
    parsed.v.expiresAt = Date.now() - 1000
    await redis.set(rawKey2, JSON.stringify(parsed))
    if (remainingTtl > 0) {
      await redis.pExpire(rawKey2, remainingTtl)
    }

    const expired2 = await rootClient.root(
      'POST',
      rootClient.apiPath('/auth/opaque/user/register/start'),
      { start: registrationRequest(), reauthToken: ticket2 },
    )
    expect(bodyOf(expired2).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )

    const afterIdentity: Array<{ value: string; value_hash: string }> = await pg().query(
      `SELECT value, value_hash FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [rootFixture.userId],
    )
    expect(afterIdentity[0]).toEqual(beforeIdentity)
  })

  it('password reset 过期边界：重置码过期 40000；resetToken 过期 finish 40103 且口令不变', async () => {
    apiA.setAuth(null)

    // 重置码过期：强行到期后 start 返回 verifyCodeError（40000）
    const resetCodeKey = `${WalnutAdminConstAppCacheKeys.AUTH_VERIFY_CODE}:${resetFixture.userId}:password-reset:${resetEmail}`
    await verifyCodeService().setVerifyCodeForAuthUserCache(
      resetFixture.userId,
      resetEmail,
      222222,
      1,
      'password-reset',
    )
    const redis = app.get(AppTechRedisService).getClient()
    await redis.pExpire(walnutCacheKey(resetCodeKey), 1)
    const codeDeadline = Date.now() + 2000
    while (Date.now() < codeDeadline && (await redis.exists(walnutCacheKey(resetCodeKey))) > 0) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const expiredCodeStart = await apiA.anon(
      'POST',
      apiA.apiPath('/auth/opaque/user/password/forget/start'),
      {
        type: 'email',
        identifier: resetEmail,
        verifyCode: '222222',
        start: registrationRequest(),
      },
    )
    expect(bodyOf(expiredCodeStart).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    // 正常 start 取 resetToken，再让 resetToken key 过期
    await verifyCodeService().setVerifyCodeForAuthUserCache(
      resetFixture.userId,
      resetEmail,
      333333,
      300,
      'password-reset',
    )
    const newPassword = `Reset-${randomUUID().slice(0, 12)}#92`
    const appName = app.get(ConfigService).get<string>('app.name')!
    const { clientRegistrationState, registrationRequest: resetStartRequest } =
      opaque.client.startRegistration({ password: newPassword })
    const startRes = await apiA.anon(
      'POST',
      apiA.apiPath('/auth/opaque/user/password/forget/start'),
      {
        type: 'email',
        identifier: resetEmail,
        verifyCode: '333333',
        start: resetStartRequest,
      },
    )
    expectOk(startRes, 'password forget start')
    const startData = bodyOf<{
      start: string
      resetToken: string
      userName: string
    }>(startRes).data
    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse: startData.start,
      password: newPassword,
      identifiers: { client: startData.userName, server: appName },
    })

    const identityBefore: Array<{ value: string; value_hash: string }> = await pg().query(
      `SELECT value, value_hash FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [resetFixture.userId],
    )
    expect(identityBefore).toHaveLength(1)

    const resetTokenKey = `${WalnutAdminConstAppCacheKeys.AUTH_PASSWORD_RESET}:${createHash('sha256').update(startData.resetToken).digest('hex')}`
    expect(await apiA.hasWalnutCacheKey(resetTokenKey)).toBe(true)
    await redis.pExpire(walnutCacheKey(resetTokenKey), 1)
    const tokenDeadline = Date.now() + 2000
    while (Date.now() < tokenDeadline && (await redis.exists(walnutCacheKey(resetTokenKey))) > 0) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(await apiA.hasWalnutCacheKey(resetTokenKey)).toBe(false)

    const finishExpired = await apiA.anon(
      'POST',
      apiA.apiPath('/auth/opaque/user/password/forget/finish'),
      { resetToken: startData.resetToken, finish: registrationRecord },
    )
    expect(bodyOf(finishExpired).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    const finishReplay = await apiA.anon(
      'POST',
      apiA.apiPath('/auth/opaque/user/password/forget/finish'),
      { resetToken: startData.resetToken, finish: registrationRecord },
    )
    expect(bodyOf(finishReplay).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )

    const identityAfter: Array<{ value: string; value_hash: string }> = await pg().query(
      `SELECT value, value_hash FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [resetFixture.userId],
    )
    expect(identityAfter[0]).toEqual(identityBefore[0])
  })

  it('两设备并发 refresh 各自成功；一端被踢后并发 refresh 只 40102 / 20000', async () => {
    await allowMultiDeviceAdminWeb()
    await loginClient(apiA, raceFixture, 'admin-web')
    await loginClient(apiB, raceFixture, 'admin-web')

    const [ra, rb] = await Promise.all([
      apiA.root('POST', apiA.apiPath('/auth/refresh')),
      apiB.root('POST', apiB.apiPath('/auth/refresh')),
    ])
    expectOk(ra, 'concurrent refresh device A')
    expectOk(rb, 'concurrent refresh device B')
    const activeA = (await activeRows(raceFixture.userId, apiA.deviceId, 'admin-web')).filter(
      (r) => !r.revoked,
    )
    const activeB = (await activeRows(raceFixture.userId, apiB.deviceId, 'admin-web')).filter(
      (r) => !r.revoked,
    )
    expect(activeA).toHaveLength(1)
    expect(activeB).toHaveLength(1)
    expect(activeA[0]?.jti).not.toBe(activeB[0]?.jti)

    // B 踢掉 A 当前会话
    const sidA = String(decodeJwtPayload(apiA.getAuth()!.accessToken).sid)
    expectOk(
      await apiB.root('DELETE', apiB.apiPath(`/auth/sessions/${encodeURIComponent(sidA)}`)),
      'kick device A session',
    )

    const [ra2, rb2] = await Promise.all([
      apiA.root('POST', apiA.apiPath('/auth/refresh')),
      apiB.root('POST', apiB.apiPath('/auth/refresh')),
    ])
    expect(bodyOf(ra2).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    )
    expectOk(rb2, 'device B refresh still works')
    expect(
      (await activeRows(raceFixture.userId, apiA.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(0)
    expect(
      (await activeRows(raceFixture.userId, apiB.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)

    // A 旧 AT 40101；B 旧 AT 仍有效
    expect(bodyOf(await apiA.root('GET', apiA.apiPath('/auth/permissions'))).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
    expectOk(await apiB.root('GET', apiB.apiPath('/auth/permissions')), 'device B AT still valid')
  })

  it('并发 refresh vs revoke-all（keepCurrent）：被踢端会话最终不可续期，当前端保持存活', async () => {
    await allowMultiDeviceAdminWeb()
    // 多轮重复触发竞态窗口（每轮独立账号，避免重复登录触发限流）。
    // 修复前只要撞上一次 UPDATE 快照窗口，A 就会残留 1 条现役 RT 行。
    for (const fixture of raceRoundFixtures.slice(0, 3)) {
      await loginClient(apiA, fixture, 'admin-web')
      await loginClient(apiB, fixture, 'admin-web')
      const activeBeforeA = (await activeRows(fixture.userId, apiA.deviceId, 'admin-web')).filter(
        (r) => !r.revoked,
      )
      expect(activeBeforeA).toHaveLength(1)

      const [refreshRes, revokeRes] = await Promise.all([
        apiA.root('POST', apiA.apiPath('/auth/refresh')),
        apiB.root('POST', apiB.apiPath('/auth/sessions/revoke-all'), { keepCurrent: true }),
      ])
      const refreshCode = bodyOf(refreshRes).code
      expect(revokeRes.status).toBe(200)
      expectOk(revokeRes, 'revoke-all keepCurrent concurrent')
      expect([
        WalnutAdminConstAppResponseCode.SUCCESS,
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
      ]).toContain(refreshCode)

      // 当前端 B 必须存活；被踢端 A 不允许残留现役 RT（含并发轮换出的新行）
      expect(
        (await activeRows(fixture.userId, apiB.deviceId, 'admin-web')).filter((r) => !r.revoked),
      ).toHaveLength(1)
      expect(
        (await activeRows(fixture.userId, apiA.deviceId, 'admin-web')).filter((r) => !r.revoked),
      ).toHaveLength(0)
    }
  })

  it('并发 refresh vs 按 sid 踢：被踢端最终零现役行，当前端不受影响', async () => {
    await allowMultiDeviceAdminWeb()
    const fixture = raceRoundFixtures[3]!
    await loginClient(apiA, fixture, 'admin-web')
    await loginClient(apiB, fixture, 'admin-web')

    const sidA = String(decodeJwtPayload(apiA.getAuth()!.accessToken).sid)
    const [refreshRes, kickRes] = await Promise.all([
      apiA.root('POST', apiA.apiPath('/auth/refresh')),
      apiB.root('DELETE', apiB.apiPath(`/auth/sessions/${encodeURIComponent(sidA)}`)),
    ])
    expect(kickRes.status).toBe(200)
    expectOk(kickRes, 'revoke session by sid concurrent')
    expect([
      WalnutAdminConstAppResponseCode.SUCCESS,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    ]).toContain(bodyOf(refreshRes).code)

    expect(
      (await activeRows(fixture.userId, apiB.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)
    expect(
      (await activeRows(fixture.userId, apiA.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(0)
  })

  it('并发 refresh during 角色停用：受控码、RT 单活行不丢，恢复角色后可继续刷新', async () => {
    await loginClient(apiA, actorFixture, 'admin-web')
    await loginRoot(extraRootFixtures[3])

    const [refreshRes, disableRes] = await Promise.all([
      apiA.root('POST', apiA.apiPath('/auth/refresh')),
      rootClient.root('PUT', rootClient.apiPath(`/system/role/${actorRoleId}`), {
        status: false,
      }),
    ])
    const refreshCode = bodyOf(refreshRes).code
    expect(disableRes.status).toBe(200)
    expectOk(disableRes, 'disable role concurrent')
    expect([
      WalnutAdminConstAppResponseCode.SUCCESS,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    ]).toContain(refreshCode)

    expect(
      (await activeRows(actorFixture.userId, apiA.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)

    // 停用期间刷新 → 40104；恢复后刷新 → 20000
    const blocked = await apiA.root('POST', apiA.apiPath('/auth/refresh'))
    expect(bodyOf(blocked).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED)
    expectOk(
      await rootClient.root('PUT', rootClient.apiPath(`/system/role/${actorRoleId}`), {
        status: true,
      }),
      're-enable role',
    )
    const afterRefresh = await apiA.root('POST', apiA.apiPath('/auth/refresh'))
    expectOk(afterRefresh, 'refresh works after role re-enable')
  })

  it('并发 refresh during 用户停用：受控码、RT 单活行不丢，恢复用户后可继续刷新', async () => {
    await loginClient(apiA, actorFixture, 'admin-web')
    await loginRoot(extraRootFixtures[2])

    const [refreshRes, disableRes] = await Promise.all([
      apiA.root('POST', apiA.apiPath('/auth/refresh')),
      rootClient.root('PUT', rootClient.apiPath(`/system/user/${actorFixture.userId}`), {
        status: false,
      }),
    ])
    const refreshCode = bodyOf(refreshRes).code
    expect(disableRes.status).toBe(200)
    expectOk(disableRes, 'disable user concurrent')
    expect([
      WalnutAdminConstAppResponseCode.SUCCESS,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    ]).toContain(refreshCode)

    expect(
      (await activeRows(actorFixture.userId, apiA.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)

    const blocked = await apiA.root('POST', apiA.apiPath('/auth/refresh'))
    expect(bodyOf(blocked).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED)
    expectOk(
      await rootClient.root('PUT', rootClient.apiPath(`/system/user/${actorFixture.userId}`), {
        status: true,
      }),
      're-enable user',
    )
    const afterRefresh = await apiA.root('POST', apiA.apiPath('/auth/refresh'))
    expectOk(afterRefresh, 'refresh works after user re-enable')
  })

  it('并发 refresh during 端策略停用：受控码、RT 单活行不丢，恢复策略后可继续刷新', async () => {
    await loginClient(apiA, actorFixture, 'admin-desktop')
    await loginRoot(extraRootFixtures[1])

    const readPolicy = await rootClient.root(
      'GET',
      rootClient.apiPath('/system/auth/policy/admin-desktop'),
    )
    expectOk(readPolicy, 'read admin-desktop policy')
    const version = bodyOf<{ version: number }>(readPolicy).data.version

    const [refreshRes, disableRes] = await Promise.all([
      apiA.root('POST', apiA.apiPath('/auth/refresh'), undefined, {
        'x-client-type': 'admin-desktop',
      }),
      rootClient.root('PATCH', rootClient.apiPath('/system/auth/policy/admin-desktop/status'), {
        status: false,
        expectedVersion: version,
        reason: `race disable ${seed8}`,
      }),
    ])
    const refreshCode = bodyOf(refreshRes).code
    expect(disableRes.status).toBe(200)
    expectOk(disableRes, 'disable desktop policy concurrent')
    expect([
      WalnutAdminConstAppResponseCode.SUCCESS,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    ]).toContain(refreshCode)
    const disabledVersion = bodyOf<{ version: number }>(disableRes).data.version

    expect(
      (await activeRows(actorFixture.userId, apiA.deviceId, 'admin-desktop')).filter(
        (r) => !r.revoked,
      ),
    ).toHaveLength(1)

    const blocked = await apiA.root('POST', apiA.apiPath('/auth/refresh'), undefined, {
      'x-client-type': 'admin-desktop',
    })
    expect(bodyOf(blocked).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    )

    expectOk(
      await rootClient.root(
        'PATCH',
        rootClient.apiPath('/system/auth/policy/admin-desktop/status'),
        {
          status: true,
          expectedVersion: disabledVersion,
          reason: `race enable ${seed8}`,
        },
      ),
      're-enable desktop policy',
    )
    const afterRefresh = await apiA.root('POST', apiA.apiPath('/auth/refresh'), undefined, {
      'x-client-type': 'admin-desktop',
    })
    expectOk(afterRefresh, 'refresh works after policy re-enable')
  })

  it('并发 switchRole + switchRoleMode：无 5xx、至少一路成功，旧 AT 40120，刷新后角色/模式与库一致', async () => {
    const roleA = await createRole(`it-races-switch-a-${seed8}`, [menuSettingReadId])
    const roleB = await createRole(`it-races-switch-b-${seed8}`, [menuLoggerListId])
    const switchUser = await createUser('races-switch')
    await setUserAccess(switchUser.userId, [roleA, roleB], {
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRoleId: roleA,
    })
    await loginClient(apiA, switchUser, 'admin-web')

    const [switchRoleRes, switchModeRes] = await Promise.all([
      apiA.root('PATCH', apiA.apiPath(`/system/user/me/role/switch/${roleB}`)),
      apiA.root('PATCH', apiA.apiPath('/system/user/me/roleMode/switch/combinable')),
    ])
    const roleCode = bodyOf(switchRoleRes).code
    const modeCode = bodyOf(switchModeRes).code
    expect(roleCode).toBeLessThan(50000)
    expect(modeCode).toBeLessThan(50000)
    // switchRoleMode 可能先写成 combinable；switchRole 在 COMBINE 下按 SWITCH-only 准入返回 40000，
    // 这是合法竞态结果而非 5xx；两路至少一路成功。
    const switchAllowed = [
      WalnutAdminConstAppResponseCode.SUCCESS,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
      WalnutAdminConstAppResponseCode.BAD_REQUEST,
    ]
    expect(switchAllowed).toContain(roleCode)
    expect(switchAllowed).toContain(modeCode)
    expect([roleCode, modeCode]).toContain(WalnutAdminConstAppResponseCode.SUCCESS)

    const rowRows: Array<{ role_mode: string; current_role_id: string | null }> = await pg().query(
      'SELECT role_mode, current_role_id FROM sys_user WHERE id = $1',
      [switchUser.userId],
    )
    const row = rowRows[0]!
    if (roleCode === WalnutAdminConstAppResponseCode.SUCCESS) {
      expect(row.current_role_id).toBe(roleB)
    } else {
      expect(row.current_role_id).toBe(roleA)
    }
    if (modeCode === WalnutAdminConstAppResponseCode.SUCCESS) {
      expect(row.role_mode).toBe(WalnutAdminConstRoleMode.COMBINE)
    } else {
      expect(row.role_mode).toBe(WalnutAdminConstRoleMode.SWITCH)
    }

    // 至少一次写入 bump 了授权版本 → 旧 AT 40120
    const stale = await apiA.root('GET', apiA.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    )

    const refreshed = await apiA.root('POST', apiA.apiPath('/auth/refresh'))
    expectOk(refreshed, 'refresh after concurrent switches')
    const accessToken = bodyOf<{ accessToken: string }>(refreshed).data.accessToken
    apiA.setAuth({ ...apiA.getAuth()!, accessToken })
    const payload = decodeJwtPayload(accessToken) as {
      roleMode: string
      currentRole: string | null
    }
    expect(payload.roleMode).toBe(row.role_mode)
    expect(payload.currentRole).toBe(row.current_role_id)
    expectOk(
      await apiA.root('GET', apiA.apiPath('/auth/permissions')),
      'permissions after concurrent switches',
    )
  })

  it('并发角色菜单更新：两路都成功且最终菜单恰为其中一组（不得并集成混合集合）', async () => {
    await loginClient(apiA, updateRoleFixture, 'admin-web')
    await loginRoot(extraRootFixtures[0])

    const [u1, u2] = await Promise.all([
      rootClient.root('PUT', rootClient.apiPath(`/system/role/${updateRoleId}`), {
        menus: [menuSettingReadId],
      }),
      rootClient.root('PUT', rootClient.apiPath(`/system/role/${updateRoleId}`), {
        menus: [menuLoggerListId],
      }),
    ])
    expect(bodyOf(u1).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(bodyOf(u2).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)

    const menuRows: Array<{ menu_id: string }> = await pg().query(
      'SELECT menu_id FROM sys_role_menu WHERE role_id = $1',
      [updateRoleId],
    )
    const finalMenuIds = menuRows.map((r) => r.menu_id).sort()
    expect([[menuSettingReadId].sort(), [menuLoggerListId].sort()]).toContainEqual(finalMenuIds)

    const stale = await apiA.root('GET', apiA.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    )
    const refreshed = await apiA.root('POST', apiA.apiPath('/auth/refresh'))
    expectOk(refreshed, 'refresh after concurrent role menu update')
    const accessToken = bodyOf<{ accessToken: string }>(refreshed).data.accessToken
    apiA.setAuth({ ...apiA.getAuth()!, accessToken })
    const permsRes = await apiA.root('GET', apiA.apiPath('/auth/permissions'))
    expectOk(permsRes, 'permissions after concurrent role menu update')
    const permissions = bodyOf<{ permissionStrings: string[] }>(permsRes).data.permissionStrings
    if (finalMenuIds[0] === menuSettingReadId) {
      expect(permissions).toContain(AppPermissions.SETTING.READ)
      expect(permissions).not.toContain(AppPermissions.LOGGER.LIST)
    } else {
      expect(permissions).toContain(AppPermissions.LOGGER.LIST)
      expect(permissions).not.toContain(AppPermissions.SETTING.READ)
    }
  })
})
