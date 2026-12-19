import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { AppTechCacheVerifyCodeService, AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminConstAppRealmDefaultRole,
  WalnutAdminConstSafeRoleId,
} from '@walnut-server/const/role'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCacheKey } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../../helpers/auth-login'
import { createApiApp } from '../../helpers/create-api-app'
import { clearOtpSendQuota } from '../../helpers/otp-abuse'

/**
 * D 段：`auth/otp`（email 通道，真实 HTTP 全链）：
 * 显式关闭现场（覆盖 app.auth.email sendEnable=0）：send → OtpSendFunctionalGuard 50300 EndPointUnavailable，verify → OtpFunctionalGuard 同码 —— 「sendEnable=0 不真发邮件」的受控返回（缺省值本身按旧 seed 语义开启，见 policy-center fresh defaults 回归）；
 * 种 APP:SETTING 缓存开 email 功能（用例自管缓存，afterAll 还原）后：send → 20000 true，验证码落 `AUTH:VERIFY_CODE:visitor:<identifier>`（邮件任务进 Bull 队列，测试环境无 worker 不真发 —— C 段 user-identity 同口径），从真实缓存通道读回真码；
 * verify 走 OtpGuard（passport-local → OtpStrategy）：错码 40000 verifyCodeError；对码换发令牌（20000 + accessToken/sessionKey + RT_JTI cookie）+ identity 标记 verified + 验证码缓存删除（authWithOtp finally）。
 * verify 换发的 RT 走新建行分支（专用客户端全程未登录，无同设备旧行）。
 * controller 是 JwtFree+Sign 生效：登录态客户端 anon() 签双因子会被 40112 拦 ——闭环请求一律发在本轮未登录的独立客户端上。
 */

const OTP_EMAIL_SETTING_KEY = 'app.auth.email'

