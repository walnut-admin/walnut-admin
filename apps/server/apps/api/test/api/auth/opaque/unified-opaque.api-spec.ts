import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Response as SuperTestResponse } from 'supertest'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { AuthOpaqueCoreService } from '@walnut-server/auth'
import { AppTechCacheVerifyCodeService } from '@walnut-server/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserSharedService,
} from '@walnut-server/identity'
import { digestLogIdentifier } from '@walnut-server/utils'
import { WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../../helpers/auth-login'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'
import { clearOtpSendQuota } from '../../helpers/otp-abuse'

/**
 * 统一 OPAQUE 登录（真实 HTTP + PG/Redis）：
 * - admin / app 双域：userName / 已验证邮箱 / 已验证短信手机号解析到 canonical userName；
 * - admin-web / admin-desktop / miniapp / mobile-app 四端（miniapp 经 WXWebAssembly 适配）；
 * - 非 opaque-v1（未知格式）行不按 OPAQUE 读取（40103）+ 状态 resetRequired + OTP 重置覆盖为 opaque-v1；
 * - 双域 OTP reauth → register / change-password（写 opaque-v1 + 全端下线）；
 * - 口令强度 k-anonymity API；旧 /auth/app/password/* 路由移除；审计 clientType/脱敏；
 * - 旧 /auth/opaque/user/login/* 仅 admin-web / admin-desktop 载体，不按账号类别拒绝。
 */

interface IAppUserFixture {
  userId: string
  userName: string
  email: string
  phone: string
  password: string
}

interface IOpaqueLoginInput {
  identifier: string
  identifierType?: 'userName' | 'email' | 'sms'
  password: string
}

const SEED = randomUUID().slice(0, 8)
const PASSWORD = `Unified-Opaque-${SEED}#42`
const NEW_PASSWORD = `Unified-Opaque-New-${SEED}#73`
const NEXT_PASSWORD = `Unified-Opaque-Next-${SEED}#97`

type Transport = (url: string, body: unknown) => Promise<SuperTestResponse>

function decodeJwt(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >
}

describe('统一 OPAQUE 登录 / 非 opaque 格式门禁 / 口令强度 API（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let adminWebClient: WalnutApiClient
  let desktopClient: WalnutApiClient
  let mobileNativeClient: WalnutApiClient
  let appWebClient: WalnutApiClient
  let nonOpaqueWebClient: WalnutApiClient
  let registerClient: WalnutApiClient
  let anonClient: WalnutApiClient

  let appName = ''
  let verifyCodeService: AppTechCacheVerifyCodeService
  let identityShared: SysUserIdentitySharedService
  let identityRepo: SysUserIdentityRepositoryService
  let opaqueCore: AuthOpaqueCoreService
  let userShared: SysUserSharedService

  let adminFixture: WalnutRootUserFixture | null = null
  let appUser: IAppUserFixture | null = null
  let nonOpaqueUser: IAppUserFixture | null = null
  let registerUser: IAppUserFixture | null = null
  let restoreSettings: (() => Promise<void>) | null = null

  const deviceIds: string[] = []
  const createdUserIds: string[] = []
  const emails: string[] = []
  const phones: string[] = []

  function pg() {
    return api.pgDataSource
  }

  function trackDevice(client: WalnutApiClient) {
    if (!deviceIds.includes(client.deviceId)) deviceIds.push(client.deviceId)
  }

  async function createClient(): Promise<WalnutApiClient> {
    // 多客户端 bootstrap 共享同一 supertest 源 IP：device/initial 有全局限流桶，
    // 每个 client 创建前清一次本轮限流键，避免多端夹具把彼此打成 42900。
    await clearThrottlerState(app)
    const client = await WalnutApiClient.create(app)
    trackDevice(client)
    return client
  }

  async function withoutCookies<T>(client: WalnutApiClient, fn: () => Promise<T>): Promise<T> {
    const keys = [
      WalnutAdminConstCookieKeys.RT_JTI,
      WalnutAdminConstCookieKeys.CAPJS_TOKEN,
      WalnutAdminConstCookieKeys.DEVICE_ID,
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

  function browserTransport(
    client: WalnutApiClient,
    headers: Record<string, string> = {},
  ): Transport {
    return async (url, body) => client.anonWithHeaders('POST', client.apiPath(url), body, headers)
  }

  function nativeTransport(client: WalnutApiClient, clientType: string): Transport {
    return async (url, body) =>
      withoutCookies(client, async () =>
        client.unsigned('POST', client.apiPath(url), body, {
          'x-client-type': clientType,
          'x-device-id': client.deviceId,
          // ADR 0044：无 cookie jar 的 mobile-app 走 X-Cap-Token 回落（标准 cap.js）
          [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: client.capToken,
        }),
      )
  }

  async function resolveUserIdentity(
    userName: string,
    email: string,
    phone: string,
    password: string,
    nonOpaquePassword: string | null = null,
  ): Promise<{ userId: string; userName: string }> {
    const user = await userShared.createForAuthUser({ userName }, pg().manager)
    createdUserIds.push(user.id)

    await identityShared.createIdentity(user.id, 'emailAddress', 'login', email)
    await pg().query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [user.id],
    )

    await identityShared.createIdentity(user.id, 'phoneNumber', 'login', phone)
    await pg().query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type = 'phoneNumber' AND purpose = 'login'`,
      [user.id],
    )

    if (nonOpaquePassword !== null) {
      // 合成的未知格式行：绝不能被当作 OPAQUE registration record 解析
      await identityRepo.upsertIdentity({
        userId: user.id,
        type: 'password',
        purpose: 'login',
        value: identityShared.encryptValue(
          JSON.stringify({ algo: 'futureFormat', value: nonOpaquePassword }),
        ),
        valueHash: identityShared.generateValueHash(`future-format:${user.id}`),
        maskedValue: '********',
        verified: true,
        verifiedAt: new Date(),
        isPrimary: true,
        status: true,
        metadata: { format: 'future-format-v9' },
      })
    } else if (password !== '') {
      const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
        password,
      })
      const registrationResponse = await opaqueCore.startRegister(userName, registrationRequest)
      const { registrationRecord } = opaque.client.finishRegistration({
        clientRegistrationState,
        registrationResponse,
        password,
        identifiers: { client: userName, server: appName },
      })
      await opaqueCore.finishRegister(user.id, registrationRecord, pg().manager)
    }

    return { userId: user.id, userName }
  }

  async function createAppUser(
    prefix: string,
    options: { password?: string; nonOpaquePassword?: string } = {},
  ): Promise<IAppUserFixture> {
    const suffix = randomUUID().slice(0, 8)
    const userName = `${prefix}-${SEED}-${suffix}`
    const email = `${prefix}-${SEED}-${suffix}@example.com`
    const phone = `138${String(Math.floor(Math.random() * 1_000_000_00)).padStart(8, '0')}`
    emails.push(email)
    phones.push(phone)

    const password = options.password ?? ''
    const { userId } = await resolveUserIdentity(
      userName,
      email,
      phone,
      password,
      options.nonOpaquePassword ?? null,
    )

    return { userId, userName, email, phone, password }
  }

  async function opaqueLogin(
    transport: Transport,
    basePath: string,
    input: IOpaqueLoginInput,
  ): Promise<{
    code: number
    startData: { start: string; identifier: string } | null
    startBody: { code: number; data?: { start: string; identifier: string } }
    finishBody: { code: number; data?: Record<string, unknown> }
  }> {
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
      password: input.password,
    })

    const startRes = await transport(`${basePath}/start`, {
      identifier: input.identifier,
      ...(input.identifierType === undefined ? {} : { identifierType: input.identifierType }),
      start: startLoginRequest,
    })
    const startBody = bodyOf<{ start: string; identifier: string }>(startRes)
    if (startBody.code !== 20000 || startBody.data === undefined) {
      return { code: startBody.code, startData: null, startBody, finishBody: startBody }
    }

    const startData = startBody.data
    const clientResult = opaque.client.finishLogin({
      clientLoginState,
      loginResponse: startData.start,
      password: input.password,
      identifiers: { client: startData.identifier, server: appName },
    })
    if (clientResult === null || clientResult === undefined) {
      return { code: 40103, startData, startBody, finishBody: { code: 40103 } }
    }

    const finishRes = await transport(`${basePath}/finish`, {
      userName: startData.identifier,
      finish: clientResult.finishLoginRequest,
    })
    const finishBody = bodyOf<Record<string, unknown>>(finishRes)
    return { code: finishBody.code, startData, startBody, finishBody }
  }

  async function otpLoginWithAdminWeb(
    client: WalnutApiClient,
    user: IAppUserFixture,
  ): Promise<{ accessToken: string; sessionKey: string; refreshToken?: string }> {
    const send = await client.anonWithHeaders('POST', client.apiPath('/auth/otp/send'), {
      type: 'email',
      identifier: user.email,
    })
    expectOk(send, 'otp send')

    const code = await verifyCodeService.getVerifyCodeForVisitorCache(user.email, 'login')
    expect(code).not.toBeNull()

    const verify = await client.anonWithHeaders('POST', client.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier: user.email,
      verifyCode: String(code),
    })
    expectOk(verify, 'otp verify')
    const data = bodyOf<{ accessToken: string; sessionKey: string; refreshToken?: string }>(
      verify,
    ).data
    client.setAuth({
      userId: user.userId,
      userName: user.userName,
      accessToken: data.accessToken,
      sessionKey: data.sessionKey,
    })
    return data
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    adminWebClient = await createClient()
    desktopClient = await createClient()
    mobileNativeClient = await createClient()
    appWebClient = await createClient()
    nonOpaqueWebClient = await createClient()
    registerClient = await createClient()
    anonClient = await createClient()
    trackDevice(api)

    appName = app.get(ConfigService).get<string>('app.name')!
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)
    identityShared = app.get(SysUserIdentitySharedService)
    identityRepo = app.get(SysUserIdentityRepositoryService)
    opaqueCore = app.get(AuthOpaqueCoreService)
    userShared = app.get(SysUserSharedService)

    adminFixture = await registerRootUserFixture(app, pg(), `unified-opaque-admin-${SEED}`)
    const adminEmail = `unified-opaque-admin-${SEED}@example.com`
    emails.push(adminEmail)
    await identityShared.createIdentity(adminFixture.userId, 'emailAddress', 'login', adminEmail)
    await pg().query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [adminFixture.userId],
    )

    appUser = await createAppUser('unified-app', { password: PASSWORD })
    nonOpaqueUser = await createAppUser('unified-non-opaque', {
      nonOpaquePassword: 'NonOpaquePassword2026!',
    })
    registerUser = await createAppUser('unified-register')

    restoreSettings = await overrideAppSettings(app, {
      'app.auth.email': JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 100,
        sendTtl: 600,
        newUserSignup: 1,
        dailyLimit: 0,
      }),
      'app.auth.opaque': JSON.stringify({
        authEnable: 1,
        register: 1,
        forget: 1,
        change: 1,
      }),
    })
  })

  beforeEach(async () => {
    await clearThrottlerState(app)
    await clearOtpSendQuota(app)
  })

  afterAll(async () => {
    if (restoreSettings !== null) await restoreSettings()

    if (app !== undefined) {
      for (const userId of createdUserIds) {
        await pg().query('DELETE FROM auth_refresh_token WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user_preference WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user_identity WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user WHERE id = $1', [userId])
      }
      if (adminFixture !== null) {
        await pg().query('DELETE FROM sys_user_identity WHERE user_id = $1', [adminFixture.userId])
        await cleanupRootUserFixture(pg(), adminFixture)
      }
      for (const email of emails) {
        await verifyCodeService.delVerifyCodeForVisitorCache(email)
      }
      if (deviceIds.length > 0) {
        await pg().query('DELETE FROM sys_log_auth WHERE device_id = ANY($1::text[])', [deviceIds])
        await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      }
      await api.cleanupWalnutCacheKeys(SEED, ...deviceIds, ...createdUserIds, ...emails, ...phones)
      await app.close()
    }
  })

  it('口令强度 k-anonymity API：5 位 SHA-1 前缀查询（大写归一 / 已知弱口令 / 非法 40099）', async () => {
    const res = await anonClient.anonWithHeaders(
      'POST',
      anonClient.apiPath('/auth/password/strength/check'),
      { prefix: '5baa6' },
    )
    expectOk(res, 'password strength check')
    const data = bodyOf<{
      prefix: string
      entries: Array<{ suffix: string; count: number }>
    }>(res).data
    expect(data.prefix).toBe('5BAA6')
    expect(data.entries).toEqual(
      expect.arrayContaining([
        { suffix: '1E4C9B93F3F0682250B6CF8331B7EE68FD8', count: expect.any(Number) },
      ]),
    )

    const invalid = await anonClient.anonWithHeaders(
      'POST',
      anonClient.apiPath('/auth/password/strength/check'),
      { prefix: 'xyz' },
    )
    expect(bodyOf(invalid).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
  })

  it('旧 /auth/app/password 路由移除：404 且 /auth/app/capabilities password=false', async () => {
    const caps = await adminWebClient.anon('GET', adminWebClient.apiPath('/auth/app/capabilities'))
    expectOk(caps, 'app capabilities')
    expect(bodyOf<{ password?: { enabled?: boolean } }>(caps).data.password?.enabled).toBe(false)

    const removed = await adminWebClient.anon(
      'POST',
      adminWebClient.apiPath('/auth/app/password/login'),
      { type: 'email', identifier: appUser!.email, password: PASSWORD },
    )
    expect(bodyOf(removed).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND)
  })

  it('admin 统一 OPAQUE 登录（userName / admin-web）成功且审计写实际 client_type=admin-web', async () => {
    const attempt = await opaqueLogin(browserTransport(adminWebClient), '/auth/opaque/login', {
      identifier: adminFixture!.userName,
      password: adminFixture!.password,
    })

    expect(attempt.code).toBe(20000)
    const accessToken = String(attempt.finishBody.data?.accessToken)
    const claims = decodeJwt(accessToken)
    expect(claims.ct).toBe('admin-web')
    expect(attempt.finishBody.data?.refreshToken).toBeUndefined()
    expect(adminWebClient.getCookie(WalnutAdminConstCookieKeys.RT_JTI)).toBeDefined()

    const rows: Array<{ client_type: string; identifier: string; success: boolean }> =
      await pg().query(
        `SELECT client_type, identifier, success FROM sys_log_auth
        WHERE user_id = $1 AND device_id = $2 AND type = 'opaque'
        ORDER BY authenticated_at DESC LIMIT 1`,
        [adminFixture!.userId, adminWebClient.deviceId],
      )
    expect(rows[0]).toMatchObject({
      client_type: 'admin-web',
      // 登录标识（PII）一律摘要后落审计，不落原文
      identifier: digestLogIdentifier(adminFixture!.userName),
      success: true,
    })
  })

  it('旧 /auth/opaque/user/login/start 兼容别名：任意账号在 admin-web 均可登录（不按账号类别拒绝）', async () => {
    const { startLoginRequest } = opaque.client.startLogin({ password: PASSWORD })
    const res = await anonClient.anon('POST', anonClient.apiPath('/auth/opaque/user/login/start'), {
      userName: appUser!.userName,
      start: startLoginRequest,
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(typeof bodyOf<string>(res).data).toBe('string')
  })

  it('app OPAQUE 登录：邮箱在 admin-web（自动识别）、userName 在 admin-desktop、手机号在 mobile-app', async () => {
    // admin-web + 已验证邮箱（省略 identifierType 测试自动识别）
    const webAttempt = await opaqueLogin(browserTransport(appWebClient), '/auth/opaque/login', {
      identifier: appUser!.email,
      password: PASSWORD,
    })
    expect(webAttempt.code).toBe(20000)
    expect(webAttempt.startData?.identifier).toBe(appUser!.userName)
    const webClaims = decodeJwt(String(webAttempt.finishBody.data?.accessToken))
    expect(webClaims.ct).toBe('admin-web')
    expect(webAttempt.finishBody.data?.refreshToken).toBeUndefined()
    expect(appWebClient.getCookie(WalnutAdminConstCookieKeys.RT_JTI)).toBeDefined()

    // 审计：标识摘要，不落邮箱原文
    const auditRows: Array<{ client_type: string; identifier: string; success: boolean }> =
      await pg().query(
        `SELECT client_type, identifier, success FROM sys_log_auth
          WHERE user_id = $1 AND device_id = $2 AND type = 'opaque'
          ORDER BY authenticated_at DESC LIMIT 1`,
        [appUser!.userId, appWebClient.deviceId],
      )
    expect(auditRows[0]?.client_type).toBe('admin-web')
    expect(auditRows[0]?.success).toBe(true)
    expect(auditRows[0]?.identifier).not.toBe(appUser!.email)
    expect(auditRows[0]?.identifier).not.toBe(appUser!.userName)

    // admin-desktop + userName
    const desktopAttempt = await opaqueLogin(
      browserTransport(desktopClient, { 'x-client-type': 'admin-desktop' }),
      '/auth/opaque/login',
      { identifier: appUser!.userName, password: PASSWORD },
    )
    expect(desktopAttempt.code).toBe(20000)
    expect(desktopAttempt.startData?.identifier).toBe(appUser!.userName)
    const desktopClaims = decodeJwt(String(desktopAttempt.finishBody.data?.accessToken))
    expect(desktopClaims.ct).toBe('admin-desktop')
    expect(desktopAttempt.finishBody.data?.refreshToken).toBeUndefined()

    // mobile-app + 已验证手机号（原生无 cookie；自动识别 sms）
    const mobileAttempt = await opaqueLogin(
      nativeTransport(mobileNativeClient, 'mobile-app'),
      '/auth/opaque/login',
      { identifier: appUser!.phone, password: PASSWORD },
    )
    expect(mobileAttempt.code).toBe(20000)
    expect(mobileAttempt.startData?.identifier).toBe(appUser!.userName)
    const mobileClaims = decodeJwt(String(mobileAttempt.finishBody.data?.accessToken))
    expect(mobileClaims.ct).toBe('mobile-app')
    expect(typeof mobileAttempt.finishBody.data?.refreshToken).toBe('string')
  })

  it('miniapp 调用统一 OPAQUE 被放行（opaqueClient=true，cap-wx CAP 通过）', async () => {
    const { startLoginRequest } = opaque.client.startLogin({ password: PASSWORD })
    const res = await nativeTransport(mobileNativeClient, 'miniapp')('/auth/opaque/login/start', {
      identifier: appUser!.email,
      identifierType: 'email',
      start: startLoginRequest,
    })
    const body = bodyOf<{ start: string; identifier: string }>(res)
    expect(body.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(body.data.identifier).toBe(appUser!.userName)
    expect(typeof body.data.start).toBe('string')
  })

  it('非 opaque-v1（未知格式）行：OPAQUE 40103 / 状态 resetRequired / OTP 重置覆盖为 opaque-v1 后可登录', async () => {
    // 1) 统一 OPAQUE 登录拒绝未知格式行（不按 OPAQUE 读取）
    const rejected = await opaqueLogin(browserTransport(nonOpaqueWebClient), '/auth/opaque/login', {
      identifier: nonOpaqueUser!.email,
      identifierType: 'email',
      password: 'NonOpaquePassword2026!',
    })
    expect(rejected.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)

    // 失败审计：实际声明端 client_type + 摘要标识（不落邮箱原文）
    const failedAudit: Array<{ client_type: string; identifier: string; success: boolean }> =
      await pg().query(
        `SELECT client_type, identifier, success FROM sys_log_auth
          WHERE device_id = $1 AND type = 'opaque'
          ORDER BY authenticated_at DESC LIMIT 1`,
        [nonOpaqueWebClient.deviceId],
      )
    expect(failedAudit[0]?.client_type).toBe('admin-web')
    expect(failedAudit[0]?.success).toBe(false)
    expect(failedAudit[0]?.identifier).not.toContain(nonOpaqueUser!.email)

    // 2) OTP 登录 app 用户（旧用户仍可走 OTP）
    await otpLoginWithAdminWeb(nonOpaqueWebClient, nonOpaqueUser!)

    // 3) 口令状态：set=true / usable=false / resetRequired=true
    const statusRes = await nonOpaqueWebClient.root(
      'GET',
      nonOpaqueWebClient.apiPath('/auth/opaque/user/status'),
    )
    expectOk(statusRes, 'opaque user status non-opaque format')
    expect(
      bodyOf<{ set: boolean; usable: boolean; resetRequired: boolean }>(statusRes).data,
    ).toEqual({
      set: true,
      usable: false,
      resetRequired: true,
    })

    // 4) 忘记口令发送 → 读码 → start/finish 重置为 OPAQUE
    const forgotSend = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/password/forget/send'),
      { type: 'email', identifier: nonOpaqueUser!.email },
    )
    expectOk(forgotSend, 'forget send non-opaque format')

    const resetCode = await verifyCodeService.getVerifyCodeForAuthUserCache(
      nonOpaqueUser!.userId,
      nonOpaqueUser!.email,
      'password-reset',
    )
    expect(resetCode).not.toBeNull()

    const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
      password: NEW_PASSWORD,
    })
    const startRes = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/password/forget/start'),
      {
        type: 'email',
        identifier: nonOpaqueUser!.email,
        verifyCode: String(resetCode),
        start: registrationRequest,
      },
    )
    expectOk(startRes, 'forget start non-opaque format')
    const startData = bodyOf<{
      start: string
      resetToken: string
      userName: string
    }>(startRes).data
    expect(startData.userName).toBe(nonOpaqueUser!.userName)

    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse: startData.start,
      password: NEW_PASSWORD,
      identifiers: { client: startData.userName, server: appName },
    })
    const finishRes = await anonClient.anon(
      'POST',
      anonClient.apiPath('/auth/opaque/user/password/forget/finish'),
      { resetToken: startData.resetToken, finish: registrationRecord },
    )
    expectOk(finishRes, 'forget finish non-opaque format')

    // 5) 行被覆盖为 opaque-v1（值可解密回本次 record）
    const rows: Array<{ value: string; metadata: { format?: string } }> = await pg().query(
      `SELECT value, metadata FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [nonOpaqueUser!.userId],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.metadata?.format).toBe('opaque-v1')
    expect(identityShared.decryptValue(rows[0]!.value)).toBe(registrationRecord)

    // 6) 重置后全端下线：旧 AT 40101；统一 OPAQUE 用新口令登录成功
    const stale = await nonOpaqueWebClient.root(
      'GET',
      nonOpaqueWebClient.apiPath('/auth/permissions'),
    )
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
    nonOpaqueWebClient.setAuth(null)
    nonOpaqueWebClient.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    const relogin = await opaqueLogin(browserTransport(nonOpaqueWebClient), '/auth/opaque/login', {
      identifier: nonOpaqueUser!.email,
      identifierType: 'email',
      password: NEW_PASSWORD,
    })
    expect(relogin.code).toBe(20000)
    expect(decodeJwt(String(relogin.finishBody.data?.accessToken)).ct).toBe('admin-web')

    // 新会话状态 usable=true / resetRequired=false
    nonOpaqueWebClient.setAuth({
      userId: nonOpaqueUser!.userId,
      userName: nonOpaqueUser!.userName,
      accessToken: String(relogin.finishBody.data?.accessToken),
      sessionKey: String(relogin.finishBody.data?.sessionKey),
    })
    const okStatus = await nonOpaqueWebClient.root(
      'GET',
      nonOpaqueWebClient.apiPath('/auth/opaque/user/status'),
    )
    expect(
      bodyOf<{ set: boolean; usable: boolean; resetRequired: boolean }>(okStatus).data,
    ).toEqual({
      set: true,
      usable: true,
      resetRequired: false,
    })
  })

  it('app 用户双域自助：OTP reauth → register 首设 OPAQUE → 改密（写 opaque-v1 / 全端下线）', async () => {
    // 1) OTP 登录（app 用户无口令）
    await otpLoginWithAdminWeb(registerClient, registerUser!)

    // 2) OTP reauth 取一次性 ticket
    const otpSend = await registerClient.root(
      'POST',
      registerClient.apiPath('/auth/opaque/user/reauth/otp/send'),
      { type: 'email' },
    )
    expectOk(otpSend, 'reauth otp send')

    const reauthCode = await verifyCodeService.getVerifyCodeForAuthUserCache(
      registerUser!.userId,
      registerUser!.email,
      'reauth',
    )
    expect(reauthCode).not.toBeNull()
    const otpVerify = await registerClient.root(
      'POST',
      registerClient.apiPath('/auth/opaque/user/reauth/otp/verify'),
      { type: 'email', verifyCode: String(reauthCode) },
    )
    expectOk(otpVerify, 'reauth otp verify')
    const reauthToken = bodyOf<{ reauthToken: string }>(otpVerify).data.reauthToken

    // 3) register/start → finish（首次设置 OPAQUE 口令）
    const firstStart = opaque.client.startRegistration({ password: PASSWORD })
    const registerStart = await registerClient.root(
      'POST',
      registerClient.apiPath('/auth/opaque/user/register/start'),
      { start: firstStart.registrationRequest, reauthToken },
    )
    expectOk(registerStart, 'register start')
    const registrationResponse = bodyOf<string>(registerStart).data
    const firstRecord = opaque.client.finishRegistration({
      clientRegistrationState: firstStart.clientRegistrationState,
      registrationResponse,
      password: PASSWORD,
      identifiers: { client: registerUser!.userName, server: appName },
    }).registrationRecord
    const registerFinish = await registerClient.root(
      'POST',
      registerClient.apiPath('/auth/opaque/user/register/finish'),
      { finish: firstRecord, reauthToken },
    )
    expectOk(registerFinish, 'register finish')
    expect(bodyOf<boolean>(registerFinish).data).toBe(true)

    const firstRows: Array<{ metadata: { format?: string } }> = await pg().query(
      `SELECT metadata FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [registerUser!.userId],
    )
    expect(firstRows[0]?.metadata?.format).toBe('opaque-v1')

    // 首设后全端下线
    const stale = await registerClient.root('GET', registerClient.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )

    // 4) 新口令统一 OPAQUE 登录
    registerClient.setAuth(null)
    registerClient.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    const login = await opaqueLogin(browserTransport(registerClient), '/auth/opaque/login', {
      identifier: registerUser!.email,
      identifierType: 'email',
      password: PASSWORD,
    })
    expect(login.code).toBe(20000)
    const accessToken = String(login.finishBody.data?.accessToken)
    registerClient.setAuth({
      userId: registerUser!.userId,
      userName: registerUser!.userName,
      accessToken,
      sessionKey: String(login.finishBody.data?.sessionKey),
    })

    // 5) 旧口令 OPAQUE reauth → change-password/start|finish
    // Round8：改密 finish 仅在账号无可用 step-up 方式时接受同一请求的 reauth ticket 等值。
    // registerUser 只建 login 身份（无 security 锚点）→ 走等价路径；失效会以 40000 暴露。
    expect(
      await pg().query(
        `SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND purpose = 'security'`,
        [registerUser!.userId],
      ),
    ).toEqual([{ c: 0 }])
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
      password: PASSWORD,
    })
    const reauthStart = await registerClient.root(
      'POST',
      registerClient.apiPath('/auth/opaque/user/reauth/start'),
      { start: startLoginRequest },
    )
    expectOk(reauthStart, 'reauth start')
    const loginResponse = bodyOf<string>(reauthStart).data
    const reauthFinishClient = opaque.client.finishLogin({
      clientLoginState,
      loginResponse,
      password: PASSWORD,
      identifiers: { client: registerUser!.userName, server: appName },
    })
    expect(reauthFinishClient).not.toBeNull()
    const reauthFinish = await registerClient.root(
      'POST',
      registerClient.apiPath('/auth/opaque/user/reauth/finish'),
      { finish: reauthFinishClient!.finishLoginRequest },
    )
    expectOk(reauthFinish, 'reauth finish')
    const changeTicket = bodyOf<{ reauthToken: string }>(reauthFinish).data.reauthToken

    const changeStart = opaque.client.startRegistration({ password: NEXT_PASSWORD })
    const changeStartRes = await registerClient.root(
      'POST',
      registerClient.apiPath('/auth/opaque/user/change-password/start'),
      { start: changeStart.registrationRequest, reauthToken: changeTicket },
    )
    expectOk(changeStartRes, 'change-password start')
    const changeResponse = bodyOf<string>(changeStartRes).data
    const nextRecord = opaque.client.finishRegistration({
      clientRegistrationState: changeStart.clientRegistrationState,
      registrationResponse: changeResponse,
      password: NEXT_PASSWORD,
      identifiers: { client: registerUser!.userName, server: appName },
    }).registrationRecord
    const changeFinishRes = await registerClient.root(
      'POST',
      registerClient.apiPath('/auth/opaque/user/change-password/finish'),
      { finish: nextRecord, reauthToken: changeTicket },
    )
    expectOk(changeFinishRes, 'change-password finish')
    expect(bodyOf<boolean>(changeFinishRes).data).toBe(true)

    const finalRows: Array<{ value: string; metadata: { format?: string } }> = await pg().query(
      `SELECT value, metadata FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [registerUser!.userId],
    )
    expect(finalRows[0]?.metadata?.format).toBe('opaque-v1')
    expect(identityShared.decryptValue(finalRows[0]!.value)).toBe(nextRecord)

    // 新口令可登录、旧口令失败
    registerClient.setAuth(null)
    registerClient.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    const oldLogin = await opaqueLogin(browserTransport(registerClient), '/auth/opaque/login', {
      identifier: registerUser!.userName,
      password: PASSWORD,
    })
    expect(oldLogin.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)
    const newLogin = await opaqueLogin(browserTransport(registerClient), '/auth/opaque/login', {
      identifier: registerUser!.userName,
      password: NEXT_PASSWORD,
    })
    expect(newLogin.code).toBe(20000)
  })
})
