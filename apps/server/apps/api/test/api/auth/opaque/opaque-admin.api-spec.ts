import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../../helpers/api-client'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import type { SeedPermissionChainFixture } from '../../helpers/seed-permissions'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import * as opaque from '@serenity-kit/opaque'
import { AuthClientPolicyService } from '@walnut-server/auth'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import {
  attemptHttpOpaqueLogin,
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../../helpers/auth-login'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'
import { cleanupPermissionChainSeed, seedPermissionChainUser } from '../../helpers/seed-permissions'

/**
 * D 段：`auth/opaque` 管理端 + me 通道改密（真实 opaque 客户端两步，真实 HTTP 全链）：
 * me 通道 `change-password/{start,finish}`：自改密闭环 —— start 拿服务端 registrationResponse → 客户端 finishRegistration 出新 record → finish 落库（identity value/valueHash 整体替换）+ 触发 security-policy 全设备 RT 吊销（updatePass）；旧密码登录链 finishLogin 失败、新密码登录成功；
 * 管理端 `admin/password/update/{start,finish}`：root 给目标用户改密（同一 opaque 客户端两步，body 只带目标 userId），target 旧会话全吊销；
 * 管理端 `admin/password/clear`：删 password identity（幂等：无行再删仍 20000 true，C 段 user spec 已钉语义）—— 清掉后 login/start 直接 InvalidCredential（40103，password identity 缺失分支）。
 * 定位键差异钉现状：me 通道从 token 取 userName；管理端按 user 主键 id（uuid）定位（B7a 定稿，PG 侧唯一标识是 id）。
 */

/** opaque 客户端 login/start 的首步状态（类型从同库 startLogin 返回值推导，避免碰包内导出面） */
type OpaqueClientLoginState = ReturnType<typeof opaque.client.startLogin>['clientLoginState']

interface LoginStartResult {
  clientLoginState: OpaqueClientLoginState
  loginResponse: string
}

/** 独立 HTTP opaque 登录（返回首步状态供调用方判定 finishLogin 成败） */
async function startHttpLogin(
  api: WalnutApiClient,
  userName: string,
  password: string,
): Promise<LoginStartResult | null> {
  const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password })
  const startRes = await api.anon('POST', api.apiPath('/auth/opaque/user/login/start'), {
    userName,
    start: startLoginRequest,
  })
  if (bodyOf(startRes).code !== 20000) {
    throw new Error(`[opaque-admin] login/start failed: ${JSON.stringify(bodyOf(startRes))}`)
  }
  return { clientLoginState, loginResponse: bodyOf<string>(startRes).data }
}

/** 完成登录（consume finishLogin 结果）—— 密码不对时 opaque 客户端返回 null */
function finishClientLogin(
  app: NestExpressApplication,
  login: LoginStartResult,
  userName: string,
  password: string,
): string | null {
  const appName = app.get(ConfigService).get<string>('app.name')!
  const result = opaque.client.finishLogin({
    clientLoginState: login.clientLoginState,
    loginResponse: login.loginResponse,
    password,
    identifiers: { client: userName, server: appName },
  })
  return result === null || result === undefined ? null : result.finishLoginRequest
}

/**
 * 走真实 HTTP 取得一次性再认证 ticket（OPAQUE 旧口令交换，scope=reauth）。
 *
 * register / change-password 的 start 与 finish 都要求同一枚 ticket；本 helper 让
 * 用例按真实客户端路径取票，而不是直接写 Redis 键。
 */
async function obtainReauthToken(
  app: NestExpressApplication,
  client: WalnutApiClient,
  userName: string,
  password: string,
): Promise<string> {
  const appName = app.get(ConfigService).get<string>('app.name')!
  const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password })

  const startRes = await client.root('POST', client.apiPath('/auth/opaque/user/reauth/start'), {
    start: startLoginRequest,
  })
  expectOk(startRes, 'reauth start')

  const loginResponse = bodyOf<string>(startRes).data
  const result = opaque.client.finishLogin({
    clientLoginState,
    loginResponse,
    password,
    identifiers: { client: userName, server: appName },
  })

  if (result === null || result === undefined) {
    throw new Error('[opaque-admin] reauth finishLogin returned null')
  }

  const finishRes = await client.root('POST', client.apiPath('/auth/opaque/user/reauth/finish'), {
    finish: result.finishLoginRequest,
  })
  expectOk(finishRes, 'reauth finish')

  return bodyOf<{ reauthToken: string }>(finishRes).data.reauthToken
}