describe('D 段：auth/otp send+verify（functional 开关 + OtpGuard 真实闭环）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  /** OTP 专用匿名客户端（JwtFree 路由 + Sign 生效 —— 登录态 jar 会污染单因子签名） */
  let anonClient: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const identifier = `otp-${seed8}@example.com`
  let fixture: WalnutRootUserFixture | null = null
  let verifyCodeService: AppTechCacheVerifyCodeService
  let restoreSettings: (() => Promise<void>) | null = null

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    anonClient = await WalnutApiClient.create(app)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `otp-${seed8}`)

    // 目标 email 身份（login purpose，服务级造 —— 走真实加密/hash 通道）：
    // OtpGuard 的 validateIdentity 按 valueHash 命中 fixture 用户（不发新用户）
    await app
      .get(SysUserIdentitySharedService)
      .createIdentity(fixture.userId, 'emailAddress', 'login', identifier)
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null) {
      if (restoreSettings !== null) {
        await restoreSettings()
      }
      // 闭环换发把验证码/会话/MFA 键清干净（visitor 码缓存键带 identifier 片段）
      await verifyCodeService.delVerifyCodeForVisitorCache(identifier)
      await api.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
        fixture.userId,
      ])
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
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
    if (app !== undefined) {
      await clearOtpSendQuota(app)
      await app.close()
    }
  })

  // 共享 supertest 源 IP：逐用例清掉 IP / 设备配额维度，避免前面的发送（本文件或其他
  // spec 已累积的计数）把后续 send 挡成 42901；冷却 / 标识配额仍由用例自行管理。
  beforeEach(async () => {
    await clearOtpSendQuota(app)
  })

  it('显式 sendEnable=0：send → 50301 EndPointUnavailable，验证码缓存不落', async () => {
    const restore = await overrideAppSettings(app, {
      [OTP_EMAIL_SETTING_KEY]: JSON.stringify({
        authEnable: 1,
        sendEnable: 0,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 0,
        dailyLimit: 0,
      }),
    })
    try {
      const res = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/send'), {
        type: 'email',
        identifier,
      })
      expect(bodyOf(res).code).toBe(
        WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
      )
      expect(await verifyCodeService.getVerifyCodeForVisitorCache(identifier)).toBeNull()
    } finally {
      await restore()
    }
  })

  it('type 非法 → 40099（functional guard 对无效 type 放行，ValidationPipe IsEnum 收口）', async () => {
    const res = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/send'), {
      type: 'fax',
      identifier,
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
  })

  it('开 email 功能后：send → 20000 true，真码落 AUTH:VERIFY_CODE visitor 缓存', async () => {
    restoreSettings = await overrideAppSettings(app, {
      [OTP_EMAIL_SETTING_KEY]: JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 0,
        dailyLimit: 0,
      }),
    })

    const res = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/send'), {
      type: 'email',
      identifier,
    })
    expectOk(res, 'otp send')
    expect(bodyOf<boolean>(res).data).toBe(true)

    const code = await verifyCodeService.getVerifyCodeForVisitorCache(identifier)
    expect(code).not.toBeNull()
    expect(String(code)).toMatch(/^\d{6}$/)
  })

  it('send 动态限流真实生效（sendLimit=2 / sendTtl=600）—— 前两次 20000、第三次 42900 且 Retry-After 反映动态 blockDuration', async () => {
    // 还原上一用例的 sendLimit=5，改用 2 次窗口（tracker = identifier:ip，换 identifier 清零）
    await restoreSettings!()
    restoreSettings = await overrideAppSettings(app, {
      [OTP_EMAIL_SETTING_KEY]: JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 2,
        sendTtl: 600,
        newUserSignup: 0,
        dailyLimit: 0,
      }),
    })

    const limitedIdentifier = `otp-limit-${seed8}@example.com`
    // BE-02 后 admin realm 同样受统一 OTP 滥用冷却（60s）约束；本用例只测动态限流
    // （sendLimit=2 / sendTtl=600），每次发送前清掉冷却键以隔离两套限流。
    const cooldownDigest = createHash('sha256').update(limitedIdentifier).digest('hex').slice(0, 16)
    const cooldownKey = walnutCacheKey(`AUTH:OTP:COOLDOWN:email:${cooldownDigest}`)
    const redis = app.get(AppTechRedisService).getClient()

    for (let i = 0; i < 2; i++) {
      await redis.del(cooldownKey)
      const res = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/send'), {
        type: 'email',
        identifier: limitedIdentifier,
      })
      expectOk(res, `otp send #${i + 1} under dynamic limit`)
    }

    await redis.del(cooldownKey)
    const third = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/send'), {
      type: 'email',
      identifier: limitedIdentifier,
    })
    expect(third.status).toBe(200)
    expect(bodyOf(third).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS)

    // 动态 sendTtl=600s 同步进 blockDuration —— 修复前元数据键错位时这里走全局 10s 窗口，
    // 且 blockDuration 仍是全局 ttl；断言 ≥30s 区分两态。
    const retryAfter = Number(third.headers['retry-after'])
    expect(Number.isFinite(retryAfter)).toBe(true)
    expect(retryAfter).toBeGreaterThanOrEqual(30)
  })

  it('verify 错码 → 40000 verifyCodeError（OtpGuard passport 链上抛）', async () => {
    const res = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier,
      verifyCode: '000000',
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('默认关闭注册（newUserSignup=0）：未知 identifier verify → 40108，不建号/不签发', async () => {
    const blockedIdentifier = `otp-blocked-${seed8}@example.com`
    await restoreSettings!()
    restoreSettings = await overrideAppSettings(app, {
      [OTP_EMAIL_SETTING_KEY]: JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        // 与 seed 默认值同口径：认证入口开着，但新用户自助注册关闭
        newUserSignup: 0,
      }),
    })
    await verifyCodeService.setVerifyCodeForVisitorCache(blockedIdentifier, 246810, 300, 'login')

    const usersBefore: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    const res = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier: blockedIdentifier,
      verifyCode: '246810',
    })

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED)
    const identityHash = app.get(SysUserIdentitySharedService).generateValueHash(blockedIdentifier)
    const identities: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE value_hash = $1',
      [identityHash],
    )
    expect(identities[0]?.c).toBe(0)
    const usersAfter: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    expect(usersAfter).toEqual(usersBefore)
    await verifyCodeService.delVerifyCodeForVisitorCache(blockedIdentifier)
  })

  it('脏 defaultRole：共享 OTP 入口不消费 admin defaultRole（admin-web 启用 → 建 app 账号 + app-user，不产出 root junction）', async () => {
    const safeRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRoleId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    const dirtyIdentifier = `otp-dirty-role-${seed8}@example.com`
    await restoreSettings!()
    restoreSettings = await overrideAppSettings(app, {
      [OTP_EMAIL_SETTING_KEY]: JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 1,
        adminSignup: 1,
      }),
      // 绕过设置写通道直接种缓存：模拟「修复前已落库的脏 defaultRole」
      'app.functional.role': JSON.stringify({
        scope: 'global',
        globalValue: 'combinable',
        localKey: 'roleMode',
        defaultRole: safeRoleId,
      }),
    })
    await verifyCodeService.setVerifyCodeForVisitorCache(dirtyIdentifier, 135790, 300, 'login')

    const res = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier: dirtyIdentifier,
      verifyCode: '135790',
    })
    expectOk(res, 'dirty defaultRole verify')
    const data = bodyOf<{ accessToken: string }>(res).data
    const claims = JSON.parse(
      Buffer.from(data.accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { userId?: string; realm?: string }
    expect(claims.realm).toBe('app')
    const dirtyUserId = claims.userId ?? ''
    expect(dirtyUserId).not.toBe('')

    try {
      const identityHash = app.get(SysUserIdentitySharedService).generateValueHash(dirtyIdentifier)
      const identities: Array<{ c: number }> = await api.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_user_identity WHERE value_hash = $1',
        [identityHash],
      )
      expect(identities[0]?.c).toBe(1)

      const users: Array<{ realm: string }> = await api.pgDataSource.query(
        'SELECT realm FROM sys_user WHERE id = $1',
        [dirtyUserId],
      )
      expect(users[0]?.realm).toBe('app')

      // 共享入口不消费 admin defaultRole：只授 app realm 默认角色，不产生脏角色 junction
      const roles: Array<{ role_name: string }> = await api.pgDataSource.query(
        `SELECT r.role_name FROM sys_user_role ur JOIN sys_role r ON r.id = ur.role_id
          WHERE ur.user_id = $1`,
        [dirtyUserId],
      )
      expect(roles.map((row) => row.role_name)).toEqual([WalnutAdminConstAppRealmDefaultRole.NAME])
    } finally {
      expectOk(await anonClient.anon('POST', anonClient.apiPath('/auth/signout')), 'signout')
      anonClient.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
      await api.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [
        dirtyUserId,
      ])
      await api.pgDataSource.query('DELETE FROM sys_user_preference WHERE user_id = $1', [
        dirtyUserId,
      ])
      await api.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
        dirtyUserId,
      ])
      await api.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [dirtyUserId])
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [dirtyUserId])
      await verifyCodeService.delVerifyCodeForVisitorCache(dirtyIdentifier)
    }
  })

  it('verify 对码 → 20000 换发令牌 + RT_JTI cookie + identity 标记 verified + 码缓存删除', async () => {
    // anonClient 全程未登录 → 无 RT 行，verify 的 generateRefreshToken 走新建行分支
    const code = String(await verifyCodeService.getVerifyCodeForVisitorCache(identifier))
    expect(code).toMatch(/^\d{6}$/)

    const res = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier,
      verifyCode: code,
    })
    expectOk(res, 'otp verify')
    const data = bodyOf<{ accessToken: string; sessionKey: string }>(res).data
    expect(typeof data.accessToken).toBe('string')
    expect(typeof data.sessionKey).toBe('string')
    const setCookies = res.headers['set-cookie'] as unknown as string[] | undefined
    expect(setCookies?.some((raw) => raw.startsWith('__Host-RT_JTI='))).toBe(true)

    // identity（emailAddress/login，由 OtpGuard validateIdentity 按 valueHash 命中 fixture 用户）标记 verified
    const identityRows: Array<{ verified: boolean }> = await api.pgDataSource.query(
      'SELECT verified FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, 'emailAddress', 'login'],
    )
    expect(identityRows).toHaveLength(1)
    expect(identityRows[0]?.verified).toBe(true)

    // 码被消费删除（authWithOtp finally）
    expect(await verifyCodeService.getVerifyCodeForVisitorCache(identifier)).toBeNull()

    // 换发的会话真实落键：AUTH:SESSIONS:<userId>:<deviceId>:<sid>（createAuthSession 痕迹）
    const sid = JSON.parse(
      Buffer.from(data.accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { sid?: string }
    expect(typeof sid.sid).toBe('string')
    expect(
      await anonClient.hasWalnutCacheKey(
        `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${fixture!.userId}:${anonClient.deviceId}:${sid.sid}`,
      ),
    ).toBe(true)

    // 换发的令牌真实可用：新 sessionKey 派生双因子签名过 Sign guard（挑一条与菜单表
    // 无关的登录态端点 —— permissions 在空菜单表上 50000，见 auth-session spec 头注）
    anonClient.setAuth({
      userId: fixture!.userId,
      userName: fixture!.userName,
      accessToken: data.accessToken,
      sessionKey: data.sessionKey,
    })
    await anonClient.seedMfaVerifiedCache(fixture!.userId)
    const probe = await anonClient.root('GET', anonClient.apiPath('/system/user/me/mfa-status'))
    expectOk(probe, 'mfa-status with otp-issued session')
  })
})
