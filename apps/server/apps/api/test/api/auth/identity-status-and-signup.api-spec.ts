import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Response as SuperTestResponse } from 'supertest'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { createHash, randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { APP_PASSWORD_IDENTITY_FORMAT, hashAppPassword } from '@walnut-server/auth'
import { AppTechCacheVerifyCodeService, AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserSharedService,
} from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCacheKey } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import {
  attemptHttpOpaqueLogin,
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import {
  EMAIL_SETTING_KEY,
  emailSetting,
  OPAQUE_SETTING_KEY,
  opaqueSetting,
  PASSWORD_SETTING_KEY,
  passwordSetting,
} from '../helpers/auth-policy-fixtures'
import { decodeJwtPayload } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'
import { clearOtpSendQuota } from '../helpers/otp-abuse'

/**
 * R2-C · 身份状态/verified 强制与 OTP 注册域/滥用（BE-02 / BE-06 / TS-04）。
 * OTP：adminSignup 默认关闭、header 优先 body/query、native 注册域恒 app、显式开启；
 * 滥用冷却跨 realm/声明统一（miniapp 发码后 admin-web 自报仍 42901）；
 * identity 状态：OTP / OPAQUE / app-password / password-reset 的 status/verified 判据。
 */

const PASSWORD = 'App-Password-2026!'

function abuseDigestOf(canonicalIdentifier: string): string {
  return createHash('sha256').update(canonicalIdentifier, 'utf8').digest('hex').slice(0, 16)
}

describe('R2-C：身份状态强制与 OTP 注册域/滥用边界（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  /** 主客户端（admin-web 声明 / OPAQUE / OTP 冒烟） */
  let api: WalnutApiClient
  /** 原生客户端（miniapp / mobile-app 无 cookie 请求） */
  let native: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []
  const fixtureUserIds = new Set<string>()
  let createdUserIds: string[] = []
  const emails = new Set<string>()
  const fixtures: WalnutRootUserFixture[] = []

  let opaqueFixture: WalnutRootUserFixture
  let resetFixture: WalnutRootUserFixture
  let otpFixtureUserId = ''
  const otpFixtureEmail = `id-otp-${seed8}@example.com`
  const resetEmail = `id-reset-${seed8}@example.com`
  let restoreSettings: (() => Promise<void>) | null = null

  function pg() {
    return api.pgDataSource
  }

  function verifyCodeService(): AppTechCacheVerifyCodeService {
    return app.get(AppTechCacheVerifyCodeService)
  }

  function identityShared(): SysUserIdentitySharedService {
    return app.get(SysUserIdentitySharedService)
  }

  function redis() {
    return app.get(AppTechRedisService).getClient()
  }

  async function withoutCookies<T>(client: WalnutApiClient, fn: () => Promise<T>): Promise<T> {
    const keys = [
      WalnutAdminConstCookieKeys.RT_JTI,
      WalnutAdminConstCookieKeys.CAPJS_TOKEN,
      WalnutAdminConstCookieKeys.DEVICE_ID,
      WalnutAdminConstCookieKeys.SIGN_TICKET,
    ]
    const snapshot = keys.map((key) => [key, client.getCookie(key)] as const)
    for (const key of keys) client.dropCookie(key)
    try {
      return await fn()
    } finally {
      for (const [key, value] of snapshot) {
        if (value !== undefined) client.setCookie(key, value)
      }
    }
  }

  async function nativePost(
    client: WalnutApiClient,
    clientType: string,
    path: string,
    body?: unknown,
  ): Promise<SuperTestResponse> {
    return withoutCookies(client, async () =>
      client.unsigned('POST', client.apiPath(path), body, {
        'x-client-type': clientType,
        'x-device-id': client.deviceId,
      }),
    )
  }

  async function withEmailSettings<T>(
    patch: Record<string, unknown>,
    fn: () => Promise<T>,
  ): Promise<T> {
    const restore = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting(patch),
    })
    try {
      return await fn()
    } finally {
      await restore()
    }
  }

  async function createAppUser(prefix: string, email?: string): Promise<{ id: string }> {
    const userShared = app.get(SysUserSharedService)
    const user = await userShared.createForAuthUser(
      { userName: `${prefix}-${seed8}-${randomUUID().slice(0, 4)}` },
      pg().manager,
      'app',
    )
    createdUserIds.push(user.id)
    if (email !== undefined) {
      emails.add(email)
      await identityShared().createIdentity(user.id, 'emailAddress', 'login', email)
      await pg().query(
        `UPDATE sys_user_identity SET verified = true, verified_at = now()
          WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
        [user.id],
      )
    }
    return { id: user.id }
  }

  async function createRootFixture(prefix: string): Promise<WalnutRootUserFixture> {
    const fixture = await registerRootUserFixture(app, pg(), `${prefix}-${seed8}`)
    fixtureUserIds.add(fixture.userId)
    fixtures.push(fixture)
    return fixture
  }

  async function findUserIdByIdentity(email: string): Promise<string | undefined> {
    const hash = identityShared().generateValueHash(email)
    const rows: Array<{ user_id: string }> = await pg().query(
      `SELECT user_id FROM sys_user_identity
        WHERE type = 'emailAddress' AND purpose = 'login' AND value_hash = $1 LIMIT 1`,
      [hash],
    )
    return rows[0]?.user_id
  }

  async function setIdentityFlags(
    email: string,
    flags: { status?: boolean; verified?: boolean },
  ): Promise<void> {
    const hash = identityShared().generateValueHash(email)
    if (flags.status !== undefined) {
      await pg().query(
        `UPDATE sys_user_identity SET status = $2
          WHERE type = 'emailAddress' AND purpose = 'login' AND value_hash = $1`,
        [hash, flags.status],
      )
    }
    if (flags.verified !== undefined) {
      await pg().query(
        `UPDATE sys_user_identity SET verified = $2
          WHERE type = 'emailAddress' AND purpose = 'login' AND value_hash = $1`,
        [hash, flags.verified],
      )
    }
  }

  async function setPasswordIdentityFlags(
    userId: string,
    flags: { status?: boolean; verified?: boolean },
  ): Promise<void> {
    if (flags.status !== undefined) {
      await pg().query(
        `UPDATE sys_user_identity SET status = $2
          WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
        [userId, flags.status],
      )
    }
    if (flags.verified !== undefined) {
      await pg().query(
        `UPDATE sys_user_identity SET verified = $2
          WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
        [userId, flags.verified],
      )
    }
  }

  async function activeRtCount(userId: string, deviceId?: string): Promise<number> {
    const rows: Array<{ c: number }> = await pg().query(
      `SELECT count(*)::int AS c FROM auth_refresh_token
        WHERE user_id = $1 AND revoked = false
          AND ($2::text IS NULL OR device_id = $2)`,
      [userId, deviceId ?? null],
    )
    return rows[0]?.c ?? 0
  }

  async function setOtpCode(email: string, code: string, ttl = 300): Promise<void> {
    await verifyCodeService().setVerifyCodeForVisitorCache(email, Number(code), ttl, 'login')
  }

  async function clearOtpAbuseKeys(email: string): Promise<void> {
    const digest = abuseDigestOf(email)
    const day = new Date().toISOString().slice(0, 10)
    const keys = [
      `AUTH:OTP:COOLDOWN:email:${digest}`,
      `AUTH:OTP:SEND:ID:email:${digest}`,
      `AUTH:OTP:SEND:IDD:email:${digest}`,
      `AUTH:OTP:VERIFY_FAIL:email:${digest}`,
      `AUTH:OTP:BUDGET:email:${day}`,
    ].map((key) => walnutCacheKey(key))
    await redis().del(keys)
  }

  async function cleanupCreatedUsers(): Promise<void> {
    const ids = [...new Set([...createdUserIds, ...fixtureUserIds])]
    if (ids.length > 0) {
      await pg().query('DELETE FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])', [ids])
    }
    if (createdUserIds.length > 0) {
      await pg().query('DELETE FROM sys_user_identity WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ])
      await pg().query('DELETE FROM sys_user_role WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ])
      await pg().query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [createdUserIds])
    }
    await api.cleanupWalnutCacheKeys(seed8, ...ids, ...emails)
    createdUserIds = []
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    native = await WalnutApiClient.create(app)
    deviceIds.push(api.deviceId, native.deviceId)

    opaqueFixture = await createRootFixture('id-opaque')
    resetFixture = await createRootFixture('id-reset')
    emails.add(resetEmail)
    await identityShared().createIdentity(resetFixture.userId, 'emailAddress', 'login', resetEmail)
    await setIdentityFlags(resetEmail, { verified: true })

    // OTP 身份状态测试用户（app realm，已验证邮箱）：归入长期夹具，afterEach 不删它
    emails.add(otpFixtureEmail)
    const otpUser = await createAppUser('id-otp-user', otpFixtureEmail)
    otpFixtureUserId = otpUser.id
    fixtureUserIds.add(otpUser.id)
    createdUserIds = createdUserIds.filter((id) => id !== otpUser.id)

    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting(),
      [OPAQUE_SETTING_KEY]: opaqueSetting(),
      [PASSWORD_SETTING_KEY]: passwordSetting(),
    })
  })

  // 共享 supertest 源 IP：清掉 OTP 发送 IP / 设备配额维度（不影响本文件的冷却 / 标识断言）
  beforeEach(async () => {
    await clearOtpSendQuota(app)
  })

  afterEach(async () => {
    api.setAuth(null)
    native.setAuth(null)
    api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    native.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    await cleanupCreatedUsers()
    await pg().query('DELETE FROM sys_log_auth WHERE device_id = ANY($1::text[])', [deviceIds])
  })

  afterAll(async () => {
    if (restoreSettings !== null) await restoreSettings()

    if (app !== undefined) {
      const ids = [...new Set([...createdUserIds, ...fixtureUserIds])]
      if (ids.length > 0) {
        await pg().query('DELETE FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])', [ids])
        await pg().query('DELETE FROM sys_user_identity WHERE user_id = ANY($1::uuid[])', [ids])
        await pg().query('DELETE FROM sys_user_role WHERE user_id = ANY($1::uuid[])', [ids])
        await pg().query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [ids])
      }
      for (const fixture of fixtures) {
        await cleanupRootUserFixture(pg(), fixture)
      }
      await pg().query('DELETE FROM sys_log_auth WHERE device_id = ANY($1::text[])', [deviceIds])
      await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      await api.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...ids, ...emails)
      await clearOtpSendQuota(app)
    }
    await app?.close()
  })

  it('OTP 注册域与 spoof（BE-02）：共享入口恒建 app 域（P1 Web 载体双域），header 优先于 body/query', async () => {
    // body 声明 admin-web 的 app 新账号 → 允许注册，仍落 app 域（不建 admin）
    const bodySpoofEmail = `id-body-spoof-${seed8}@example.com`
    emails.add(bodySpoofEmail)
    await setOtpCode(bodySpoofEmail, '246810')
    const bodySpoof = await api.anonWithHeaders('POST', api.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier: bodySpoofEmail,
      verifyCode: '246810',
      clientType: 'admin-web',
    })
    expectOk(bodySpoof, 'admin-web body app signup')
    const bodySpoofUserId = await findUserIdByIdentity(bodySpoofEmail)
    expect(bodySpoofUserId).toBeTruthy()
    createdUserIds.push(bodySpoofUserId!)
    const bodySpoofRealm: Array<{ realm: string }> = await pg().query(
      'SELECT realm FROM sys_user WHERE id = $1',
      [bodySpoofUserId],
    )
    expect(bodySpoofRealm[0]?.realm).toBe('app')
    // 清理该登录产生的 admin-web RT cookie，避免同设备后续登录 40109
    expectOk(await api.anon('POST', api.apiPath('/auth/signout')), 'body signout')
    api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)

    // query 声明 admin-web → 同样建 app 域账号
    const querySpoofEmail = `id-query-spoof-${seed8}@example.com`
    emails.add(querySpoofEmail)
    await setOtpCode(querySpoofEmail, '246811')
    const querySpoof = await api.anonWithHeaders(
      'POST',
      api.apiPath('/auth/otp/verify?clientType=admin-web'),
      { type: 'email', identifier: querySpoofEmail, verifyCode: '246811' },
    )
    expectOk(querySpoof, 'admin-web query app signup')
    const querySpoofUserId = await findUserIdByIdentity(querySpoofEmail)
    expect(querySpoofUserId).toBeTruthy()
    createdUserIds.push(querySpoofUserId!)
    const querySpoofRealm: Array<{ realm: string }> = await pg().query(
      'SELECT realm FROM sys_user WHERE id = $1',
      [querySpoofUserId],
    )
    expect(querySpoofRealm[0]?.realm).toBe('app')
    expectOk(await api.anon('POST', api.apiPath('/auth/signout')), 'query signout')
    api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)

    // 原生请求自报 header admin-web → 拒（无 CAP 通道，不能靠自报切 admin 域）
    const headerSpoofEmail = `id-header-spoof-${seed8}@example.com`
    emails.add(headerSpoofEmail)
    await setOtpCode(headerSpoofEmail, '246812')
    const headerSpoof = await nativePost(native, 'admin-web', '/auth/otp/verify', {
      type: 'email',
      identifier: headerSpoofEmail,
      verifyCode: '246812',
    })
    // 原生端无 CAP 通道：自报 admin-web 先被 CAP 义务拦（40116/40117），或到达注册/策略闸；均不建号
    expect([
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    ]).toContain(bodyOf(headerSpoof).code)
    expect(await findUserIdByIdentity(headerSpoofEmail)).toBeUndefined()

    // header miniapp + body clientType admin-web：header 胜出，建 app 域账号
    const miniappMixedEmail = `id-miniapp-mixed-${seed8}@example.com`
    emails.add(miniappMixedEmail)
    await setOtpCode(miniappMixedEmail, '246813')
    const miniappMixed = await nativePost(native, 'miniapp', '/auth/otp/verify', {
      type: 'email',
      identifier: miniappMixedEmail,
      verifyCode: '246813',
      clientType: 'admin-web',
    })
    expectOk(miniappMixed, 'miniapp header beats admin-web body')
    const miniappUserId = await findUserIdByIdentity(miniappMixedEmail)
    expect(miniappUserId).toBeTruthy()
    createdUserIds.push(miniappUserId!)
    const miniappRealm: Array<{ realm: string }> = await pg().query(
      'SELECT realm FROM sys_user WHERE id = $1',
      [miniappUserId],
    )
    expect(miniappRealm[0]?.realm).toBe('app')
    const miniappIdentity: Array<{ verified: boolean }> = await pg().query(
      `SELECT verified FROM sys_user_identity
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [miniappUserId],
    )
    expect(miniappIdentity[0]?.verified).toBe(true)

    // header mobile-app + body clientType admin-web → 同样建 app 域账号
    const mobileMixedEmail = `id-mobile-mixed-${seed8}@example.com`
    emails.add(mobileMixedEmail)
    await setOtpCode(mobileMixedEmail, '246814')
    const mobileMixed = await nativePost(native, 'mobile-app', '/auth/otp/verify', {
      type: 'email',
      identifier: mobileMixedEmail,
      verifyCode: '246814',
      clientType: 'admin-web',
    })
    expectOk(mobileMixed, 'mobile header beats admin-web body')
    const mobileUserId = await findUserIdByIdentity(mobileMixedEmail)
    expect(mobileUserId).toBeTruthy()
    createdUserIds.push(mobileUserId!)
    const mobileRealm: Array<{ realm: string }> = await pg().query(
      'SELECT realm FROM sys_user WHERE id = $1',
      [mobileUserId],
    )
    expect(mobileRealm[0]?.realm).toBe('app')

    // 共享登录入口不再因 adminSignup=1 自动创建 admin；admin-web 允许建 app 域账号。
    await withEmailSettings({ adminSignup: 1 }, async () => {
      const adminSignupEmail = `id-admin-signup-${seed8}@example.com`
      emails.add(adminSignupEmail)
      await setOtpCode(adminSignupEmail, '246815')
      const res = await api.anonWithHeaders(
        'POST',
        api.apiPath('/auth/otp/verify'),
        {
          type: 'email',
          identifier: adminSignupEmail,
          verifyCode: '246815',
        },
        { 'x-client-type': 'admin-web' },
      )
      expectOk(res, 'adminSignup=1 admin-web app signup')
      const signupUserId = await findUserIdByIdentity(adminSignupEmail)
      expect(signupUserId).toBeTruthy()
      createdUserIds.push(signupUserId!)
      const signupRealm: Array<{ realm: string }> = await pg().query(
        'SELECT realm FROM sys_user WHERE id = $1',
        [signupUserId],
      )
      expect(signupRealm[0]?.realm).toBe('app')
      expectOk(await api.anon('POST', api.apiPath('/auth/signout')), 'adminSignup signout')
      api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    })

    // newUserSignup=0：app 域新账号也被拒 40108
    await withEmailSettings({ newUserSignup: 0, adminSignup: 1 }, async () => {
      const signupOffEmail = `id-signup-off-${seed8}@example.com`
      emails.add(signupOffEmail)
      await setOtpCode(signupOffEmail, '246816')
      const res = await nativePost(native, 'miniapp', '/auth/otp/verify', {
        type: 'email',
        identifier: signupOffEmail,
        verifyCode: '246816',
      })
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED)
      expect(await findUserIdByIdentity(signupOffEmail)).toBeUndefined()
    })
  })

  it('OTP 滥用冷却跨 realm 统一（BE-02）：miniapp 发码后自报 admin-web 仍 42901 cooldown', async () => {
    const email = `id-abuse-${seed8}@example.com`
    emails.add(email)
    await clearOtpAbuseKeys(email)

    const first = await nativePost(native, 'miniapp', '/auth/otp/send', {
      type: 'email',
      identifier: email,
    })
    expectOk(first, 'miniapp otp send #1')

    // 自报 admin-web（浏览器声明，跨 realm 入口）仍命中同一 cooldown 键
    const second = await api.anon('POST', api.apiPath('/auth/otp/send'), {
      type: 'email',
      identifier: email,
    })
    expect(bodyOf(second).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED)
    expect((bodyOf<{ meta?: { dimension?: string } }>(second).meta ?? {}).dimension).toBe(
      'cooldown',
    )
    await clearOtpAbuseKeys(email)
    await verifyCodeService().delVerifyCodeForVisitorCache(email)
  })

  it('OTP 身份状态（BE-06）：status=false 拒绝 40104；verified=false 可由 OTP 证明并回写 true', async () => {
    await setIdentityFlags(otpFixtureEmail, { status: false, verified: true })
    await setOtpCode(otpFixtureEmail, '314159')
    const blocked = await nativePost(native, 'miniapp', '/auth/otp/verify', {
      type: 'email',
      identifier: otpFixtureEmail,
      verifyCode: '314159',
    })
    expect(bodyOf(blocked).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED)
    expect(await activeRtCount(otpFixtureUserId, native.deviceId)).toBe(0)

    // 恢复 status，但把 verified 置 false：OTP 成功登录并回写 verified=true
    await setIdentityFlags(otpFixtureEmail, { status: true, verified: false })
    await setOtpCode(otpFixtureEmail, '314160')
    const ok = await nativePost(native, 'miniapp', '/auth/otp/verify', {
      type: 'email',
      identifier: otpFixtureEmail,
      verifyCode: '314160',
    })
    expectOk(ok, 'otp login with unverified-but-active identity')
    expect(await activeRtCount(otpFixtureUserId, native.deviceId)).toBe(1)
    const rows: Array<{ verified: boolean; status: boolean }> = await pg().query(
      `SELECT verified, status FROM sys_user_identity
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [otpFixtureUserId],
    )
    expect(rows[0]).toMatchObject({ verified: true, status: true })
  })

  it('OPAQUE password 身份（BE-06）：status=false / verified=false 均 40103 且不签发会话', async () => {
    // 基线身份行
    const before: Array<{ status: boolean; verified: boolean }> = await pg().query(
      `SELECT status, verified FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [opaqueFixture.userId],
    )
    expect(before).toHaveLength(1)
    await setPasswordIdentityFlags(opaqueFixture.userId, { status: true, verified: true })

    await setPasswordIdentityFlags(opaqueFixture.userId, { status: false })
    const disabled = await attemptHttpOpaqueLogin(api, app, opaqueFixture)
    expect(disabled.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)
    expect(await activeRtCount(opaqueFixture.userId, api.deviceId)).toBe(0)
    await setPasswordIdentityFlags(opaqueFixture.userId, { status: true, verified: false })

    const unverified = await attemptHttpOpaqueLogin(api, app, opaqueFixture)
    expect(unverified.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)
    expect(await activeRtCount(opaqueFixture.userId, api.deviceId)).toBe(0)

    // 双条件满足后恢复成功
    await setPasswordIdentityFlags(opaqueFixture.userId, { status: true, verified: true })
    const ok = await performHttpOpaqueLogin(api, app, opaqueFixture)
    expect(typeof ok.accessToken).toBe('string')
  })

  it('app-password 身份（BE-06）：登录邮箱或 password 行 status/verified 不满足均 40103', async () => {
    const email = `id-app-pw-${seed8}@example.com`
    const user = await createAppUser('id-app-pw-user', email)
    const repo = app.get(SysUserIdentityRepositoryService)
    const hash = await hashAppPassword(PASSWORD)
    await repo.upsertIdentity({
      userId: user.id,
      type: 'password',
      purpose: 'login',
      value: identityShared().encryptValue(JSON.stringify(hash)),
      valueHash: identityShared().generateValueHash(`app-password:${user.id}`),
      maskedValue: '********',
      verified: true,
      verifiedAt: new Date(),
      isPrimary: true,
      status: true,
      metadata: { format: APP_PASSWORD_IDENTITY_FORMAT, algo: 'argon2id' },
    })

    const attempt = async (password = PASSWORD) =>
      nativePost(native, 'miniapp', '/auth/app/password/login', {
        type: 'email',
        identifier: email,
        password,
      })

    const baseline = await attempt()
    expectOk(baseline, 'app password baseline login')
    const baselineData = bodyOf<{ accessToken: string; refreshToken?: string }>(baseline).data
    expect(decodeJwtPayload(baselineData.accessToken).realm).toBe('app')
    expect(typeof baselineData.refreshToken).toBe('string')
    expect(await activeRtCount(user.id, native.deviceId)).toBe(1)

    // 清掉基线 RT，逐一验证四个状态组合均 40103 且不新增 RT
    await pg().query('DELETE FROM auth_refresh_token WHERE user_id = $1', [user.id])

    await setIdentityFlags(email, { verified: false })
    expect(bodyOf(await attempt()).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    await setIdentityFlags(email, { verified: true, status: false })
    expect(bodyOf(await attempt()).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    await setIdentityFlags(email, { status: true })

    await setPasswordIdentityFlags(user.id, { verified: false })
    expect(bodyOf(await attempt()).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    await setPasswordIdentityFlags(user.id, { verified: true, status: false })
    expect(bodyOf(await attempt()).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    expect(await activeRtCount(user.id, native.deviceId)).toBe(0)

    // 全部恢复后登录成功
    await setPasswordIdentityFlags(user.id, { status: true, verified: true })
    expectOk(await attempt(), 'app password login after flags restored')
  })

  it('password reset 身份状态（BE-06）：identity 停用/未验证静默不发码、start 40000、finish 复核 40103', async () => {
    const forgotSend = async (identifier: string) =>
      api.anon('POST', api.apiPath('/auth/opaque/user/password/forget/send'), {
        type: 'email',
        identifier,
      })
    const forgotStart = async (identifier: string, verifyCode: string, start: string) =>
      api.anon('POST', api.apiPath('/auth/opaque/user/password/forget/start'), {
        type: 'email',
        identifier,
        verifyCode,
        start,
      })
    const startRequest = (password: string) => opaque.client.startRegistration({ password })

    // 1) verified=false：send 静默 20000 true 但不发码；start 40000
    await setIdentityFlags(resetEmail, { verified: false })
    const sendUnverified = await forgotSend(resetEmail)
    expectOk(sendUnverified, 'forget send unverified identity')
    expect(
      await verifyCodeService().getVerifyCodeForAuthUserCache(
        resetFixture.userId,
        resetEmail,
        'password-reset',
      ),
    ).toBeNull()

    await verifyCodeService().setVerifyCodeForAuthUserCache(
      resetFixture.userId,
      resetEmail,
      333333,
      300,
      'password-reset',
    )
    const unverifiedStart = await forgotStart(
      resetEmail,
      '333333',
      startRequest(`Reset-${randomUUID()}#93`).registrationRequest,
    )
    expect(bodyOf(unverifiedStart).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    // 2) status=false：send 静默不发码
    await setIdentityFlags(resetEmail, { verified: true, status: false })
    await verifyCodeService().delVerifyCodeForAuthUserCache(
      resetFixture.userId,
      resetEmail,
      'password-reset',
    )
    const sendDisabled = await forgotSend(resetEmail)
    expectOk(sendDisabled, 'forget send disabled identity')
    expect(
      await verifyCodeService().getVerifyCodeForAuthUserCache(
        resetFixture.userId,
        resetEmail,
        'password-reset',
      ),
    ).toBeNull()
    await setIdentityFlags(resetEmail, { status: true })

    // 3) start 成功拿到 resetToken 后身份被停用 → finish 复核拒绝 40103，口令不变
    const passwordBefore: Array<{ value: string; value_hash: string }> = await pg().query(
      `SELECT value, value_hash FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [resetFixture.userId],
    )
    expect(passwordBefore).toHaveLength(1)

    await verifyCodeService().setVerifyCodeForAuthUserCache(
      resetFixture.userId,
      resetEmail,
      444444,
      300,
      'password-reset',
    )
    const appName = app.get(ConfigService).get<string>('app.name')!
    const newPassword = `Reset-${randomUUID()}#93`
    const { clientRegistrationState, registrationRequest } = startRequest(newPassword)
    const startRes = await forgotStart(resetEmail, '444444', registrationRequest)
    expectOk(startRes, 'forget start before identity disable')
    const startData = bodyOf<{ start: string; resetToken: string; userName: string }>(startRes).data
    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse: startData.start,
      password: newPassword,
      identifiers: { client: startData.userName, server: appName },
    })

    await setIdentityFlags(resetEmail, { status: false })
    const finish = await api.anon('POST', api.apiPath('/auth/opaque/user/password/forget/finish'), {
      resetToken: startData.resetToken,
      finish: registrationRecord,
    })
    expect(bodyOf(finish).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    await setIdentityFlags(resetEmail, { status: true })

    const passwordAfter: Array<{ value: string; value_hash: string }> = await pg().query(
      `SELECT value, value_hash FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [resetFixture.userId],
    )
    expect(passwordAfter[0]).toEqual(passwordBefore[0])
  })
})
