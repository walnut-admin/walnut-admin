import type { NestExpressApplication } from '@nestjs/platform-express'
import type { IWalnutAdminClientType } from '@walnut/contract'
import type { WalnutAuthTokens } from '../../helpers/api-client'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { AuthAuditService, AuthClientPolicyService } from '@walnut-server/auth'
import {
  AppTechCacheMfaService,
  AppTechCacheVerifyCodeService,
  AppTechRedisService,
} from '@walnut-server/cache'
import { SysUserIdentitySharedService, SysUserSharedService } from '@walnut-server/identity'
import { AliyunSmsService } from '@walnut-server/sms'
import { ClientType, Realm, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../../helpers/auth-login'
import {
  createAuthPolicyFixture,
  EMAIL_SETTING_KEY,
  emailSetting,
} from '../../helpers/auth-policy-fixtures'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'
import { clearOtpSendQuota } from '../../helpers/otp-abuse'

/**
 * AU-19：app realm 账号互联（身份绑定 / 解绑 / 验证 + OAuth 列表解绑）、
 * app 资料扩展（age + 展示字段极端输入）与 app MFA（策略 / guard / 双域自助端点）。
 *
 * 全链真实 HTTP + PG + Redis：app 用户用真实 OTP 登录（覆盖 app realm 会话与
 * `(realm, clientType)` 策略解析），敏感操作预置真实 Redis 授权键，策略变更通过
 * auth_client_policy 基线夹具（afterEach 自动恢复）。
 */

interface AppUserFixture {
  userId: string
  userName: string
  email: string
}

interface AppSession {
  client: WalnutApiClient
  tokens: WalnutAuthTokens
  payload: Record<string, unknown>
}

const CODE = WalnutAdminConstAppResponseCode

function decodeAccessToken(token: string): Record<string, unknown> {
  const payload = token.split('.')[1] ?? ''
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>
}

describe('app realm 账号互联 / 资料扩展 / MFA（真实 HTTP + PG/Redis）', () => {
  let app: NestExpressApplication
  let anonApi: WalnutApiClient
  let userShared: SysUserSharedService
  let identityShared: SysUserIdentitySharedService
  let verifyCodeService: AppTechCacheVerifyCodeService
  let cacheMfaService: AppTechCacheMfaService
  let redis: ReturnType<AppTechRedisService['getClient']>
  let policyFixture: Awaited<ReturnType<typeof createAuthPolicyFixture>>
  let restoreSettings: (() => Promise<void>) | null = null

  const seed8 = randomUUID().slice(0, 8)
  const createdUserIds: string[] = []
  const emails: string[] = []
  const deviceIds: string[] = []
  const sensitiveKeys = new Set<string>()
  let loginSequence = 0

  let appUserA: AppUserFixture
  let appUserB: AppUserFixture
  let appUserC: AppUserFixture
  let appUserFlow: AppUserFixture
  let appUserOAuth: AppUserFixture
  let appUserProfile: AppUserFixture
  let appUserMfa: AppUserFixture
  let appUserMfaStatus: AppUserFixture
  let adminFixture: WalnutRootUserFixture
  let adminEmail = ''

  function pg() {
    return anonApi.pgDataSource
  }

  function makeEmail(tag: string): string {
    const email = `au19-${tag}-${seed8}-${randomUUID().slice(0, 6)}@example.com`.toLowerCase()
    emails.push(email)
    return email
  }

  function makePhone(_tag: string): string {
    const numeric = Number.parseInt(randomUUID().replace(/-/g, '').slice(0, 8), 16) % 100000000
    return `139${String(numeric).padStart(8, '0')}`
  }

  /** 真实短信通道依赖阿里云；测试只桩 verifyCode 结果，bizId 仍走真实 Redis 缓存通道 */
  function mockAliyunSmsVerify(): void {
    vi.spyOn(AliyunSmsService.prototype, 'verifyCode').mockImplementation(async (dto) => {
      const code = (dto as { code?: string } | undefined)?.code
      return code === '123456'
        ? { success: true, VerifyResult: 'PASS' }
        : { success: false, VerifyResult: 'FAIL' }
    })
  }

  async function seedPhoneBizId(
    userId: string,
    normalizedPhone: string,
    bizId: string,
  ): Promise<void> {
    await verifyCodeService.setAliyunSmsBizIdForAuthUserCache(
      userId,
      normalizedPhone,
      bizId,
      300,
      'identity:login',
    )
  }

  async function createClient(): Promise<WalnutApiClient> {
    await clearThrottlerState(app)
    const client = await WalnutApiClient.create(app)
    deviceIds.push(client.deviceId)
    return client
  }

  async function createAppUser(
    prefix: string,
    options: { mfaSetup?: boolean } = {},
  ): Promise<AppUserFixture> {
    const userName = `${prefix}-${seed8}-${randomUUID().slice(0, 6)}`
    const email = makeEmail(prefix)
    const user = await userShared.createForAuthUser({ userName }, pg().manager, 'app')
    createdUserIds.push(user.id)

    await identityShared.createIdentity(user.id, 'emailAddress', 'login', email)
    await identityShared.createIdentity(user.id, 'emailAddress', 'security', email)
    await pg().query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = ANY($2::text[])`,
      [user.id, ['login', 'security']],
    )

    if (options.mfaSetup === true) {
      await pg().query('UPDATE sys_user SET mfa_setup = true WHERE id = $1', [user.id])
    }

    return { userId: user.id, userName, email }
  }

  /** 真实 app 用户 OTP 登录（admin-web 载体；app realm 账号由账号 realm 决定，不由载体推导） */
  async function loginAppUser(
    fixture: AppUserFixture,
    clientType: IWalnutAdminClientType = ClientType.ADMIN_WEB,
  ): Promise<AppSession> {
    const client = await createClient()
    await clearThrottlerState(app)
    await clearOtpSendQuota(app)

    loginSequence += 1
    const code = 200000 + loginSequence
    await verifyCodeService.setVerifyCodeForVisitorCache(fixture.email, code, 300, 'login')

    const res = await client.anonWithHeaders(
      'POST',
      client.apiPath('/auth/otp/verify'),
      {
        type: 'email',
        identifier: fixture.email,
        verifyCode: String(code),
      },
      { 'x-client-type': clientType },
    )
    expectOk(res, `app otp login ${fixture.userName}`)

    const data = bodyOf<{ accessToken: string; sessionKey: string; clientType?: string }>(res).data
    const tokens: WalnutAuthTokens = {
      userId: fixture.userId,
      userName: fixture.userName,
      accessToken: data.accessToken,
      sessionKey: data.sessionKey,
    }
    client.setAuth(tokens)
    client.enableSensitiveAutoStepUp()
    return { client, tokens, payload: decodeAccessToken(data.accessToken) }
  }

  async function grantSensitive(userId: string, deviceId: string): Promise<void> {
    // Round7：一次性 ticket 由测试客户端自动完成（40119 → challenge → ticket → 重放）；
    // 旧设备级授权键 `sensitive_op:*` 不再写入 / 不再被服务端读取。
    void userId
    void deviceId
  }

  async function refreshSession(session: AppSession): Promise<void> {
    const res = await session.client.root('POST', session.client.apiPath('/auth/refresh'))
    expectOk(res, 'refresh app session after authz version bump')
    const accessToken = bodyOf<{ accessToken: string }>(res).data.accessToken
    session.tokens = { ...session.tokens, accessToken }
    session.client.setAuth({ ...session.tokens, accessToken })
    session.payload = decodeAccessToken(accessToken)
  }

  async function bindEmail(
    session: AppSession,
    email: string,
    options: { setAsSecurity?: boolean } = {},
  ): Promise<{
    checkRes: Awaited<ReturnType<WalnutApiClient['root']>>
    bindRes: Awaited<ReturnType<WalnutApiClient['root']>>
  }> {
    const checkRes = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/check/emailAddress/login'),
      { identifier: email },
    )
    expectOk(checkRes, `identity check ${email}`)

    const code = await verifyCodeService.getVerifyCodeForAuthUserCache(
      session.tokens.userId,
      email,
      'identity:login',
    )
    const bindRes = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/bind/emailAddress/login'),
      {
        identifier: email,
        verifyCode: String(code),
        setAsSecurity: options.setAsSecurity === true,
      },
    )
    return { checkRes, bindRes }
  }

  beforeAll(async () => {
    app = await createApiApp()
    anonApi = await WalnutApiClient.create(app)
    deviceIds.push(anonApi.deviceId)

    userShared = app.get(SysUserSharedService)
    identityShared = app.get(SysUserIdentitySharedService)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)
    cacheMfaService = app.get(AppTechCacheMfaService)
    redis = app.get(AppTechRedisService).getClient()

    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ sendLimit: 100 }),
    })

    policyFixture = await createAuthPolicyFixture({
      pg: pg(),
      invalidate: (realm, clientType) =>
        app.get(AuthClientPolicyService).invalidate(realm, clientType),
    })

    appUserA = await createAppUser('au19-a')
    appUserB = await createAppUser('au19-b')
    appUserC = await createAppUser('au19-c')
    appUserFlow = await createAppUser('au19-flow')
    appUserOAuth = await createAppUser('au19-oauth')
    appUserProfile = await createAppUser('au19-profile')
    appUserMfa = await createAppUser('au19-mfa')
    appUserMfaStatus = await createAppUser('au19-mfa-status')

    adminFixture = await registerRootUserFixture(app, pg(), `au19-admin-${seed8}`)
    createdUserIds.push(adminFixture.userId)
    adminEmail = makeEmail('admin')
    await identityShared.createIdentity(adminFixture.userId, 'emailAddress', 'login', adminEmail)
    await pg().query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [adminFixture.userId],
    )
  })

  afterEach(async () => {
    await policyFixture.reset()
    for (const key of sensitiveKeys) {
      await redis.del(key)
    }
    sensitiveKeys.clear()
    vi.restoreAllMocks()
    await clearThrottlerState(app)
  })

  afterAll(async () => {
    if (restoreSettings !== null) await restoreSettings()
    if (app !== undefined) {
      if (policyFixture !== undefined) await policyFixture.reset()
      if (createdUserIds.length > 0) {
        const ids = [createdUserIds, [adminFixture?.userId ?? '']].flat().filter((id) => id !== '')
        await pg().query('DELETE FROM sys_user_oauth WHERE user_id = ANY($1::uuid[])', [ids])
        await pg().query('DELETE FROM sys_user_mfa WHERE user_id = ANY($1::uuid[])', [ids])
        await pg().query('DELETE FROM sys_user_identity WHERE user_id = ANY($1::uuid[])', [ids])
        await pg().query('DELETE FROM sys_user_preference WHERE user_id = ANY($1::uuid[])', [ids])
        await pg().query('DELETE FROM sys_user_role WHERE user_id = ANY($1::uuid[])', [ids])
        await pg().query('DELETE FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])', [ids])
        await pg().query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [ids])
      }
      if (adminFixture !== undefined) {
        await cleanupRootUserFixture(pg(), adminFixture)
      }
      if (deviceIds.length > 0) {
        await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      }
      await anonApi.cleanupWalnutCacheKeys(
        seed8,
        ...deviceIds,
        ...createdUserIds,
        adminFixture?.userId ?? '',
        ...emails,
      )
      await app.close()
    }
  })

  // ─── 账号互联：边界 / 认证 / 冲突 / 并发 / keep-one ─────────────────────────

  it('匿名 40101；app 会话可自助（资料 / 身份状态 / MFA 状态），管理面仍 40122', async () => {
    const anonRes = await anonApi.anon('GET', anonApi.apiPath('/system/user/identity/status/login'))
    expect(bodyOf(anonRes).code).toBe(CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)

    const session = await loginAppUser(appUserA)
    expect(session.payload.realm).toBe(Realm.APP)
    expect(session.payload.ct).toBe(ClientType.ADMIN_WEB)
    expect(session.payload.mfaSetupRequired).toBe(false)

    const statusRes = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/identity/status/login'),
    )
    expectOk(statusRes, 'app identity status')
    const profileRes = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/me/profile'),
    )
    expectOk(profileRes, 'app me profile')

    // 管理面端点对 app realm 关闭（权限 / realm 任一闸拒绝，绝不 20000）
    const adminOnly = await session.client.root(
      'GET',
      session.client.apiPath('/system/auth/policy/admin/admin-web'),
    )
    expect([CODE.UNAUTHORIZED_CLIENT_NOT_ALLOWED, CODE.UNAUTHORIZED_NO_PERMISSION]).toContain(
      bodyOf(adminOnly).code,
    )
  })

  it('app 身份绑定（手机号）：规范化 check → 错码 40000 不成行 → 正确码 bind 落 login+security 行 + 审计无 PII', async () => {
    const session = await loginAppUser(appUserA)
    mockAliyunSmsVerify()
    const phone = makePhone('link')
    const normalizedPhone = identityShared.normalizeLoginValue('phoneNumber', phone)

    const checkRes = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/check/phoneNumber/login'),
      { identifier: `+86 ${phone}` },
    )
    expectOk(checkRes, 'identity check phone')

    await seedPhoneBizId(appUserA.userId, normalizedPhone, 'biz-au19-link')

    const wrongBind = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/bind/phoneNumber/login'),
      { identifier: `+86 ${phone}`, verifyCode: '000000', setAsSecurity: true },
    )
    expect(bodyOf(wrongBind).code).toBe(CODE.BAD_REQUEST)

    const beforeRows: Array<{ c: number }> = await pg().query(
      `SELECT count(*)::int AS c FROM sys_user_identity
        WHERE user_id = $1 AND type = 'phoneNumber' AND purpose = 'login'`,
      [appUserA.userId],
    )
    expect(beforeRows[0]?.c).toBe(0)

    const auditSpy = vi.spyOn(AuthAuditService.prototype, 'emit')
    const bindRes = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/bind/phoneNumber/login'),
      {
        identifier: `+86 ${phone}`,
        verifyCode: '123456',
        setAsSecurity: true,
      },
    )
    expectOk(bindRes, 'identity bind phone')
    expect(bodyOf<boolean>(bindRes).data).toBe(true)

    const rows: Array<{ purpose: string; verified: boolean }> = await pg().query(
      `SELECT purpose, verified FROM sys_user_identity
        WHERE user_id = $1 AND type = 'phoneNumber' ORDER BY purpose`,
      [appUserA.userId],
    )
    expect(rows.some((row) => row.purpose === 'login' && row.verified)).toBe(true)
    expect(rows.some((row) => row.purpose === 'security' && row.verified)).toBe(true)

    // 新增登录方式不 bump av：现有 AT 仍可用（仅清权限快照）。
    const statusAfter = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/identity/status/login'),
    )
    expectOk(statusAfter, 'identity status with same AT after bind')

    const auditEvents = auditSpy.mock.calls
      .map(([event]) => event as unknown as Record<string, unknown>)
      .filter((event) => event.type === 'identity_link')
    expect(auditEvents.length).toBeGreaterThanOrEqual(1)
    const linkEvent = auditEvents[auditEvents.length - 1]!
    expect(linkEvent).toMatchObject({
      outcome: 'success',
      userId: appUserA.userId,
      realm: Realm.APP,
      clientType: ClientType.ADMIN_WEB,
      reason: 'identity-bind',
      meta: { identityType: 'phoneNumber', purpose: 'login', setAsSecurity: true },
    })
    expect(JSON.stringify(linkEvent)).not.toContain(normalizedPhone)
    expect(JSON.stringify(linkEvent)).not.toContain(phone)
  })

  it('跨用户 / 跨 realm 标识冲突：check 同形接受（防枚举），bind 原子拒绝 40000 不落行；password → 40099', async () => {
    // 管理域用户持有该手机号；app 用户 check 不再泄露占用，带正确短信码 bind 仍被原子拒绝
    const adminPhone = makePhone('admin')
    await identityShared.createIdentity(adminFixture.userId, 'phoneNumber', 'login', adminPhone)
    await pg().query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type = 'phoneNumber' AND purpose = 'login'`,
      [adminFixture.userId],
    )
    const normalizedAdminPhone = identityShared.normalizeLoginValue('phoneNumber', adminPhone)

    mockAliyunSmsVerify()
    const session = await loginAppUser(appUserB)

    const checkOwned = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/check/phoneNumber/login'),
      { identifier: `+86 ${adminPhone}` },
    )
    // 防枚举：已占用值与新值同形返回 20000 + true（不泄露归属、不发真码）
    expectOk(checkOwned, 'identity check used phone stays accepted')
    expect(bodyOf<boolean>(checkOwned).data).toBe(true)

    await seedPhoneBizId(appUserB.userId, normalizedAdminPhone, 'biz-au19-collision')
    const bindOwned = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/bind/phoneNumber/login'),
      {
        identifier: `+86 ${adminPhone}`,
        verifyCode: '123456',
        setAsSecurity: false,
      },
    )
    expect(bodyOf(bindOwned).code).toBe(CODE.BAD_REQUEST)

    const rowsAfterOwned: Array<{ c: number }> = await pg().query(
      `SELECT count(*)::int AS c FROM sys_user_identity
        WHERE user_id = $1 AND type = 'phoneNumber' AND purpose = 'login'`,
      [appUserB.userId],
    )
    expect(rowsAfterOwned[0]?.c).toBe(0)

    const passwordCheck = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/check/password/login'),
      { identifier: 'whatever' },
    )
    expect(bodyOf(passwordCheck).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)
  })

  it('app realm 身份 check：同样受通道开关 / 滥用冷却闸门约束（双域同口径）', async () => {
    const session = await loginAppUser(appUserB)
    const email = makeEmail('app-gate')

    await clearOtpSendQuota(app)
    const first = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/check/emailAddress/login'),
      { identifier: email },
    )
    expectOk(first, 'app identity check #1')
    expect(bodyOf<boolean>(first).data).toBe(true)

    const second = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/check/emailAddress/login'),
      { identifier: email },
    )
    expect(bodyOf(second).code).toBe(CODE.TOO_MANY_REQUESTS_RATE_LIMITED)
    expect((bodyOf<{ meta?: { dimension?: string } }>(second).meta ?? {}).dimension).toBe(
      'cooldown',
    )

    await clearOtpSendQuota(app)
    const restoreDisabled = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ sendEnable: 0 }),
    })
    try {
      const disabled = await session.client.root(
        'POST',
        session.client.apiPath('/system/user/identity/check/emailAddress/login'),
        { identifier: makeEmail('app-gate-disabled') },
      )
      expect(bodyOf(disabled).code).toBe(CODE.SERVICE_UNAVAILABLE_ENDPOINT_DOWN)
    } finally {
      await restoreDisabled()
    }
  })

  it('并发绑定同一 canonical 标识：advisory lock + 23505 翻译 → 恰一 20000 / 另一 40000，无 50000', async () => {
    mockAliyunSmsVerify()
    const sessionB = await loginAppUser(appUserB)
    const sessionC = await loginAppUser(appUserC)
    const racePhone = makePhone('race')
    const normalizedPhone = identityShared.normalizeLoginValue('phoneNumber', racePhone)

    await seedPhoneBizId(appUserB.userId, normalizedPhone, `biz-race-b-${seed8}`)
    await seedPhoneBizId(appUserC.userId, normalizedPhone, `biz-race-c-${seed8}`)

    const [resB, resC] = await Promise.all([
      sessionB.client.root(
        'POST',
        sessionB.client.apiPath('/system/user/identity/bind/phoneNumber/login'),
        {
          identifier: racePhone,
          verifyCode: '123456',
          setAsSecurity: false,
        },
      ),
      sessionC.client.root(
        'POST',
        sessionC.client.apiPath('/system/user/identity/bind/phoneNumber/login'),
        {
          identifier: racePhone,
          verifyCode: '123456',
          setAsSecurity: false,
        },
      ),
    ])

    const codes = [bodyOf(resB).code, bodyOf(resC).code].sort((a, b) => a - b)
    expect(codes).toEqual([CODE.SUCCESS, CODE.BAD_REQUEST])

    const valueHash = identityShared.generateValueHash(normalizedPhone)
    const rows: Array<{ user_id: string }> = await pg().query(
      `SELECT user_id FROM sys_user_identity
        WHERE type = 'phoneNumber' AND purpose = 'login' AND value_hash = $1`,
      [valueHash],
    )
    expect(rows).toHaveLength(1)
    expect([appUserB.userId, appUserC.userId]).toContain(rows[0]?.user_id)
  })

  it('未验证身份：update 改值回 verified=false → 旧 AT 40120 刷新自愈；send-code/verify 错码拒绝、对码 verified=true', async () => {
    const session = await loginAppUser(appUserFlow)
    const newEmail = makeEmail('flow-new')

    // keep-one：改值会把 verified 置 false —— 该用户需保留另一可用登录方式才允许改绑。
    // 临时挂一条启用 OAuth 兜底，验证完成后删除（后续 keep-one 用例要求仅剩 email）。
    const fallbackProviderId = `ghp_flow_fallback_${randomUUID().replaceAll('-', '').slice(0, 16)}`
    await pg().query(
      `INSERT INTO sys_user_oauth (user_id, provider, provider_id, status)
       VALUES ($1, 'github', $2, true)`,
      [appUserFlow.userId, fallbackProviderId],
    )

    await grantSensitive(appUserFlow.userId, session.client.deviceId)
    let updateRes: Awaited<ReturnType<typeof session.client.root>>
    try {
      updateRes = await session.client.root(
        'PUT',
        session.client.apiPath('/system/user/identity/update/emailAddress/login'),
        { value: newEmail },
      )
      expectOk(updateRes, 'identity update email')
      expect(bodyOf<boolean>(updateRes).data).toBe(true)
    } finally {
      await pg().query(`DELETE FROM sys_user_oauth WHERE user_id = $1 AND provider_id = $2`, [
        appUserFlow.userId,
        fallbackProviderId,
      ])
    }

    const staleRes = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/identity/status/login'),
    )
    expect(bodyOf(staleRes).code).toBe(CODE.UNAUTHORIZED_AUTHZ_VERSION_STALE)

    await refreshSession(session)

    const rowAfterUpdate: Array<{ verified: boolean }> = await pg().query(
      `SELECT verified FROM sys_user_identity
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [appUserFlow.userId],
    )
    expect(rowAfterUpdate[0]?.verified).toBe(false)

    const sendRes = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/send-code/emailAddress/login'),
    )
    expectOk(sendRes, 'identity send-code unverified email')

    const code = await verifyCodeService.getVerifyCodeForAuthUserCache(
      appUserFlow.userId,
      newEmail,
      'identity:login',
    )
    expect(String(code)).toMatch(/^\d{6}$/)

    const badVerify = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/verify/emailAddress/login'),
      { verifyCode: '000000' },
    )
    expect(bodyOf(badVerify).code).toBe(CODE.BAD_REQUEST)

    const okVerify = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/verify/emailAddress/login'),
      { verifyCode: String(code) },
    )
    expectOk(okVerify, 'identity verify unverified email')
    const rowAfterVerify: Array<{ verified: boolean }> = await pg().query(
      `SELECT verified FROM sys_user_identity
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [appUserFlow.userId],
    )
    expect(rowAfterVerify[0]?.verified).toBe(true)
    // 后续 keep-one 用例要登录该用户：登录标识已改为 newEmail
    appUserFlow.email = newEmail
  })

  it('keep-one：唯一登录方式不可解绑；绑定第二方式后可解绑（旧 AT 40120 刷新自愈）；再解绑 40401', async () => {
    const session = await loginAppUser(appUserFlow)

    await grantSensitive(appUserFlow.userId, session.client.deviceId)
    const onlyUnbind = await session.client.root(
      'DELETE',
      session.client.apiPath('/system/user/identity/unbind/emailAddress/login'),
    )
    expect(bodyOf(onlyUnbind).code).toBe(CODE.BAD_REQUEST)
    expect((bodyOf(onlyUnbind) as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.unbindAtLeastOneLoginMethodRequired',
    )

    mockAliyunSmsVerify()
    const phone = makePhone('flow')
    const normalizedPhone = identityShared.normalizeLoginValue('phoneNumber', phone)
    const checkPhone = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/check/phoneNumber/login'),
      { identifier: phone },
    )
    expectOk(checkPhone, 'identity check phone')
    await seedPhoneBizId(appUserFlow.userId, normalizedPhone, 'biz-au19-flow')
    const bindPhone = await session.client.root(
      'POST',
      session.client.apiPath('/system/user/identity/bind/phoneNumber/login'),
      { identifier: phone, verifyCode: '123456', setAsSecurity: true },
    )
    expectOk(bindPhone, 'identity bind phone')

    await grantSensitive(appUserFlow.userId, session.client.deviceId)
    const unbindPhone = await session.client.root(
      'DELETE',
      session.client.apiPath('/system/user/identity/unbind/phoneNumber/login'),
    )
    expectOk(unbindPhone, 'identity unbind phone')

    const staleRes = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/identity/status/login'),
    )
    expect(bodyOf(staleRes).code).toBe(CODE.UNAUTHORIZED_AUTHZ_VERSION_STALE)

    await refreshSession(session)
    const statusRes = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/identity/status/login'),
    )
    const status = bodyOf<{ phoneNumber: { bound: boolean } }>(statusRes).data
    expect(status.phoneNumber.bound).toBe(false)

    const missingUnbind = await session.client.root(
      'DELETE',
      session.client.apiPath('/system/user/identity/unbind/phoneNumber/login'),
    )
    expect(bodyOf(missingUnbind).code).toBe(CODE.NOT_FOUND_DATA_NOT_FOUND)
  })

  it('keep-one：停用 / 改值最后一种可用登录方式 → 40000（updateStatus / update 都受保护）', async () => {
    const user = await createAppUser('au19-keep-last')
    const session = await loginAppUser(user)
    await grantSensitive(user.userId, session.client.deviceId)

    const restore = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ sendLimit: 100 }),
    })
    try {
      // updateStatus 停用最后一种登录方式
      const disableStatus = await session.client.root(
        'PUT',
        session.client.apiPath('/system/user/identity/status/emailAddress/login'),
        { status: false },
      )
      expect(bodyOf(disableStatus).code).toBe(CODE.BAD_REQUEST)
      expect((bodyOf(disableStatus) as unknown as { _devMsg?: string })._devMsg).toBe(
        'business.auth.unbindAtLeastOneLoginMethodRequired',
      )

      // update 里传 status=false 同样被拦
      const disableUpdate = await session.client.root(
        'PUT',
        session.client.apiPath('/system/user/identity/update/emailAddress/login'),
        { status: false },
      )
      expect(bodyOf(disableUpdate).code).toBe(CODE.BAD_REQUEST)

      // update 改值会让 verified 归 false（等于让最后一种登录方式失效）→ 同样被拦
      const changeValue = await session.client.root(
        'PUT',
        session.client.apiPath('/system/user/identity/update/emailAddress/login'),
        { value: makeEmail('keep-last-value') },
      )
      expect(bodyOf(changeValue).code).toBe(CODE.BAD_REQUEST)
    } finally {
      await restore()
    }

    const rows: Array<{ status: boolean; verified: boolean; masked_value: string }> =
      await pg().query(
        `SELECT status, verified, masked_value FROM sys_user_identity
          WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
        [user.userId],
      )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.status).toBe(true)
    expect(rows[0]?.verified).toBe(true)
    expect(rows[0]?.masked_value).toBeTruthy()
  })

  it('keep-one：未验证 / 非 OPAQUE 凭据不计入可兜底登录方式（仍拦住解绑 / 停用 / 改值）', async () => {
    const user = await createAppUser('au19-keep-unverified')
    const unverifiedPhone = makePhone('keep-unverified')
    await identityShared.createIdentity(user.userId, 'phoneNumber', 'login', unverifiedPhone)
    await identityShared.createIdentity(user.userId, 'password', 'login', 'legacy-not-opaque-hash')

    const session = await loginAppUser(user)
    await grantSensitive(user.userId, session.client.deviceId)

    const unbindEmail = await session.client.root(
      'DELETE',
      session.client.apiPath('/system/user/identity/unbind/emailAddress/login'),
    )
    expect(bodyOf(unbindEmail).code).toBe(CODE.BAD_REQUEST)

    const disableEmail = await session.client.root(
      'PUT',
      session.client.apiPath('/system/user/identity/update/emailAddress/login'),
      { status: false },
    )
    expect(bodyOf(disableEmail).code).toBe(CODE.BAD_REQUEST)

    const changeEmail = await session.client.root(
      'PUT',
      session.client.apiPath('/system/user/identity/update/emailAddress/login'),
      { value: makeEmail('keep-unverified-new') },
    )
    expect(bodyOf(changeEmail).code).toBe(CODE.BAD_REQUEST)

    const emailRows: Array<{ status: boolean; verified: boolean }> = await pg().query(
      `SELECT status, verified FROM sys_user_identity
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [user.userId],
    )
    expect(emailRows[0]).toEqual({ status: true, verified: true })

    // 未验证 phone 行本身不是可用登录方式：移除它不违反 keep-one（email 仍在）
    const unbindUnverified = await session.client.root(
      'DELETE',
      session.client.apiPath('/system/user/identity/unbind/phoneNumber/login'),
    )
    expectOk(unbindUnverified, 'unbind unverified non-usable identity')
  })

  it('OAuth 绑定：列表脱敏；无敏感授权 40119；解绑支持 keep-one（另一 OAuth/身份兜底）、审计无原文、bump av', async () => {
    const providerId = `ghp_au19_secret_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    await pg().query(
      `INSERT INTO sys_user_oauth (user_id, provider, provider_id, status)
       VALUES ($1, 'github', $2, true)`,
      [appUserOAuth.userId, providerId],
    )

    const session = await loginAppUser(appUserOAuth)
    const listRes = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/identity/oauth/list'),
    )
    expectOk(listRes, 'oauth list')
    const list = bodyOf<{
      data: Array<{
        id: string
        provider: string
        providerIdMasked: string
        status: boolean
        createdAt: string
        updatedAt: string
      }>
      total: number
    }>(listRes).data
    expect(list.total).toBe(1)
    expect(list.data).toHaveLength(1)
    expect(list.data[0]).toMatchObject({
      provider: 'github',
      providerIdMasked: `${providerId.slice(0, 4)}***${providerId.slice(-4)}`,
      status: true,
    })
    expect(JSON.stringify(list)).not.toContain(providerId)

    session.client.enableSensitiveAutoStepUp(false)
    let noSensitive: Awaited<ReturnType<WalnutApiClient['root']>>
    try {
      noSensitive = await session.client.root(
        'DELETE',
        session.client.apiPath('/system/user/identity/oauth/unbind/github'),
      )
    } finally {
      session.client.enableSensitiveAutoStepUp(true)
    }
    expect(bodyOf(noSensitive).code).toBe(CODE.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED)

    // 唯一身份邮箱 + GitHub：解绑邮箱应被允许（OAuth 是另一可用登录方式）
    await grantSensitive(appUserOAuth.userId, session.client.deviceId)
    const unbindEmail = await session.client.root(
      'DELETE',
      session.client.apiPath('/system/user/identity/unbind/emailAddress/login'),
    )
    expectOk(unbindEmail, 'unlink email while OAuth fallback exists')
    await refreshSession(session)

    // 只剩 GitHub 一个登录方式时解绑 GitHub → keep-one 40000
    await grantSensitive(appUserOAuth.userId, session.client.deviceId)
    const lastMethod = await session.client.root(
      'DELETE',
      session.client.apiPath('/system/user/identity/oauth/unbind/github'),
    )
    expect(bodyOf(lastMethod).code).toBe(CODE.BAD_REQUEST)
    expect((bodyOf(lastMethod) as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.unbindAtLeastOneLoginMethodRequired',
    )

    // 补一个邮箱登录方式后，解绑 GitHub 成功：审计只记 provider、不记 providerId
    const secondEmail = makeEmail('oauth-fallback')
    const { bindRes: bindSecond } = await bindEmail(session, secondEmail)
    expectOk(bindSecond, 'bind fallback email before oauth unbind')

    const auditSpy = vi.spyOn(AuthAuditService.prototype, 'emit')
    await grantSensitive(appUserOAuth.userId, session.client.deviceId)
    const unbindOAuth = await session.client.root(
      'DELETE',
      session.client.apiPath('/system/user/identity/oauth/unbind/github'),
    )
    expectOk(unbindOAuth, 'unbind oauth with fallback identity')
    expect(bodyOf<boolean>(unbindOAuth).data).toBe(true)

    const auditEvents = auditSpy.mock.calls
      .map(([event]) => event as unknown as Record<string, unknown>)
      .filter((event) => event.type === 'identity_unlink' && event.reason === 'oauth-unbind')
    expect(auditEvents).toHaveLength(1)
    expect(auditEvents[0]).toMatchObject({
      outcome: 'success',
      userId: appUserOAuth.userId,
      realm: Realm.APP,
      meta: { provider: 'github' },
    })
    expect(JSON.stringify(auditEvents[0])).not.toContain(providerId)

    const staleRes = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/identity/oauth/list'),
    )
    expect(bodyOf(staleRes).code).toBe(CODE.UNAUTHORIZED_AUTHZ_VERSION_STALE)
    await refreshSession(session)
    const emptyRes = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/identity/oauth/list'),
    )
    const emptyList = bodyOf<{ data: unknown[]; total: number }>(emptyRes).data
    expect(emptyList.total).toBe(0)
    expect(emptyList.data).toEqual([])

    await grantSensitive(appUserOAuth.userId, session.client.deviceId)
    const invalidProvider = await session.client.root(
      'DELETE',
      session.client.apiPath('/system/user/identity/oauth/unbind/unknown-provider'),
    )
    expect(bodyOf(invalidProvider).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)
  })

  it('visitor 只读：读身份状态 20000，写身份 / 写资料 / 注册 WebAuthn → 40105', async () => {
    const visitorRoles: Array<{ id: string }> = await pg().query(
      `SELECT id FROM sys_role WHERE role_name = 'visitor' AND realm = 'admin' LIMIT 1`,
    )
    const visitorRoleId = visitorRoles[0]?.id
    expect(visitorRoleId).toBeDefined()

    await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [adminFixture.userId])
    await pg().query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      adminFixture.userId,
      visitorRoleId,
    ])
    await pg().query(
      `UPDATE sys_user SET role_mode = 'switchable', current_role_id = $2 WHERE id = $1`,
      [adminFixture.userId, visitorRoleId],
    )

    await clearThrottlerState(app)
    const visitorClient = await createClient()
    const tokens = await performHttpOpaqueLogin(visitorClient, app, adminFixture)
    visitorClient.setAuth(tokens)
    await visitorClient.seedMfaVerifiedCache(adminFixture.userId)

    const readRes = await visitorClient.root(
      'GET',
      visitorClient.apiPath('/system/user/identity/status/login'),
    )
    expectOk(readRes, 'visitor read identity status')

    const writeCheck = await visitorClient.root(
      'POST',
      visitorClient.apiPath('/system/user/identity/check/emailAddress/login'),
      { identifier: makeEmail('visitor-write') },
    )
    expect(bodyOf(writeCheck).code).toBe(CODE.UNAUTHORIZED_NO_PERMISSION)

    const writeProfile = await visitorClient.root(
      'PUT',
      visitorClient.apiPath('/system/user/me/profile'),
      { nickName: 'visitor-should-not-write' },
    )
    expect(bodyOf(writeProfile).code).toBe(CODE.UNAUTHORIZED_NO_PERMISSION)

    const webauthnBind = await visitorClient.root(
      'POST',
      visitorClient.apiPath('/system/user/mfa/webauthn/register/options'),
      { name: 'visitor-key' },
    )
    expect(bodyOf(webauthnBind).code).toBe(CODE.UNAUTHORIZED_NO_PERMISSION)

    // TOTP 写操作同样 VisitorDeny：未挂权限点的自助写也不向只读访客开放
    const totpStatus = await visitorClient.root(
      'PUT',
      visitorClient.apiPath('/system/user/mfa/totp/status'),
      { status: false },
    )
    expect(bodyOf(totpStatus).code).toBe(CODE.UNAUTHORIZED_NO_PERMISSION)

    const totpGenerate = await visitorClient.root(
      'POST',
      visitorClient.apiPath('/system/user/mfa/totp/generate'),
      {},
    )
    expect(bodyOf(totpGenerate).code).toBe(CODE.UNAUTHORIZED_NO_PERMISSION)

    const totpUnbind = await visitorClient.root(
      'DELETE',
      visitorClient.apiPath('/system/user/mfa/totp/unbind'),
    )
    expect(bodyOf(totpUnbind).code).toBe(CODE.UNAUTHORIZED_NO_PERMISSION)

    const totpRegenerate = await visitorClient.root(
      'POST',
      visitorClient.apiPath('/system/user/mfa/totp/backup-codes/regenerate'),
      { reauthToken: 'visitor-ticket', code: '123456' },
    )
    expect(bodyOf(totpRegenerate).code).toBe(CODE.UNAUTHORIZED_NO_PERMISSION)
  })

  // ─── 资料扩展（age + 极端输入） ─────────────────────────────────────────────

  it('app 资料扩展：age 边界 / 清空 / 头像协议/路径 / 超长与控制字符全部受控', async () => {
    const session = await loginAppUser(appUserProfile)
    const url = () => session.client.apiPath('/system/user/me/profile')

    const valid = await session.client.root('PUT', url(), {
      nickName: 'n'.repeat(64),
      description: 'd'.repeat(500),
      avatar: 'https://cdn.example.com/avatar.png',
      age: 150,
      gender: '2',
    })
    expectOk(valid, 'profile valid extremes')
    const validRow = bodyOf<{
      nickName: string | null
      description: string | null
      avatar: string | null
      age: number | null
      gender: number
    }>(valid).data
    expect(validRow).toMatchObject({
      nickName: 'n'.repeat(64),
      description: 'd'.repeat(500),
      avatar: 'https://cdn.example.com/avatar.png',
      age: 150,
      gender: 2,
    })

    const clear = await session.client.root('PUT', url(), {
      nickName: 'plain',
      description: null,
      avatar: '/avatars/local.png',
      age: null,
    })
    expectOk(clear, 'profile clear nullable fields')

    const readRes = await session.client.root('GET', url())
    const readRow = bodyOf<{
      nickName: string | null
      description: string | null
      avatar: string | null
      age: number | null
      userName: string
    }>(readRes).data
    expect(readRow).toMatchObject({
      nickName: 'plain',
      description: null,
      avatar: '/avatars/local.png',
      age: null,
      userName: appUserProfile.userName,
    })

    const invalidPayloads: Array<[string, Record<string, unknown>]> = [
      ['age 0', { nickName: 'ok', age: 0 }],
      ['age 151', { nickName: 'ok', age: 151 }],
      ['age float', { nickName: 'ok', age: 1.5 }],
      ['age string', { nickName: 'ok', age: '30' }],
      ['nickName over max', { nickName: 'n'.repeat(65) }],
      ['description over max', { nickName: 'ok', description: 'd'.repeat(501) }],
      ['avatar over max', { nickName: 'ok', avatar: 'a'.repeat(1025) }],
      ['nickName control char', { nickName: 'bad\u0000name' }],
      ['avatar javascript url', { nickName: 'ok', avatar: 'javascript:alert(1)' }],
      ['avatar protocol-relative', { nickName: 'ok', avatar: '//evil.example/x.png' }],
      ['forbidden userName', { nickName: 'ok', userName: 'hacked' }],
      ['forbidden userId', { nickName: 'ok', userId: randomUUID() }],
      ['forbidden mfaSetup', { nickName: 'ok', mfaSetup: true }],
    ]

    for (const [label, payload] of invalidPayloads) {
      const res = await session.client.root('PUT', url(), payload)
      expect(bodyOf(res).code, `${label} should be 40099`).toBe(CODE.BAD_REQUEST_DATA_ERROR)
    }

    // gender 是 NOT NULL 列，显式 null 不能穿到 DB（否则 500）→ 受控 40000
    const genderNull = await session.client.root('PUT', url(), {
      nickName: 'ok',
      gender: null,
    })
    expect(bodyOf(genderNull).code).toBe(CODE.BAD_REQUEST)
    expect((bodyOf(genderNull) as unknown as { _devMsg?: string; msg?: string }).msg).toBeTruthy()

    // 无效输入不落库：仍保留上一次有效读回
    const readAfter = await session.client.root('GET', url())
    const afterRow = bodyOf<{ nickName: string | null; age: number | null; userName: string }>(
      readAfter,
    ).data
    expect(afterRow).toMatchObject({
      nickName: 'plain',
      age: null,
      userName: appUserProfile.userName,
    })
  })

  // ─── app MFA：策略 / guard / 端点 / ticket 一次性 ───────────────────────────

  it('app 默认策略不强制 MFA：claim mfaSetupRequired=false，身份 / 资料 / MFA 自助端点均可用', async () => {
    const session = await loginAppUser(appUserMfa)
    expect(session.payload.mfaSetupRequired).toBe(false)

    expectOk(
      await session.client.root('GET', session.client.apiPath('/system/user/me/profile')),
      'app profile without MFA policy',
    )
    const mfaStatus = await session.client.root('GET', session.client.apiPath('/auth/mfa/status'))
    expectOk(mfaStatus, 'app auth mfa status')
    expect(bodyOf<Array<{ type: string; enabled: boolean }>>(mfaStatus).data).toEqual([
      { type: 'totp', enabled: false },
      { type: 'webauthn', enabled: false },
    ])

    const meMfa = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/me/mfa-status'),
    )
    expectOk(meMfa, 'app me mfa status')
    expect(bodyOf(meMfa).data).toEqual({
      totp: { status: false, verified: false },
      webauthn: { status: false, verified: false },
    })

    const webauthnList = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/mfa/webauthn/list'),
    )
    expectOk(webauthnList, 'app webauthn list')
    expect(bodyOf<{ items: unknown[] }>(webauthnList).data.items).toEqual([])

    // 无 ticket 的 MFA verify 不能凭 cookie/AT 直接通过
    const noTicketVerify = await session.client.root(
      'POST',
      session.client.apiPath('/auth/mfa/verify'),
      { trusted: false },
    )
    expect(bodyOf(noTicketVerify).code).toBe(CODE.UNAUTHORIZED_MFA_VERIFY_FAILED)
  })

  it('app 策略 require_mfa_setup / require_mfa：claim + guard 40114/40115 + verified 缓存放行', async () => {
    // 1) require_mfa_setup=true（require_mfa=false）：未绑定 MFA → 40114，MFAFree 端点仍可用
    await policyFixture.setColumns(Realm.APP, ClientType.ADMIN_WEB, {
      require_mfa: false,
      require_mfa_setup: true,
    })
    const setupSession = await loginAppUser(appUserMfa)
    expect(setupSession.payload.mfaSetupRequired).toBe(true)
    const setupBlocked = await setupSession.client.root(
      'GET',
      setupSession.client.apiPath('/system/user/me/profile'),
    )
    expect(bodyOf(setupBlocked).code).toBe(CODE.UNAUTHORIZED_MFA_REQUIRED)

    const freeStatus = await setupSession.client.root(
      'GET',
      setupSession.client.apiPath('/auth/mfa/status'),
    )
    expectOk(freeStatus, 'MFAFree status while setup required')

    // 2) 用户已设 mfa_setup=true + require_mfa=true：登录后未验证 → 40115；写 verified 缓存后 20000
    await policyFixture.setColumns(Realm.APP, ClientType.ADMIN_WEB, {
      require_mfa: true,
      require_mfa_setup: false,
    })
    await pg().query('UPDATE sys_user SET mfa_setup = true WHERE id = $1', [appUserMfa.userId])

    const verifySession = await loginAppUser(appUserMfa)
    expect(verifySession.payload.mfaSetup).toBe(true)
    expect(verifySession.payload.mfaVerified).toBe(false)
    expect(verifySession.payload.mfaSetupRequired).toBe(true)

    const verifyBlocked = await verifySession.client.root(
      'GET',
      verifySession.client.apiPath('/system/user/me/profile'),
    )
    expect(bodyOf(verifyBlocked).code).toBe(CODE.UNAUTHORIZED_MFA_VERIFY_FAILED)

    await verifySession.client.seedMfaVerifiedCache(appUserMfa.userId)
    const verifiedRes = await verifySession.client.root(
      'GET',
      verifySession.client.apiPath('/system/user/me/profile'),
    )
    expectOk(verifiedRes, 'app profile after verified cache')

    // 策略行按 (realm, clientType) 隔离：另一 app 载体不受 admin-web 行影响
    await policyFixture.setColumns(Realm.APP, ClientType.MINIAPP, {
      require_mfa: false,
      require_mfa_setup: false,
    })
    const miniappPolicy = await app
      .get(AuthClientPolicyService)
      .resolve(Realm.APP, ClientType.MINIAPP)
    expect(miniappPolicy.requireMfa).toBe(false)
    expect(miniappPolicy.requireMfaSetup).toBe(false)
  })

  it('app MFA verify ticket 一次性：有效 ticket 成功并轮换；重放同 ticket 40115；MFA 状态反映已绑定因子', async () => {
    await policyFixture.setColumns(Realm.APP, ClientType.ADMIN_WEB, {
      require_mfa: true,
      require_mfa_setup: false,
    })
    await pg().query('UPDATE sys_user SET mfa_setup = true WHERE id = $1', [appUserMfa.userId])
    await pg().query(
      `INSERT INTO sys_user_mfa (user_id, type, device_id, name, status)
       VALUES ($1, 'totp', $2, 'au19-mfa', true)`,
      [appUserMfa.userId, anonApi.deviceId],
    )

    const session = await loginAppUser(appUserMfa)
    const sid = String(session.payload.sid ?? '')
    expect(sid).not.toBe('')

    await cacheMfaService.setVerificationTicket(appUserMfa.userId, session.client.deviceId, sid)

    const verifyRes = await session.client.root(
      'POST',
      session.client.apiPath('/auth/mfa/verify'),
      { trusted: false },
    )
    expectOk(verifyRes, 'app mfa verify with ticket')
    const rotated = bodyOf<{ accessToken: string }>(verifyRes).data
    expect(typeof rotated.accessToken).toBe('string')
    session.tokens = { ...session.tokens, accessToken: rotated.accessToken }
    session.client.setAuth(session.tokens)

    const afterVerify = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/me/profile'),
    )
    expectOk(afterVerify, 'app profile after mfa verify')

    const statusAfter = await session.client.root(
      'GET',
      session.client.apiPath('/system/user/me/mfa-status'),
    )
    const status = bodyOf<{ totp: { status: boolean; verified: boolean } }>(statusAfter).data
    expect(status.totp).toEqual({ status: true, verified: true })

    // ticket 已原子消费：重放同端点必须 40115，不能再次换发会话
    const replay = await session.client.root('POST', session.client.apiPath('/auth/mfa/verify'), {
      trusted: false,
    })
    expect(bodyOf(replay).code).toBe(CODE.UNAUTHORIZED_MFA_VERIFY_FAILED)
  })

  it('app realm 自助启停 TOTP：无管理面权限点也可用，停用仍需既有因子证明', async () => {
    await pg().query('UPDATE sys_user SET mfa_setup = true WHERE id = $1', [
      appUserMfaStatus.userId,
    ])
    await pg().query(
      `INSERT INTO sys_user_mfa (user_id, type, device_id, name, status)
       VALUES ($1, 'totp', $2, 'au19-mfa-status', true)`,
      [appUserMfaStatus.userId, anonApi.deviceId],
    )

    const session = await loginAppUser(appUserMfaStatus)
    const statusUrl = session.client.apiPath('/system/user/mfa/totp/status')
    const meStatusUrl = session.client.apiPath('/system/user/me/mfa-status')

    // 只有第一因子 AT、无既有因子证明：停用必须 40115 且行保持启用
    const deniedDisable = await session.client.root('PUT', statusUrl, { status: false })
    expect(bodyOf(deniedDisable).code).toBe(CODE.UNAUTHORIZED_MFA_VERIFY_FAILED)
    const rowsAfterDenied: Array<{ status: boolean }> = await pg().query(
      'SELECT status FROM sys_user_mfa WHERE user_id = $1 AND type = $2',
      [appUserMfaStatus.userId, 'totp'],
    )
    expect(rowsAfterDenied).toEqual([{ status: true }])

    await session.client.seedMfaVerifiedCache(appUserMfaStatus.userId)

    const disable = await session.client.root('PUT', statusUrl, { status: false })
    expectOk(disable, 'app realm self-service totp disable')
    expect(bodyOf(disable).data).toBe(true)

    const afterDisable = await session.client.root('GET', meStatusUrl)
    expectOk(afterDisable, 'app realm me mfa status after disable')
    expect(
      bodyOf<{ totp: { status: boolean; verified: boolean } }>(afterDisable).data.totp,
    ).toEqual({ status: false, verified: true })

    const enable = await session.client.root('PUT', statusUrl, { status: true })
    expectOk(enable, 'app realm self-service totp enable')
    expect(bodyOf(enable).data).toBe(true)

    const afterEnable = await session.client.root('GET', meStatusUrl)
    expectOk(afterEnable, 'app realm me mfa status after enable')
    expect(bodyOf<{ totp: { status: boolean; verified: boolean } }>(afterEnable).data.totp).toEqual(
      { status: true, verified: true },
    )
  })
})
