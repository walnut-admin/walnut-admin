import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { AppTechCacheAuthzService, AppTechCacheVerifyCodeService } from '@walnut-server/cache'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../../helpers/auth-login'
import { createApiApp } from '../../helpers/create-api-app'

/**
 * P1-9：忘记口令（OTP → OPAQUE 重置）真实 HTTP 全链。
 *
 * 判据链：
 * - 发送前注册校验：未知 identifier / 停用账号 → 20000 true 但**不发码**（不可枚举）；
 * - 错码 → 40000；对码 → start 返回 OPAQUE registrationResponse + resetToken + userName；
 * - finish 写新口令 + 全端下线（RT 全撤 / 旧 AT 40101 / authzVersion INCR）；
 * - 旧口令登录失败、新口令登录成功；resetToken 一次性（二次 finish 40103）。
 */

const RESET_PURPOSE = 'password-reset'

describe('P1-9：忘记口令 OTP → OPAQUE 重置（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let anonClient: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null
  let verifyCodeService: AppTechCacheVerifyCodeService
  let restoreSettings: (() => Promise<void>) | null = null

  const seed8 = randomUUID().slice(0, 8)
  const identifier = `forget-${seed8}@example.com`
  let oldTokens: Awaited<ReturnType<typeof performHttpOpaqueLogin>> | null = null

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    anonClient = await WalnutApiClient.create(app)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `forget-${seed8}`)

    // 已绑定且已验证的登录邮箱（重置目标）。createIdentity 默认 verified=false，
    // 这里直接置 true —— 与 OTP 登录成功后的服务端写腿同态。
    const identityShared = app.get(SysUserIdentitySharedService)
    await identityShared.createIdentity(fixture.userId, 'emailAddress', 'login', identifier)
    await api.pgDataSource.query(
      "UPDATE sys_user_identity SET verified = true, verified_at = now() WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'",
      [fixture.userId],
    )

    restoreSettings = await overrideAppSettings(app, {
      'app.auth.email': JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 1,
      }),
      'app.auth.opaque': JSON.stringify({
        authEnable: 1,
        register: 1,
        forget: 1,
        change: 1,
      }),
    })

    // 现役会话标本：重置后必须全部失效
    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    oldTokens = tokens
  })

  afterAll(async () => {
    if (restoreSettings !== null) await restoreSettings()

    if (fixture !== null) {
      await api.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
        fixture.userId,
      ])
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await api.pgDataSource.query('DELETE FROM sys_role WHERE id = $1', [fixture.roleId])
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        [api.deviceId, anonClient.deviceId],
      ])
      await api.cleanupWalnutCacheKeys(
        seed8,
        api.deviceId,
        anonClient.deviceId,
        fixture.userId,
        identifier,
      )
    }
    await app.close()
  })

  it('未知 identifier：send → 20000 true，但验证码缓存不落（不可枚举）', async () => {
    const unknown = `forget-unknown-${seed8}@example.com`

    const res = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/password/forget/send'),
      {
        type: 'email',
        identifier: unknown,
      },
    )
    expectOk(res, 'forget send unknown')
    expect(bodyOf<boolean>(res).data).toBe(true)

    expect(
      await verifyCodeService.getVerifyCodeForAuthUserCache(
        fixture!.userId,
        unknown,
        RESET_PURPOSE,
      ),
    ).toBeNull()
  })

  it('停用账号：send 静默 no-op；恢复后正常发码', async () => {
    await api.pgDataSource.query('UPDATE sys_user SET status = false WHERE id = $1', [
      fixture!.userId,
    ])

    const disabled = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/password/forget/send'),
      { type: 'email', identifier },
    )
    expectOk(disabled, 'forget send disabled user')
    expect(
      await verifyCodeService.getVerifyCodeForAuthUserCache(
        fixture!.userId,
        identifier,
        RESET_PURPOSE,
      ),
    ).toBeNull()

    await api.pgDataSource.query('UPDATE sys_user SET status = true WHERE id = $1', [
      fixture!.userId,
    ])

    const ok = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/password/forget/send'),
      { type: 'email', identifier },
    )
    expectOk(ok, 'forget send active user')

    const code = await verifyCodeService.getVerifyCodeForAuthUserCache(
      fixture!.userId,
      identifier,
      RESET_PURPOSE,
    )
    expect(code).not.toBeNull()
    expect(String(code)).toMatch(/^\d{6}$/)
  })

  it('错码 → 40000 verifyCodeError（与未知身份同码）', async () => {
    const res = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/password/forget/start'),
      {
        type: 'email',
        identifier,
        verifyCode: '000000',
        start: 'garbage',
      },
    )
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('对码 → start/finish 重置口令；全端下线 + 旧口令失效 + 新口令可登录', async () => {
    const code = String(
      await verifyCodeService.getVerifyCodeForAuthUserCache(
        fixture!.userId,
        identifier,
        RESET_PURPOSE,
      ),
    )
    // authzVersion 标本：重置成功后必须 INCR（旧 AT 下一次请求 40120/40101）
    const cacheAuthz = app.get(AppTechCacheAuthzService)
    const authzVersionBefore = await cacheAuthz.getVersion(fixture!.userId)
    const appName = app.get(ConfigService).get<string>('app.name')!
    const newPassword = `Reset-${randomUUID().slice(0, 12)}#91`

    // step 1 —— 客户端起 OPAQUE 注册流；服务端验码后返回 registrationResponse
    const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
      password: newPassword,
    })

    const startRes = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/password/forget/start'),
      {
        type: 'email',
        identifier,
        verifyCode: code,
        start: registrationRequest,
      },
    )
    expectOk(startRes, 'forget start')
    const startData = bodyOf<{
      start: string
      resetToken: string
      userName: string
      expiresIn: number
    }>(startRes).data
    expect(startData.userName).toBe(fixture!.userName)
    expect(startData.resetToken).toMatch(/^[0-9a-f]{64}$/)

    // step 2 —— 客户端 finishRegistration（identifiers.client 用服务端下发的 userName）
    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse: startData.start,
      password: newPassword,
      identifiers: { client: startData.userName, server: appName },
    })

    const finishRes = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/password/forget/finish'),
      { resetToken: startData.resetToken, finish: registrationRecord },
    )
    expectOk(finishRes, 'forget finish')
    expect(bodyOf<boolean>(finishRes).data).toBe(true)

    // authzVersion INCR（重置成功后旧 AT 版本必然落后）
    expect(await cacheAuthz.getVersion(fixture!.userId)).toBeGreaterThan(authzVersionBefore)

    // 新口令落库（value 密文 / valueHash 盐化哈希；可解密回本次 record）
    const identityShared = app.get(SysUserIdentitySharedService)
    const rows: Array<{ value: string; value_hash: string }> = await api.pgDataSource.query(
      "SELECT value, value_hash FROM sys_user_identity WHERE user_id = $1 AND type = 'password' AND purpose = 'login'",
      [fixture!.userId],
    )
    expect(rows).toHaveLength(1)
    expect(identityShared.decryptValue(rows[0]!.value)).toBe(registrationRecord)
    expect(rows[0]!.value_hash).toBe(identityShared.generateValueHash(registrationRecord))

    // 全端下线：所有 RT 行 revoked，reason=updatePass
    const rtRows: Array<{ revoked: boolean; revoke_reason: string | null }> =
      await api.pgDataSource.query(
        'SELECT revoked, revoke_reason FROM auth_refresh_token WHERE user_id = $1',
        [fixture!.userId],
      )
    expect(rtRows.length).toBeGreaterThanOrEqual(1)
    for (const row of rtRows) {
      expect(row.revoked).toBe(true)
      expect(row.revoke_reason).toBe('updatePass')
    }

    // 旧 AT 立即 40101（会话键已清）
    api.setAuth(oldTokens)
    const stale = await api.root('GET', api.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )

    // resetToken 一次性：二次 finish → 40103
    const replay = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/password/forget/finish'),
      { resetToken: startData.resetToken, finish: registrationRecord },
    )
    expect(bodyOf(replay).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )

    // 旧口令登录失败（OPAQUE 客户端在 finishLogin 阶段拿不到结果 = 口令不匹配）
    const oldStart = opaque.client.startLogin({ password: fixture!.password })
    const oldStartRes = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/login/start'),
      {
        userName: fixture!.userName,
        start: oldStart.startLoginRequest,
      },
    )
    expectOk(oldStartRes, 'old password login start')

    const oldResult = opaque.client.finishLogin({
      clientLoginState: oldStart.clientLoginState,
      loginResponse: bodyOf<string>(oldStartRes).data,
      password: fixture!.password,
      identifiers: { client: fixture!.userName, server: appName },
    })
    expect(oldResult).toBeFalsy()

    const newLogin = await performHttpOpaqueLogin(anonClient, app, {
      userName: fixture!.userName,
      password: newPassword,
      userId: fixture!.userId,
    })
    expect(typeof newLogin.accessToken).toBe('string')
  })
})