describe('D 段：opaque me 通道改密 + admin 管理端 password update/clear（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  /** 目标用户（管理端操作对象）+ 自有客户端（me 通道改密载体） */
  let apiTarget: WalnutApiClient
  /** 目标用户的第二设备（改密后旧 AT 在**另一台设备**上也必须立即 40101） */
  let apiTarget2: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null
  // 目标用户是**普通用户**：R1 2B 后 root 操作受保护目标要求 step-up，本 spec 钉的是
  // opaque admin 改密 / 清密本身；step-up 矩阵在 admin-target-protection.api-spec.ts。
  let fixtureTarget: SeedPermissionChainFixture | null = null
  /** 主 fixture 的登录令牌（后续用例会 setAuth(null) 发匿名请求，register 用例需恢复） */
  let mainTokens: WalnutAuthTokens | null = null
  /** 目标用户第二设备的令牌（sessionId 断言用；改密后不再有效） */
  let targetTokens2: WalnutAuthTokens | null = null
  /** 目标用户首台设备的令牌（beforeEach 恢复登录态，防失败用例把 null 泄漏到下一例） */
  let targetTokens: WalnutAuthTokens | null = null

  const seed8 = randomUUID().slice(0, 8)
  /** 目标用户当前密码（me →；admin 改 →） */
  let targetPassword = ''

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    apiTarget = await WalnutApiClient.create(app)

    // 默认 on_new_login=replace：本 spec 的 fixtureTarget 会在 apiTarget / apiTarget2 两台
    // 设备同时登录（全设备 RT 吊销标本）→ 显式 allow 让同端多设备并存；afterAll 恢复基线。
    await api.pgDataSource.query(
      `UPDATE auth_client_policy SET on_new_login = 'allow', max_sessions = 5, updated_at = now()
        WHERE realm = 'admin' AND client_type = 'admin-web'`,
    )
    app.get(AuthClientPolicyService).invalidate('admin', 'admin-web')

    fixture = await registerRootUserFixture(app, api.pgDataSource, `opaque-admin-${seed8}`)
    fixtureTarget = await seedPermissionChainUser(app, api.pgDataSource, {
      userNamePrefix: `opaque-target-${seed8}`,
      // me 通道改密是双 realm 认证自助、不挂权限点；管理端两个端点由 root 短路，不由目标权限决定
      grantedPermissions: [],
      deniedPermissions: [],
    })
    targetPassword = fixtureTarget.password

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    mainTokens = tokens
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)

    // 目标用户走真实 HTTP 登录（自有设备 + RT 行，后续吊销断言的标本）
    const tokensTarget = await performHttpOpaqueLogin(apiTarget, app, fixtureTarget)
    targetTokens = tokensTarget
    apiTarget.setAuth(tokensTarget)
    await apiTarget.seedMfaVerifiedCache(fixtureTarget.userId)
    // Round8：改密 finish 仅在账号**无可用 step-up 方式**时接受同一请求的 reauth ticket 等值。
    // 目标用户是 OTP-only（seedPermissionChainUser 只建 login 身份，不挂 security 锚点）——
    // 若等价链路失效，finish 会以 40000 暴露；有 security 身份时仍走 40119。

    // 第二设备（全设备语义验证）
    apiTarget2 = await WalnutApiClient.create(app)
    targetTokens2 = await performHttpOpaqueLogin(apiTarget2, app, fixtureTarget)
    apiTarget2.setAuth(targetTokens2)
    await apiTarget2.seedMfaVerifiedCache(fixtureTarget.userId)
  })

  /**
   * 登录限流计数在共享 Redis（本 run 前缀 `:THROTTLE:*`）。本 spec 会多次用同一目标用户
   * 走 login/start，4/60s（finish）与 10/60s（start）在 60s 窗口内会跨用例累计 —— 每个
   * 用例前清空限流键，并把两个客户端恢复到 beforeAll 的登录态，避免失败用例的
   * `setAuth(null)` 泄漏到下一例（级联 40112）。限流行为本身由 throttle 专项 spec 覆盖。
   */
  beforeEach(async () => {
    await clearThrottlerState(app)

    if (mainTokens !== null) api.setAuth(mainTokens)
    if (targetTokens !== null) apiTarget.setAuth(targetTokens)
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null && fixtureTarget !== null) {
      await api.pgDataSource.query(
        `UPDATE auth_client_policy SET on_new_login = NULL, max_sessions = NULL, updated_at = now()
          WHERE realm = 'admin' AND client_type = 'admin-web'`,
      )
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      const deviceIds = [api.deviceId, apiTarget?.deviceId, apiTarget2?.deviceId].filter(
        (id): id is string => typeof id === 'string' && id !== '',
      )
      // 普通目标：user + 角色/菜单 + device + 缓存一并收口
      await cleanupPermissionChainSeed(api, [fixtureTarget], deviceIds)
      await api.cleanupWalnutCacheKeys(seed8, fixture.userId)
    }
    await app.close()
  })

  async function readPasswordIdentity(
    userId: string,
  ): Promise<{ value: string; value_hash: string } | null> {
    const rows: Array<{ value: string; value_hash: string }> = await api.pgDataSource.query(
      'SELECT value, value_hash FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [userId, 'password', 'login'],
    )
    return rows[0] ?? null
  }

  it('change-password/start 无再认证 ticket → 40099；伪票 → 40103（不产生口令材料）', async () => {
    const noTicket = await apiTarget.root(
      'POST',
      apiTarget.apiPath('/auth/opaque/user/change-password/start'),
      { start: 'garbage' },
    )
    expect(bodyOf(noTicket).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)

    const forgedTicket = await apiTarget.root(
      'POST',
      apiTarget.apiPath('/auth/opaque/user/change-password/start'),
      { start: 'garbage', reauthToken: '0'.repeat(64) },
    )
    expect(bodyOf(forgedTicket).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
  })

  it('me 通道 change-password：start → finish（真实 opaque 两步）→ identity 替换 + 全设备 RT/会话/缓存清（updatePass）', async () => {
    const identityBefore = await readPasswordIdentity(fixtureTarget!.userId)
    expect(identityBefore).not.toBeNull()
    // OTP-only：目标用户无 security 身份 → step-up 无可用方式；由同一请求的 reauth ticket 等值放行。
    // （若有 security 身份，本用例的 finish 会先收到 40119 而不是 20000。）
    expect(
      await api.pgDataSource.query(
        `SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND purpose = 'security'`,
        [fixtureTarget!.userId],
      ),
    ).toEqual([{ c: 0 }])

    const device1Sid = app
      .get(JwtService)
      .decode<{ sid: string }>(apiTarget.getAuth()!.accessToken).sid
    const device2Sid = app.get(JwtService).decode<{ sid: string }>(targetTokens2!.accessToken).sid

    // 收口：设备维度权限缓存已无读写路径；security-policy 的权限面失效靠
    // `bumpVersion`（旧 `AUTH:USER:AUTHZ:<userId>:<av>` 不可达）+ pattern 卫生清理。
    // 本用例只核对会话键 / MFA verified 的即时清除（单测另覆盖快照清理）。
    const cacheKeysOf = (deviceId: string, sid: string) => ({
      session: `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${fixtureTarget!.userId}:${deviceId}:${sid}`,
      mfa: `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${fixtureTarget!.userId}:${deviceId}:${sid}`,
    })
    const device1Keys = cacheKeysOf(apiTarget.deviceId, device1Sid)
    const device2Keys = cacheKeysOf(apiTarget2.deviceId, device2Sid)
    expect(await apiTarget.hasWalnutCacheKey(device1Keys.session)).toBe(true)
    expect(await apiTarget.hasWalnutCacheKey(device1Keys.mfa)).toBe(true)
    expect(await apiTarget2.hasWalnutCacheKey(device2Keys.session)).toBe(true)
    expect(await apiTarget2.hasWalnutCacheKey(device2Keys.mfa)).toBe(true)

    // 前置：先用当前口令取得一次性再认证 ticket（真实 OPAQUE 交换）
    const reauthToken = await obtainReauthToken(
      app,
      apiTarget,
      fixtureTarget!.userName,
      targetPassword,
    )

    // step 1 —— 客户端为新密码起注册流，服务端出 registrationResponse
    const newPassword = `New-${randomUUID().slice(0, 12)}#73`
    const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
      password: newPassword,
    })
    const startRes = await apiTarget.root(
      'POST',
      apiTarget.apiPath('/auth/opaque/user/change-password/start'),
      {
        start: registrationRequest,
        reauthToken,
      },
    )
    expectOk(startRes, 'change-password start')
    const registrationResponse = bodyOf<string>(startRes).data

    // step 2 —— 客户端 finalize 出 record，服务端落 identity + 吊销全设备 RT
    const appName = app.get(ConfigService).get<string>('app.name')!
    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse,
      password: newPassword,
      identifiers: { client: fixtureTarget!.userName, server: appName },
    })
    const finishRes = await apiTarget.root(
      'POST',
      apiTarget.apiPath('/auth/opaque/user/change-password/finish'),
      {
        finish: registrationRecord,
        reauthToken,
      },
    )
    expectOk(finishRes, 'change-password finish')
    expect(bodyOf<boolean>(finishRes).data).toBe(true)

    // identity 被替换（value/valueHash 都是 opaque record，逐字节变化）
    const identityAfter = await readPasswordIdentity(fixtureTarget!.userId)
    expect(identityAfter!.value).not.toBe(identityBefore!.value)
    expect(identityAfter!.value_hash).not.toBe(identityBefore!.value_hash)

    // security-policy：目标用户全设备 RT 吊销（revokeReason=updatePass）
    const rtRows: Array<{ revoked: boolean; revoke_reason: string | null }> =
      await api.pgDataSource.query(
        'SELECT revoked, revoke_reason FROM auth_refresh_token WHERE user_id = $1',
        [fixtureTarget!.userId],
      )
    expect(rtRows.length).toBeGreaterThanOrEqual(2)
    for (const row of rtRows) {
      expect(row.revoked).toBe(true)
      expect(row.revoke_reason).toBe('updatePass')
    }

    // 改密是全设备下线 —— 旧 AT 在**第二台设备**上也立即 40101（会话键已清），
    // 发起改密的设备同样失效。
    const staleSecond = await apiTarget2.root('GET', apiTarget2.apiPath('/auth/permissions'))
    expect(bodyOf(staleSecond).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
    const staleFirst = await apiTarget.root('GET', apiTarget.apiPath('/auth/permissions'))
    expect(bodyOf(staleFirst).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )

    // 两键全清（session / MFA verified，按设备逐个核对）
    expect(await apiTarget.hasWalnutCacheKey(device1Keys.session)).toBe(false)
    expect(await apiTarget.hasWalnutCacheKey(device1Keys.mfa)).toBe(false)
    expect(await apiTarget2.hasWalnutCacheKey(device2Keys.session)).toBe(false)
    expect(await apiTarget2.hasWalnutCacheKey(device2Keys.mfa)).toBe(false)

    targetPassword = newPassword
  })

  it('改密后：旧密码登录链 finishLogin 失败（opaque 客户端拒绝），新密码登录成功', async () => {
    const oldPassword = fixtureTarget!.password

    // login/start 是 JwtFree + Sign 生效：客户端挂着登录态会签双因子被 40112 拦 —— 先清
    apiTarget.setAuth(null)

    // 旧密码：server startLogin 正常（opaque 协议第一步与密码无关），客户端 finishLogin 校验失败
    // （start/finish 都走目标用户客户端 —— 服务端 opaque state 缓存按 userName+deviceId 键控）
    const oldLogin = await startHttpLogin(apiTarget, fixtureTarget!.userName, oldPassword)
    expect(oldLogin).not.toBeNull()
    expect(finishClientLogin(app, oldLogin!, fixtureTarget!.userName, oldPassword)).toBeNull()

    // 新密码：客户端 finish 通过 → login/finish 换发令牌
    const newLogin = await startHttpLogin(apiTarget, fixtureTarget!.userName, targetPassword)
    expect(newLogin).not.toBeNull()
    const finishRequest = finishClientLogin(app, newLogin!, fixtureTarget!.userName, targetPassword)
    expect(finishRequest).not.toBeNull()

    const finishRes = await apiTarget.anon(
      'POST',
      apiTarget.apiPath('/auth/opaque/user/login/finish'),
      {
        userName: fixtureTarget!.userName,
        finish: finishRequest,
      },
    )
    expectOk(finishRes, 'login with new password')
    expect(typeof bodyOf<{ accessToken: string }>(finishRes).data.accessToken).toBe('string')
  })

  it('admin password/update：root 给目标用户改密（按 id 定位）→ identity 再替换 + RT 再吊销', async () => {
    const identityBefore = await readPasswordIdentity(fixtureTarget!.userId)
    expect(identityBefore).not.toBeNull()

    const adminPassword = `Admin-${randomUUID().slice(0, 12)}#81`
    const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
      password: adminPassword,
    })
    const startRes = await api.root(
      'POST',
      api.apiPath('/auth/opaque/admin/password/update/start'),
      {
        id: fixtureTarget!.userId,
        start: registrationRequest,
      },
    )
    expectOk(startRes, 'admin password update start')
    const registrationResponse = bodyOf<string>(startRes).data

    const appName = app.get(ConfigService).get<string>('app.name')!
    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse,
      password: adminPassword,
      identifiers: { client: fixtureTarget!.userName, server: appName },
    })
    const finishRes = await api.root(
      'POST',
      api.apiPath('/auth/opaque/admin/password/update/finish'),
      {
        id: fixtureTarget!.userId,
        finish: registrationRecord,
      },
    )
    expectOk(finishRes, 'admin password update finish')
    expect(bodyOf<boolean>(finishRes).data).toBe(true)

    const identityAfter = await readPasswordIdentity(fixtureTarget!.userId)
    expect(identityAfter!.value).not.toBe(identityBefore!.value)

    const rtRows: Array<{ revoked: boolean; revoke_reason: string | null }> =
      await api.pgDataSource.query(
        'SELECT revoked, revoke_reason FROM auth_refresh_token WHERE user_id = $1',
        [fixtureTarget!.userId],
      )
    for (const row of rtRows) {
      expect(row.revoked).toBe(true)
    }

    // 管理端定位键错误路径：不存在的 userId → 40000
    const badStart = await api.root(
      'POST',
      api.apiPath('/auth/opaque/admin/password/update/start'),
      {
        id: randomUUID(),
        start: registrationRequest,
      },
    )
    expect(bodyOf(badStart).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    targetPassword = adminPassword
  })

  it('admin password/clear → password identity 删除；幂等（无行再删恒 true）；清后 login/start → 40103', async () => {
    const clearRes = await api.root('POST', api.apiPath('/auth/opaque/admin/password/clear'), {
      id: fixtureTarget!.userId,
    })
    expectOk(clearRes, 'admin password clear')
    expect(bodyOf<boolean>(clearRes).data).toBe(true)
    expect(await readPasswordIdentity(fixtureTarget!.userId)).toBeNull()

    // 幂等：identity 已不存在仍返回 true（C 段 user spec 同语义）
    const reclearRes = await api.root('POST', api.apiPath('/auth/opaque/admin/password/clear'), {
      id: fixtureTarget!.userId,
    })
    expectOk(reclearRes, 'admin password clear again')
    expect(bodyOf<boolean>(reclearRes).data).toBe(true)

    // password identity 缺失 → login/start 直接 InvalidCredential
    // （注意 anon() 单因子：主/目标客户端此时都还挂着登录态 —— 双因子签名会被 40112 拦）
    api.setAuth(null)
    const { startLoginRequest } = opaque.client.startLogin({ password: targetPassword })
    const startRes = await api.anon('POST', api.apiPath('/auth/opaque/user/login/start'), {
      userName: fixtureTarget!.userName,
      start: startLoginRequest,
    })
    expect(bodyOf(startRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
  })

  it('admin password/update：无口令用户（clear 后）可设初始口令 —— upsert 建行（修复静默 no-op）', async () => {
    // 前序 clear 用例末尾 setAuth(null)；恢复主 fixture 的登录态
    api.setAuth(mainTokens)
    expect(await readPasswordIdentity(fixtureTarget!.userId)).toBeNull()

    const initialPassword = `Init-${randomUUID().slice(0, 12)}#97`
    const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
      password: initialPassword,
    })
    const startRes = await api.root(
      'POST',
      api.apiPath('/auth/opaque/admin/password/update/start'),
      {
        id: fixtureTarget!.userId,
        start: registrationRequest,
      },
    )
    expectOk(startRes, 'admin password update start (no identity)')
    const registrationResponse = bodyOf<string>(startRes).data

    const appName = app.get(ConfigService).get<string>('app.name')!
    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse,
      password: initialPassword,
      identifiers: { client: fixtureTarget!.userName, server: appName },
    })
    const finishRes = await api.root(
      'POST',
      api.apiPath('/auth/opaque/admin/password/update/finish'),
      {
        id: fixtureTarget!.userId,
        finish: registrationRecord,
      },
    )
    expectOk(finishRes, 'admin password update finish (no identity)')
    expect(bodyOf<boolean>(finishRes).data).toBe(true)

    // 建行（不是无行可更的静默 no-op）：value 解密回本次 record、valueHash 是同口径盐化哈希
    const identity = await readPasswordIdentity(fixtureTarget!.userId)
    expect(identity).not.toBeNull()
    const identityShared = app.get(SysUserIdentitySharedService)
    expect(identityShared.decryptValue(identity!.value)).toBe(registrationRecord)
    expect(identity!.value_hash).toBe(identityShared.generateValueHash(registrationRecord))
    expect(
      await api.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
        [fixtureTarget!.userId, 'password', 'login'],
      ),
    ).toEqual([{ c: 1 }])

    // 初始口令立即可用：真实 opaque 登录链跑通
    apiTarget.setAuth(null)
    const loginAttempt = await attemptHttpOpaqueLogin(apiTarget, app, {
      userName: fixtureTarget!.userName,
      password: initialPassword,
      userId: fixtureTarget!.userId,
    })
    expect(loginAttempt.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(typeof loginAttempt.data?.accessToken).toBe('string')

    targetPassword = initialPassword
    // 恢复匿名态：后续 client-error 用例用 anon() 单因子签名，挂着 AT 会撞 40112
    api.setAuth(null)
  })

  it('login/client-error：上报恒 40103 InvalidCredential（E 段终审补漏）', async () => {
    // anon() 是单因子签名；beforeEach 会恢复登录态，这里必须先清，否则 40112
    api.setAuth(null)

    const res = await api.anon('POST', api.apiPath('/auth/opaque/user/login/client-error'), {
      userName: fixtureTarget!.userName,
      clientError: 'passwordError',
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)

    // clientError 枚举外 → 40099 校验拒绝
    const badRes = await api.anon('POST', api.apiPath('/auth/opaque/user/login/client-error'), {
      userName: fixtureTarget!.userName,
      clientError: 'not-a-real-error',
    })
    expect(bodyOf(badRes).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
  })

  it('register/{start,finish} 为已登录补挂口令，且必须带再认证证明（无票/伪票拒绝）；匿名仍 40101', async () => {
    // 前序用例做过 setAuth(null)（匿名负路径）—— 恢复主 fixture 的登录态（会话未撤销）
    api.setAuth(mainTokens)

    const identityBefore = await readPasswordIdentity(fixture!.userId)
    expect(identityBefore).not.toBeNull()

    const appName = app.get(ConfigService).get<string>('app.name')!

    // 负路径：无 ticket → DTO 校验 40099；伪造 ticket → 40103（不生成口令材料）
    const noTicket = await api.root('POST', api.apiPath('/auth/opaque/user/register/start'), {
      start: 'garbage',
    })
    expect(bodyOf(noTicket).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)

    const forgedTicket = await api.root('POST', api.apiPath('/auth/opaque/user/register/start'), {
      start: 'garbage',
      reauthToken: '0'.repeat(64),
    })
    expect(bodyOf(forgedTicket).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )

    async function registerPassword(newPassword: string, currentPassword: string): Promise<string> {
      // 先证明持有当前口令 → 一次性 ticket（start 验、finish 消费）
      const reauthToken = await obtainReauthToken(app, api, fixture!.userName, currentPassword)

      const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
        password: newPassword,
      })
      const startRes = await api.root('POST', api.apiPath('/auth/opaque/user/register/start'), {
        start: registrationRequest,
        reauthToken,
      })
      expectOk(startRes, 'register start (logged-in + re-auth)')
      const registrationResponse = bodyOf<string>(startRes).data

      const { registrationRecord } = opaque.client.finishRegistration({
        clientRegistrationState,
        registrationResponse,
        password: newPassword,
        identifiers: { client: fixture!.userName, server: appName },
      })
      const finishRes = await api.root('POST', api.apiPath('/auth/opaque/user/register/finish'), {
        finish: registrationRecord,
        reauthToken,
      })
      expectOk(finishRes, 'register finish (logged-in + re-auth)')
      expect(bodyOf<boolean>(finishRes).data).toBe(true)

      // register 与 change-password 同语义 —— 全端下线（旧 AT 立即 40101）
      const stale = await api.root('GET', api.apiPath('/auth/permissions'))
      expect(bodyOf(stale).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
      )

      // 用新口令重新登录，后续补挂继续走真实登录链。
      // 全端下线后旧 AT/sessionKey 已失效 —— 必须先清本地认证态，否则 anon() 会按
      // 双因子（旧 sessionKey）签名而被 SignGuard 40112 拒绝。
      api.setAuth(null)
      const relogin = await performHttpOpaqueLogin(api, app, {
        userName: fixture!.userName,
        password: newPassword,
        userId: fixture!.userId,
      })
      api.setAuth(relogin)
      // security-policy 全端下线会清 MFA verified 缓存 —— 重新种回，后续再有认证依赖它
      await api.seedMfaVerifiedCache(fixture!.userId)

      return registrationRecord
    }

    // 首次补挂：identity 换成本次 record（①：value 是密文、valueHash 是盐化哈希）
    const firstPassword = `Reg-${randomUUID().slice(0, 12)}#55`
    const firstRecord = await registerPassword(firstPassword, fixture!.password)
    const identityShared = app.get(SysUserIdentitySharedService)
    const identityAfterFirst = await readPasswordIdentity(fixture!.userId)
    expect(identityAfterFirst!.value).not.toBe(firstRecord)
    expect(identityShared.decryptValue(identityAfterFirst!.value)).toBe(firstRecord)
    expect(identityAfterFirst!.value_hash).toBe(identityShared.generateValueHash(firstRecord))
    expect(identityAfterFirst!.value_hash).not.toBe(identityBefore!.value_hash)

    // 再次补挂：幂等路径 —— 仍 20000 true 且再替换（修复前恒 40001 DataExists）
    const secondRecord = await registerPassword(
      `Reg2-${randomUUID().slice(0, 12)}#66`,
      firstPassword,
    )
    const identityAfterSecond = await readPasswordIdentity(fixture!.userId)
    expect(identityAfterSecond!.value).not.toBe(secondRecord)
    expect(identityShared.decryptValue(identityAfterSecond!.value)).toBe(secondRecord)
    expect(identityAfterSecond!.value_hash).toBe(identityShared.generateValueHash(secondRecord))
    expect(
      await api.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
        [fixture!.userId, 'password', 'login'],
      ),
    ).toEqual([{ c: 1 }])

    // 匿名仍 40101（端点不再是 JwtFree； 语义保持）
    api.setAuth(null)
    const anonStart = await api.anon('POST', api.apiPath('/auth/opaque/user/register/start'), {
      start: 'garbage',
    })
    expect(bodyOf(anonStart).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
  })
})
