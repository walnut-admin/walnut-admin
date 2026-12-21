import type { NestExpressApplication } from '@nestjs/platform-express'
import type { TestSessionKeyRegistration } from '../../helpers/sign-handshake'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import {
  AUTH_REAUTH_OPERATION,
  AuthAuditService,
  AuthClientPolicyService,
  AuthOpaqueCoreService,
  WalnutAdminAuthAuditEvent,
} from '@walnut-server/auth'
import {
  AppTechCacheCapService,
  AppTechCacheVerifyCodeService,
  AppTechRedisService,
} from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { SysUserIdentitySharedService, SysUserSharedService } from '@walnut-server/identity'
import {
  ClientType,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCacheKey } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../../helpers/auth-login'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'
import { clearOtpSendQuota } from '../../helpers/otp-abuse'
import { seedSensitiveEmailAnchor } from '../../helpers/sensitive-availability'
import { issueSensitiveTicketFromChallenge } from '../../helpers/sensitive-ticket'
import { buildSignV3TestHeaders, solveCapChallenge } from '../../helpers/sign-handshake'

/**
 * 小程序 WXWebAssembly（cap-wx + OPAQUE）边界增强（真实 HTTP + PG/Redis）：
 * - 未登记设备即读 capabilities；cap-wx / opaqueClient / QR / registration 摘要；
 * - CAP token 有效 / 畸形 / 过期 / 重放（清缓存后）/ 缺 header 与 cookie 优先；
 * - 统一 OPAQUE 小程序登录、OTP reauth 首设/改密、status、畸形/超长/越权 payload；
 * - miniapp refresh 轮换/宽限期/跨端声明/缺 CAP/宽限期外 reuse detection；
 * - Origin/Referer：servicewechat（原生）放行、浏览器跨站/Origin:null 拒绝、无来源放行。
 */

const SEED = randomUUID().slice(0, 8)
const PASSWORD = `Mini-Adv-${SEED}#42`
const SET_PASSWORD = `Mini-Adv-Set-${SEED}#73`
const CHANGE_PASSWORD = `Mini-Adv-Change-${SEED}#97`
const CODE = WalnutAdminConstAppResponseCode

interface AppUserFixture {
  userId: string
  userName: string
  email: string
  phone: string
  password: string
}

function decodeJwt(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >
}

describe('小程序 cap-wx / OPAQUE / refresh / origin-guard 边界（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let adminApi: WalnutApiClient
  let appName = ''
  let opaqueCore: AuthOpaqueCoreService
  let identityShared: SysUserIdentitySharedService
  let userShared: SysUserSharedService
  let verifyCodeService: AppTechCacheVerifyCodeService
  let restoreSettings: (() => Promise<void>) | null = null
  let rootFixture: Awaited<ReturnType<typeof registerRootUserFixture>> | null = null
  let adminTokens: {
    userId: string
    userName: string
    accessToken: string
    sessionKey: string
  } | null = null

  const createdUserIds: string[] = []
  const createdEmails: string[] = []
  const createdUserNames: string[] = []
  const createdDeviceIds: string[] = []
  const createdFixtures: Array<{ userId: string; email: string }> = []

  function pg() {
    return api.pgDataSource
  }

  function trackDevice(client: WalnutApiClient) {
    if (client.deviceId !== '' && !createdDeviceIds.includes(client.deviceId)) {
      createdDeviceIds.push(client.deviceId)
    }
  }

  async function withoutCookies<T>(
    fn: () => Promise<T>,
    client: WalnutApiClient = api,
  ): Promise<T> {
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

  function miniHeaders(
    extra: Record<string, string> = {},
    client: WalnutApiClient = api,
  ): Record<string, string> {
    return {
      'x-client-type': ClientType.MINIAPP,
      'x-device-id': client.deviceId,
      'X-Fingerprint': client.deviceId,
      ...extra,
    }
  }

  async function miniappRequest(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    options: {
      capToken?: string | null
      headers?: Record<string, string>
      authToken?: string
      /** 默认主客户端 `api`；跨设备用例传第二台设备的客户端。 */
      client?: WalnutApiClient
    } = {},
  ) {
    const client = options.client ?? api
    const headers: Record<string, string> = miniHeaders(options.headers, client)
    if (options.capToken !== null && options.capToken !== undefined && options.capToken !== '') {
      headers[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN] = options.capToken
    }
    if (options.authToken !== undefined) {
      headers.authorization = `Bearer ${options.authToken}`
    }
    return withoutCookies(
      async () => client.unsigned(method, client.apiPath(path), body, headers),
      client,
    )
  }

  async function mintRawCapToken(client: WalnutApiClient = api): Promise<string> {
    await clearThrottlerState(app)
    const challengeRes = await miniappRequest('POST', '/security/cap/challenge', undefined, {
      client,
    })
    expect(challengeRes.status).toBe(200)
    const challengeBody = challengeRes.body as {
      challenge?: { c: number; s: number; d: number }
      token?: string
      code?: number
    }
    expect(challengeBody.code).toBeUndefined()
    expect(challengeBody.challenge).toBeTruthy()
    expect(typeof challengeBody.token).toBe('string')
    const solutions = solveCapChallenge(challengeBody.challenge!, challengeBody.token!)
    const redeemRes = await miniappRequest(
      'POST',
      '/security/cap/redeem',
      {
        token: challengeBody.token,
        solutions,
      },
      { client },
    )
    expect(redeemRes.status).toBe(200)
    const redeemed = redeemRes.body as { success?: boolean; token?: string }
    expect(redeemed.success).toBe(true)
    expect(typeof redeemed.token).toBe('string')
    return redeemed.token!
  }

  async function createAppUser(prefix: string, password = PASSWORD): Promise<AppUserFixture> {
    const suffix = randomUUID().slice(0, 8)
    const userName = `${prefix}-${SEED}-${suffix}`
    const email = `${prefix}-${SEED}-${suffix}@example.com`
    const phone = `136${String(Math.floor(Math.random() * 1_000_000_00)).padStart(8, '0')}`
    createdUserNames.push(userName)
    createdEmails.push(email, phone)

    const user = await userShared.createForAuthUser({ userName }, pg().manager, 'app')
    createdUserIds.push(user.id)
    createdFixtures.push({ userId: user.id, email })
    await identityShared.createIdentity(user.id, 'emailAddress', 'login', email)
    await identityShared.createIdentity(user.id, 'phoneNumber', 'login', phone)
    await pg().query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type IN ('emailAddress', 'phoneNumber') AND purpose = 'login'`,
      [user.id],
    )

    const start = opaque.client.startRegistration({ password })
    const registrationResponse = await opaqueCore.startRegister(userName, start.registrationRequest)
    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState: start.clientRegistrationState,
      registrationResponse,
      password,
      identifiers: { client: userName, server: appName },
    })
    await opaqueCore.finishRegister(user.id, registrationRecord, pg().manager)

    return { userId: user.id, userName, email, phone, password }
  }

  async function opaqueStartMiniapp(
    identifier: string,
    password: string,
    capToken: string,
    options: {
      identifierType?: string
      headers?: Record<string, string>
      client?: WalnutApiClient
    } = {},
  ): Promise<{
    code: number
    startData: { start: string; identifier: string } | null
    clientLoginState: ReturnType<typeof opaque.client.startLogin>['clientLoginState'] | null
  }> {
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password })
    const res = await miniappRequest(
      'POST',
      '/auth/opaque/login/start',
      {
        identifier,
        ...(options.identifierType === undefined ? {} : { identifierType: options.identifierType }),
        start: startLoginRequest,
      },
      {
        capToken,
        headers: options.headers,
        ...(options.client === undefined ? {} : { client: options.client }),
      },
    )
    const body = bodyOf<{ start: string; identifier: string }>(res)
    if (body.code !== 20000 || body.data === undefined) {
      return { code: body.code, startData: null, clientLoginState: null }
    }
    return { code: body.code, startData: body.data, clientLoginState }
  }

  async function opaqueLoginMiniapp(
    identifier: string,
    password: string,
    capToken: string,
    options: { headers?: Record<string, string>; client?: WalnutApiClient } = {},
  ): Promise<{
    code: number
    data: {
      accessToken: string
      sessionKey: string
      refreshToken?: string
      clientType?: string
    } | null
  }> {
    const start = await opaqueStartMiniapp(identifier, password, capToken, options)
    if (start.code !== 20000 || start.startData === null || start.clientLoginState === null) {
      return { code: start.code, data: null }
    }
    const finish = opaque.client.finishLogin({
      clientLoginState: start.clientLoginState,
      loginResponse: start.startData.start,
      password,
      identifiers: { client: start.startData.identifier, server: appName },
    })
    if (finish === undefined || finish === null) {
      return { code: CODE.UNAUTHORIZED_INVALID_CREDENTIALS, data: null }
    }
    const finishRes = await miniappRequest(
      'POST',
      '/auth/opaque/login/finish',
      { userName: start.startData.identifier, finish: finish.finishLoginRequest },
      {
        capToken,
        headers: options.headers,
        ...(options.client === undefined ? {} : { client: options.client }),
      },
    )
    const body = bodyOf<{
      accessToken: string
      sessionKey: string
      refreshToken?: string
      clientType?: string
    }>(finishRes)
    if (body.code !== 20000 || body.data === undefined) {
      return { code: body.code, data: null }
    }
    return { code: body.code, data: body.data }
  }

  /**
   * v3-only：先为当前 AT 登记 sk1（challenge → PoP → register，按设备+AT 缓存），再走
   * Sign v3（canonical 含 sid）；请求体 / UA / 可选 `X-Sign-Ticket` 都进 canonical。
   * 登记被拒（如旧会话已失活）→ 退回设备 pk1 的 v3-pre 头，让请求仍到达 guard 取真实错误码。
   */
  async function miniappSignedRequest(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    auth: { accessToken: string; sessionKey: string },
    capToken: string | null,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
    client: WalnutApiClient = api,
  ) {
    const ticketEntry = Object.entries(extraHeaders).find(
      ([name]) => name.toLowerCase() === 'x-sign-ticket',
    )
    const registration = await registrationFor(client, auth.accessToken)
    const signed = buildSignV3TestHeaders({
      method,
      url: path,
      body,
      ...(registration === null
        ? { key: client.getTestPreAuthKey(), deviceId: client.deviceId }
        : { key: registration.key, sid: registration.sid }),
      ...(ticketEntry === undefined ? {} : { ticketId: ticketEntry[1] }),
      ua: MINIAPP_SIGN_UA,
      apiPrefix: app.get(ConfigService).get<string>('app.api.prefix')!,
      apiVersion: app.get(ConfigService).get<string>('app.api.version')!,
    })
    // 合并调用方额外头时按大小写不敏感去重（X-Sign-Ticket 已由签名头带出）。
    const headers: Record<string, string> = { ...signed.headers }
    for (const [name, value] of Object.entries(extraHeaders)) {
      for (const existing of Object.keys(headers)) {
        if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing]
      }
      headers[name] = value
    }
    return miniappRequest(method, path, body, {
      capToken,
      authToken: auth.accessToken,
      client,
      headers,
    })
  }

  /** 每个 (设备, AT) 的 sk1 登记结果（null = 登记被拒 → 退回 v3-pre 头）。 */
  const sessionKeyRegs = new Map<string, TestSessionKeyRegistration | null>()

  async function registrationFor(
    client: WalnutApiClient,
    accessToken: string,
  ): Promise<TestSessionKeyRegistration | null> {
    const cacheKey = `${client.deviceId}:${accessToken}`
    if (sessionKeyRegs.has(cacheKey)) return sessionKeyRegs.get(cacheKey) ?? null
    const reg = await client.ensureTestSessionKey(accessToken)
    sessionKeyRegs.set(cacheKey, reg)
    return reg
  }

  async function signedSessionFor(
    identifier: string,
    password: string,
    client: WalnutApiClient = api,
  ): Promise<{
    accessToken: string
    sessionKey: string
    refreshToken: string
  }> {
    const capToken = await mintRawCapToken(client)
    const login = await opaqueLoginMiniapp(identifier, password, capToken, { client })
    if (login.code !== 20000 || login.data === null) {
      throw new Error(`[miniapp-adv] opaque login failed for ${identifier}: code=${login.code}`)
    }
    const data = login.data
    return {
      accessToken: data.accessToken,
      sessionKey: data.sessionKey,
      refreshToken: String(data.refreshToken),
    }
  }

  /** 再认证票的 Redis 逻辑键（与 AuthPasswordService.reauthTicketKey 同拼法；operation 未声明时是 `any`）。 */
  function reauthTicketKey(
    userId: string,
    deviceId: string,
    sid: string,
    operation: string,
    token: string,
  ): string {
    return `${WalnutAdminConstAppCacheKeys.AUTH_REAUTH_TICKET}:${userId}:${deviceId}:${sid}:${operation}:${createHash('sha256').update(token).digest('hex')}`
  }

  /** 旧口令 OPAQUE reauth（真实两步）→ 一次性 reauth ticket。 */
  async function obtainPasswordReauthToken(
    userName: string,
    password: string,
    auth: { accessToken: string; sessionKey: string },
    capToken: string,
    client: WalnutApiClient = api,
  ): Promise<string> {
    // 同端 reauth 限流 4/60s：连续取票前清计数（只清 THROTTLE:*，不动 CAP 缓存）。
    await clearThrottlerState(app)
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password })
    const startRes = await miniappSignedRequest(
      'POST',
      '/auth/opaque/user/reauth/start',
      auth,
      capToken,
      { start: startLoginRequest },
      {},
      client,
    )
    expectOk(startRes, 'reauth start')
    const loginResponse = bodyOf<string>(startRes).data
    const finished = opaque.client.finishLogin({
      clientLoginState,
      loginResponse,
      password,
      identifiers: { client: userName, server: appName },
    })
    expect(finished).not.toBeNull()
    const finishRes = await miniappSignedRequest(
      'POST',
      '/auth/opaque/user/reauth/finish',
      auth,
      capToken,
      { finish: finished!.finishLoginRequest },
      {},
      client,
    )
    expectOk(finishRes, 'reauth finish')
    return bodyOf<{ reauthToken: string }>(finishRes).data.reauthToken
  }

  /** 已绑定登录邮箱 OTP reauth（真实 send → 读码 → verify）→ 一次性 reauth ticket。 */
  async function obtainOtpReauthToken(
    user: AppUserFixture,
    auth: { accessToken: string; sessionKey: string },
    capToken: string,
    client: WalnutApiClient = api,
  ): Promise<string> {
    await clearThrottlerState(app)
    await clearOtpSendQuota(app)
    const send = await miniappSignedRequest(
      'POST',
      '/auth/opaque/user/reauth/otp/send',
      auth,
      capToken,
      { type: 'email' },
      {},
      client,
    )
    expectOk(send, 'reauth otp send')
    const code = await verifyCodeService.getVerifyCodeForAuthUserCache(
      user.userId,
      user.email,
      'reauth',
    )
    expect(code).not.toBeNull()
    const verify = await miniappSignedRequest(
      'POST',
      '/auth/opaque/user/reauth/otp/verify',
      auth,
      capToken,
      { type: 'email', verifyCode: String(code) },
      {},
      client,
    )
    expectOk(verify, 'reauth otp verify')
    return bodyOf<{ reauthToken: string }>(verify).data.reauthToken
  }

  beforeAll(async () => {
    await opaque.ready
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    trackDevice(api)
    adminApi = await WalnutApiClient.create(app)
    trackDevice(adminApi)
    appName = app.get(ConfigService).get<string>('app.name')!
    opaqueCore = app.get(AuthOpaqueCoreService)
    identityShared = app.get(SysUserIdentitySharedService)
    userShared = app.get(SysUserSharedService)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)

    rootFixture = await registerRootUserFixture(app, pg(), `mini-adv-root-${SEED}`)
    await clearThrottlerState(app)
    adminTokens = await performHttpOpaqueLogin(adminApi, app, rootFixture)
    adminApi.setAuth(adminTokens)
    await adminApi.seedMfaVerifiedCache(rootFixture.userId)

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
      'app.auth.qrcode': '1',
    })
  })

  beforeEach(async () => {
    await clearThrottlerState(app)
    await clearOtpSendQuota(app)
  })

  afterAll(async () => {
    if (restoreSettings !== null) await restoreSettings()
    if (api !== undefined) {
      for (const userId of createdUserIds) {
        await pg().query('DELETE FROM auth_refresh_token WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user_preference WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user_identity WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user WHERE id = $1', [userId])
      }
      if (rootFixture !== null) {
        await pg().query('DELETE FROM sys_user_identity WHERE user_id = $1', [rootFixture.userId])
        await cleanupRootUserFixture(pg(), rootFixture)
      }
      if (createdDeviceIds.length > 0) {
        await pg().query('DELETE FROM sys_log_auth WHERE device_id = ANY($1::text[])', [
          createdDeviceIds,
        ])
        await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
          createdDeviceIds,
        ])
      }
      for (const email of createdEmails) {
        await verifyCodeService.delVerifyCodeForVisitorCache(email)
      }
      for (const fixture of createdFixtures) {
        await verifyCodeService.delVerifyCodeForAuthUserCache(
          fixture.userId,
          fixture.email,
          'reauth',
        )
      }
      await api.cleanupWalnutCacheKeys(
        SEED,
        ...createdDeviceIds,
        ...createdUserIds,
        ...createdEmails,
        ...createdUserNames,
      )
      await app.close()
    }
  })

  // ───────────────────────────────────────────────────────────────────────────
  // capabilities
  // ───────────────────────────────────────────────────────────────────────────
  describe('capabilities（未登记设备 / cap-wx / opaqueClient / QR / registration）', () => {
    it('无 device cookie / 无 x-device-id 也可读 capabilities；miniapp 载体与通道摘要正确', async () => {
      const res = await withoutCookies(async () =>
        api.unsigned('GET', api.apiPath('/auth/capabilities'), undefined, {
          'x-client-type': ClientType.MINIAPP,
        }),
      )
      expectOk(res, 'capabilities without device')
      const data = bodyOf<{
        carrier: Record<string, unknown>
        channels: {
          opaque: { enabled: boolean }
          qr: { enabled: boolean }
          otp: { email: { enabled: boolean; sendEnabled: boolean }; sms: { enabled: boolean } }
          wechat: { enabled: boolean; legacy: boolean }
        }
        registration: {
          allowed: boolean
          targetRealm: string | null
          allowedRealms: string[]
        }
      }>(res).data
      expect(data.carrier).toEqual({
        clientType: 'miniapp',
        refreshToken: 'body',
        capSolver: 'cap-wx',
        sign: 'browser',
        mfaFactorUi: true,
        qrConfirmUi: true,
        opaqueClient: true,
      })
      expect(data.channels.opaque.enabled).toBe(true)
      expect(data.channels.qr.enabled).toBe(true)
      expect(data.channels.otp.email.enabled).toBe(true)
      expect(data.channels.otp.email.sendEnabled).toBe(true)
      expect(data.registration).toMatchObject({
        allowed: true,
        targetRealm: 'app',
        allowedRealms: ['app'],
      })

      // 其它载体：mobile-app cap-js / opaqueClient true；未知声明按默认 admin-web
      const mobile = await withoutCookies(async () =>
        api.unsigned('GET', api.apiPath('/auth/capabilities'), undefined, {
          'x-client-type': ClientType.MOBILE_APP,
        }),
      )
      expectOk(mobile, 'capabilities mobile-app')
      expect(bodyOf<{ carrier: Record<string, unknown> }>(mobile).data.carrier).toMatchObject({
        clientType: 'mobile-app',
        capSolver: 'cap-js',
        opaqueClient: true,
        refreshToken: 'body',
        sign: 'browser',
      })

      // 旧 /auth/app/capabilities 兼容形状：password 恒 false、只回布尔
      const legacy = await miniappRequest('GET', '/auth/app/capabilities', undefined, {
        capToken: null,
      })
      expectOk(legacy, 'legacy app capabilities')
      const legacyData = bodyOf<{
        password: { enabled: boolean }
        otp: { email: { enabled: boolean } }
        wechat: { enabled: boolean; legacy: boolean }
      }>(legacy).data
      expect(legacyData.password.enabled).toBe(false)
      expect(legacyData.otp.email.enabled).toBe(true)
      expect(legacyData.wechat.legacy).toBe(true)
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // CAP token 生命周期
  // ───────────────────────────────────────────────────────────────────────────
  describe('CAP token：有效 / 畸形 / 未知 / 重放 / 缺凭据 / cookie 优先', () => {
    it('有效 header 通过；畸形 → 40111；未知/缺失 → 40116|40117；重放（清缓存后）→ 40116|40117；重试恢复', async () => {
      const user = await createAppUser('cap-life')
      const capToken = await mintRawCapToken()

      // 有效 X-Cap-Token
      const validStart = await opaqueStartMiniapp(user.email, PASSWORD, capToken, {
        identifierType: 'email',
      })
      expect(validStart.code).toBe(20000)
      expect(validStart.startData?.identifier).toBe(user.userName)

      // 同一枚举请求，畸形 token
      const { startLoginRequest } = opaque.client.startLogin({ password: PASSWORD })
      const malformed = await miniappRequest(
        'POST',
        '/auth/opaque/login/start',
        { identifier: user.email, start: startLoginRequest },
        { capToken: 'not-a-capjs-token' },
      )
      expect(bodyOf(malformed).code).toBe(CODE.UNAUTHORIZED_BOT_VERIFY_FAILED)

      const unknown = await miniappRequest(
        'POST',
        '/auth/opaque/login/start',
        { identifier: user.email, start: startLoginRequest },
        { capToken: 'deadbeefdeadbeef:cafebabecafebabe' },
      )
      expect([
        CODE.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
        CODE.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
      ]).toContain(bodyOf(unknown).code)

      const missing = await miniappRequest(
        'POST',
        '/auth/opaque/login/start',
        { identifier: user.email, start: startLoginRequest },
        { capToken: null },
      )
      expect([
        CODE.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
        CODE.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
      ]).toContain(bodyOf(missing).code)

      // 重放：首用已通过并消费 cap.js token；清掉本设备 CAP 校验缓存后同 token 不再可用
      await app.get(AppTechCacheCapService).delCapTokenCache(api.deviceId)
      const replay = await miniappRequest(
        'POST',
        '/auth/opaque/login/start',
        { identifier: user.email, start: startLoginRequest },
        { capToken },
      )
      expect([
        CODE.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
        CODE.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
      ]).toContain(bodyOf(replay).code)

      // 重新求解后同一请求重试成功
      const fresh = await mintRawCapToken()
      const retried = await opaqueStartMiniapp(user.email, PASSWORD, fresh, {
        identifierType: 'email',
      })
      expect(retried.code).toBe(20000)
    })

    it('CAP challenge 过期：ttl=1s 后 redeem 返回 success=false', async () => {
      const restoreCapConfig = await overrideAppSettings(app, {
        'app.global.capjs.config': JSON.stringify({
          count: 10,
          size: 16,
          difficulty: 4,
          ttl: 1,
          throttleLimit: 4,
          throttleTtl: 60,
        }),
      })
      try {
        await clearThrottlerState(app)
        const challengeRes = await miniappRequest('POST', '/security/cap/challenge')
        const challenge = challengeRes.body as {
          challenge: { c: number; s: number; d: number }
          token: string
        }
        expect(typeof challenge.token).toBe('string')
        const solutions = solveCapChallenge(challenge.challenge, challenge.token)
        await new Promise((resolve) => setTimeout(resolve, 1_300))
        const redeemRes = await miniappRequest('POST', '/security/cap/redeem', {
          token: challenge.token,
          solutions,
        })
        const body = redeemRes.body as { success?: boolean; message?: string }
        expect(body.success).toBe(false)
        expect(body.message).toMatch(/expired|invalid/i)
      } finally {
        await restoreCapConfig()
      }
    })

    it('cookie 优先于坏 header：浏览器 cookie jar 带有效 CAP cookie 时 miniapp 声明仍通过', async () => {
      const user = await createAppUser('cap-cookie')
      const { startLoginRequest } = opaque.client.startLogin({ password: PASSWORD })
      // api 在引导期已 redeem 一枚 CAP 并持有签名 CAPJS_TOKEN cookie；坏 header 不应覆盖它
      const res = await api.anonWithHeaders(
        'POST',
        api.apiPath('/auth/opaque/login/start'),
        { identifier: user.email, start: startLoginRequest },
        {
          'x-client-type': ClientType.MINIAPP,
          [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: 'not-a-capjs-token',
        },
      )
      expect(bodyOf(res).code).toBe(20000)
      expect(bodyOf<{ identifier: string }>(res).data.identifier).toBe(user.userName)
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // miniapp OPAQUE unified login / set / change / status / payload boundaries
  // ───────────────────────────────────────────────────────────────────────────
  describe('miniapp 统一 OPAQUE：login / OTP reauth 首设 / 改密 / status / 边界', () => {
    it('OTP reauth 首设口令 → 全端下线 → 新口令登录 → 改密 → 旧口令失效', async () => {
      const user = await createAppUser('mini-set-change', PASSWORD)
      // OTP-only app 用户：只有 login 用途的 email/phone，**没有** security 身份锚点 →
      // change-password/finish 的 account_critical step-up 没有可用验证方式。
      // Round8：同一请求里有效的 reauth ticket 就是 sensitive proof 等价物，无需第二次 verify。

      // 1) 首设前用初始口令（fixture 已写 opaque-v1）登录并检查 status
      const session1 = await signedSessionFor(user.userName, PASSWORD)
      const status1 = await miniappSignedRequest(
        'GET',
        '/auth/opaque/user/status',
        {
          accessToken: session1.accessToken,
          sessionKey: session1.sessionKey,
        },
        await mintRawCapToken(),
      )
      expectOk(status1, 'miniapp status before set')
      expect(
        bodyOf<{ set: boolean; usable: boolean; resetRequired: boolean }>(status1).data,
      ).toEqual({
        set: true,
        usable: true,
        resetRequired: false,
      })

      // 2) 用 OTP reauth 票据重新设置（覆盖）口令
      const cap2 = await mintRawCapToken()
      const send = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/reauth/otp/send',
        {
          accessToken: session1.accessToken,
          sessionKey: session1.sessionKey,
        },
        cap2,
        { type: 'email' },
      )
      expectOk(send, 'miniapp reauth otp send')
      const otpCode = await verifyCodeService.getVerifyCodeForAuthUserCache(
        user.userId,
        user.email,
        'reauth',
      )
      expect(otpCode).not.toBeNull()
      const verify = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/reauth/otp/verify',
        {
          accessToken: session1.accessToken,
          sessionKey: session1.sessionKey,
        },
        cap2,
        { type: 'email', verifyCode: String(otpCode) },
      )
      expectOk(verify, 'miniapp reauth otp verify')
      const reauthToken = bodyOf<{ reauthToken: string }>(verify).data.reauthToken

      const setReg = opaque.client.startRegistration({ password: SET_PASSWORD })
      const registerStart = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/register/start',
        {
          accessToken: session1.accessToken,
          sessionKey: session1.sessionKey,
        },
        cap2,
        { start: setReg.registrationRequest, reauthToken },
      )
      expectOk(registerStart, 'miniapp register start')
      const registerResponse = bodyOf<string>(registerStart).data
      const setRecord = opaque.client.finishRegistration({
        clientRegistrationState: setReg.clientRegistrationState,
        registrationResponse: registerResponse,
        password: SET_PASSWORD,
        identifiers: { client: user.userName, server: appName },
      }).registrationRecord
      const registerFinish = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/register/finish',
        {
          accessToken: session1.accessToken,
          sessionKey: session1.sessionKey,
        },
        cap2,
        { finish: setRecord, reauthToken },
      )
      expectOk(registerFinish, 'miniapp register finish')
      expect(bodyOf<boolean>(registerFinish).data).toBe(true)

      // 首设后旧会话失活
      const stale = await miniappSignedRequest(
        'GET',
        '/auth/opaque/user/status',
        {
          accessToken: session1.accessToken,
          sessionKey: session1.sessionKey,
        },
        cap2,
      )
      expect([
        CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
        CODE.UNAUTHORIZED_AUTHZ_VERSION_STALE,
      ]).toContain(bodyOf(stale).code)

      // 3) 新口令登录 + 旧口令失败
      const cap3 = await mintRawCapToken()
      const oldLogin = await opaqueLoginMiniapp(user.userName, PASSWORD, cap3)
      expect(oldLogin.code).toBe(CODE.UNAUTHORIZED_INVALID_CREDENTIALS)
      const session2 = await signedSessionFor(user.userName, SET_PASSWORD)
      const status2 = await miniappSignedRequest(
        'GET',
        '/auth/opaque/user/status',
        {
          accessToken: session2.accessToken,
          sessionKey: session2.sessionKey,
        },
        await mintRawCapToken(),
      )
      expectOk(status2, 'miniapp status after set')
      expect(bodyOf<{ usable: boolean; resetRequired: boolean }>(status2).data).toMatchObject({
        usable: true,
        resetRequired: false,
      })

      // 4) 旧口令 reauth → change-password/start|finish（OTP-only：无 security email/phone）
      const auditSpy = vi.spyOn(AuthAuditService.prototype, 'emit')
      const sid2 = String(decodeJwt(session2.accessToken).sid)
      const cap4 = await mintRawCapToken()
      const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
        password: SET_PASSWORD,
      })
      const reauthStart = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/reauth/start',
        {
          accessToken: session2.accessToken,
          sessionKey: session2.sessionKey,
        },
        cap4,
        { start: startLoginRequest },
      )
      expectOk(reauthStart, 'miniapp reauth start')
      const reauthLoginResponse = bodyOf<string>(reauthStart).data
      const reauthFinishClient = opaque.client.finishLogin({
        clientLoginState,
        loginResponse: reauthLoginResponse,
        password: SET_PASSWORD,
        identifiers: { client: user.userName, server: appName },
      })
      expect(reauthFinishClient).not.toBeNull()
      const reauthFinish = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/reauth/finish',
        {
          accessToken: session2.accessToken,
          sessionKey: session2.sessionKey,
        },
        cap4,
        { finish: reauthFinishClient!.finishLoginRequest },
      )
      expectOk(reauthFinish, 'miniapp reauth finish')
      const changeTicket = bodyOf<{ reauthToken: string }>(reauthFinish).data.reauthToken
      // 票绑定 session2 的 device + sid；签发时未声明操作 → any 占位键，start 时迁移到操作键。
      const ticketHash = createHash('sha256').update(changeTicket).digest('hex')
      const ticketKeyPrefix = `${WalnutAdminConstAppCacheKeys.AUTH_REAUTH_TICKET}:${user.userId}:${api.deviceId}:${sid2}`
      const anyTicketKey = `${ticketKeyPrefix}:any:${ticketHash}`
      const changeTicketKey = `${ticketKeyPrefix}:${AUTH_REAUTH_OPERATION.CHANGE_PASSWORD}:${ticketHash}`
      expect(await api.hasWalnutCacheKey(anyTicketKey), '签发后是未绑定操作的 any 键').toBe(true)

      const changeReg = opaque.client.startRegistration({ password: CHANGE_PASSWORD })
      const changeStart = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/start',
        {
          accessToken: session2.accessToken,
          sessionKey: session2.sessionKey,
        },
        cap4,
        { start: changeReg.registrationRequest, reauthToken: changeTicket },
      )
      expectOk(changeStart, 'miniapp change-password start')
      // start 只验不消费：any 票原子迁移为 change-password 操作键，票仍在。
      expect(await api.hasWalnutCacheKey(anyTicketKey)).toBe(false)
      expect(await api.hasWalnutCacheKey(changeTicketKey), 'start 后票仍在（只验不消费）').toBe(
        true,
      )
      const changeResponse = bodyOf<string>(changeStart).data
      const changeRecord = opaque.client.finishRegistration({
        clientRegistrationState: changeReg.clientRegistrationState,
        registrationResponse: changeResponse,
        password: CHANGE_PASSWORD,
        identifiers: { client: user.userName, server: appName },
      }).registrationRecord
      // Round8：OTP-only 用户无 security email/phone（二次 step-up 无可用方式 → 40000）；
      // 同一请求里有效的 reauth ticket 即等价 sensitive proof → **不带 X-Sign-Ticket** 直接成功。
      const changeFinish = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/finish',
        {
          accessToken: session2.accessToken,
          sessionKey: session2.sessionKey,
        },
        cap4,
        { finish: changeRecord, reauthToken: changeTicket },
      )
      expectOk(
        changeFinish,
        'miniapp change-password finish（reauth ticket 等价 proof，无 X-Sign-Ticket）',
      )
      expect(bodyOf<boolean>(changeFinish).data).toBe(true)
      // controller 的 consumeReauthTicket 是唯一消费点：GETDEL 之后票键消失（只能用一次）。
      expect(await api.hasWalnutCacheKey(changeTicketKey), 'finish 后 reauth 票已消费').toBe(false)
      // 审计：再认证成功 + 改密安全策略（全端下线）均留痕。
      const auditEvents = auditSpy.mock.calls.map(
        ([event]) => event as unknown as Record<string, unknown>,
      )
      expect(auditEvents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: WalnutAdminAuthAuditEvent.REAUTH_VERIFY,
            outcome: 'success',
            userId: user.userId,
            reason: 'opaque-reauth',
            factor: 'password',
            sessionId: sid2,
          }),
          expect.objectContaining({
            type: WalnutAdminAuthAuditEvent.SECURITY_POLICY,
            outcome: 'success',
            userId: user.userId,
            reason: 'updatePass',
          }),
        ]),
      )

      const stale2 = await miniappSignedRequest(
        'GET',
        '/auth/opaque/user/status',
        {
          accessToken: session2.accessToken,
          sessionKey: session2.sessionKey,
        },
        cap4,
      )
      expect([
        CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
        CODE.UNAUTHORIZED_AUTHZ_VERSION_STALE,
      ]).toContain(bodyOf(stale2).code)

      // 新口令登录成功、旧口令失败
      const cap5 = await mintRawCapToken()
      const finalLogin = await opaqueLoginMiniapp(user.userName, CHANGE_PASSWORD, cap5)
      expect(finalLogin.code).toBe(20000)
      expect(finalLogin.data?.clientType).toBe(ClientType.MINIAPP)
      expect(typeof finalLogin.data?.refreshToken).toBe('string')
      const finalClaims = decodeJwt(finalLogin.data!.accessToken)
      expect(finalClaims.realm).toBe('app')
      expect(finalClaims.ct).toBe(ClientType.MINIAPP)

      const cap6 = await mintRawCapToken()
      const oldFinal = await opaqueLoginMiniapp(user.userName, SET_PASSWORD, cap6)
      expect(oldFinal.code).toBe(CODE.UNAUTHORIZED_INVALID_CREDENTIALS)
    })

    it('OTP-only 改密：OTP reauth 票直接完成 finish（无 security email、无 X-Sign-Ticket）→ 票消费一次、旧口令失效', async () => {
      const user = await createAppUser('mini-otp-change', PASSWORD)
      const session = await signedSessionFor(user.userName, PASSWORD)
      const sid = String(decodeJwt(session.accessToken).sid)
      const auditSpy = vi.spyOn(AuthAuditService.prototype, 'emit')
      const cap = await mintRawCapToken()

      // OTP reauth（已验证登录邮箱）→ 一次性 reauth ticket；用户没有任何 security 身份锚点。
      const otpTicket = await obtainOtpReauthToken(user, session, cap)
      expect(
        await api.hasWalnutCacheKey(
          reauthTicketKey(user.userId, api.deviceId, sid, 'any', otpTicket),
        ),
        '签发后票在 any 占位键下',
      ).toBe(true)

      const changedPassword = `Mini-Otp-Change-${SEED}#31`
      const reg = opaque.client.startRegistration({ password: changedPassword })
      const startRes = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/start',
        session,
        cap,
        { start: reg.registrationRequest, reauthToken: otpTicket },
      )
      expectOk(startRes, 'OTP-only change-password start')
      const boundKey = reauthTicketKey(
        user.userId,
        api.deviceId,
        sid,
        AUTH_REAUTH_OPERATION.CHANGE_PASSWORD,
        otpTicket,
      )
      // start 只验不消费：any 票迁移为 change-password 操作键。
      expect(await api.hasWalnutCacheKey(boundKey), 'start 后票绑定到 change-password 键').toBe(
        true,
      )
      const record = opaque.client.finishRegistration({
        clientRegistrationState: reg.clientRegistrationState,
        registrationResponse: bodyOf<string>(startRes).data,
        password: changedPassword,
        identifiers: { client: user.userName, server: appName },
      }).registrationRecord

      // 关键闭环：不带 X-Sign-Ticket，只凭同一请求内有效的 OTP reauth 票即可完成改密。
      const finishRes = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/finish',
        session,
        cap,
        { finish: record, reauthToken: otpTicket },
      )
      expectOk(finishRes, 'OTP-only change-password finish（免二次 step-up）')
      expect(bodyOf<boolean>(finishRes).data).toBe(true)
      expect(await api.hasWalnutCacheKey(boundKey), 'finish 后 reauth 票已被 GETDEL 消费').toBe(
        false,
      )

      // 审计：OTP 再认证成功 + 改密触发全端下线（security-policy）。
      const auditEvents = auditSpy.mock.calls.map(
        ([event]) => event as unknown as Record<string, unknown>,
      )
      expect(auditEvents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: WalnutAdminAuthAuditEvent.REAUTH_VERIFY,
            outcome: 'success',
            userId: user.userId,
            reason: 'otp-reauth',
            factor: 'otp',
            sessionId: sid,
          }),
          expect.objectContaining({
            type: WalnutAdminAuthAuditEvent.SECURITY_POLICY,
            outcome: 'success',
            userId: user.userId,
            reason: 'updatePass',
          }),
        ]),
      )

      // 旧口令失效、新口令可登录。
      const capOld = await mintRawCapToken()
      expect((await opaqueLoginMiniapp(user.userName, PASSWORD, capOld)).code).toBe(
        CODE.UNAUTHORIZED_INVALID_CREDENTIALS,
      )
      const capNew = await mintRawCapToken()
      expect((await opaqueLoginMiniapp(user.userName, changedPassword, capNew)).code).toBe(20000)
    })

    it('有 security email 的账号：带有效 reauth ticket 仍 40119（不消费 reauth 票）；带 X-Sign-Ticket + reauth 才成功', async () => {
      const user = await createAppUser('mini-with-security', PASSWORD)
      await seedSensitiveEmailAnchor(app, user.userId, 'mini-with-security')
      const session = await signedSessionFor(user.userName, PASSWORD)
      const sid = String(decodeJwt(session.accessToken).sid)
      const cap = await mintRawCapToken()
      const reauthTicket = await obtainPasswordReauthToken(user.userName, PASSWORD, session, cap)

      const changedPassword = `Mini-Sec-Change-${SEED}#41`
      const reg = opaque.client.startRegistration({ password: changedPassword })
      const startRes = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/start',
        session,
        cap,
        { start: reg.registrationRequest, reauthToken: reauthTicket },
      )
      expectOk(startRes, 'security-email: change-password start')
      const record = opaque.client.finishRegistration({
        clientRegistrationState: reg.clientRegistrationState,
        registrationResponse: bodyOf<string>(startRes).data,
        password: changedPassword,
        identifiers: { client: user.userName, server: appName },
      }).registrationRecord
      const reauthKey = reauthTicketKey(
        user.userId,
        api.deviceId,
        sid,
        AUTH_REAUTH_OPERATION.CHANGE_PASSWORD,
        reauthTicket,
      )
      expect(await api.hasWalnutCacheKey(reauthKey)).toBe(true)

      const finishBody = { finish: record, reauthToken: reauthTicket }

      // 账号有可用 step-up 方式（security email）：即便带有效 reauth ticket，也不能免第二次验证 ——
      // 仍 40119 + challenge；且 reauth 票不被消费（留给带 X-Sign-Ticket 的同请求重放）。
      const denied = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/finish',
        session,
        cap,
        finishBody,
      )
      const deniedMeta = (
        bodyOf(denied) as unknown as {
          meta?: {
            challengeId?: string
            level?: string
            operationType?: string
            availableMethods?: string[]
            reason?: string
          }
        }
      ).meta
      expect(bodyOf(denied).code, '有可用方式 + 有效 reauth ticket 仍 40119').toBe(
        CODE.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      )
      expect(deniedMeta?.availableMethods ?? []).toContain('email')
      expect(deniedMeta?.operationType).toBe('password_change')
      expect(deniedMeta?.level).toBe('account_critical')
      expect(deniedMeta?.reason).toBe('ticket_missing')
      const challengeId = deniedMeta?.challengeId ?? ''
      expect(challengeId).not.toBe('')
      expect(await api.hasWalnutCacheKey(reauthKey), '40119 不消费 reauth 票').toBe(true)

      // 拿到匹配本请求绑定的敏感票后，带 X-Sign-Ticket + 同一 reauth 票重放 → 才成功。
      const sensitiveTicket = await issueSensitiveTicketFromChallenge(app, challengeId)
      expect(sensitiveTicket).not.toBeNull()
      const finishRes = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/finish',
        session,
        cap,
        finishBody,
        { 'x-sign-ticket': sensitiveTicket! },
      )
      expectOk(finishRes, '带 X-Sign-Ticket + reauth 改密成功')
      expect(bodyOf<boolean>(finishRes).data).toBe(true)
      expect(await api.hasWalnutCacheKey(reauthKey), 'finish 后 reauth 票被 controller 消费').toBe(
        false,
      )

      // 真实改密已落库：旧口令失效、新口令可登录。
      const capOld = await mintRawCapToken()
      expect((await opaqueLoginMiniapp(user.userName, PASSWORD, capOld)).code).toBe(
        CODE.UNAUTHORIZED_INVALID_CREDENTIALS,
      )
      const capNew = await mintRawCapToken()
      expect((await opaqueLoginMiniapp(user.userName, changedPassword, capNew)).code).toBe(20000)
    })

    it('无效 / 缺失 / 错操作 / 过期 reauth ticket 均不能绕过 sensitive（回落 step-up → 40000）', async () => {
      const user = await createAppUser('mini-reauth-bypass', PASSWORD)
      const session = await signedSessionFor(user.userName, PASSWORD)
      const sid = String(decodeJwt(session.accessToken).sid)
      const cap = await mintRawCapToken()
      const finishBody = (reauthToken?: string) => ({
        finish: 'opaque-record-placeholder',
        ...(reauthToken === undefined ? {} : { reauthToken }),
      })
      const expectStepUpFallback = (res: Awaited<ReturnType<typeof miniappSignedRequest>>) => {
        const body = bodyOf(res)
        expect(body.code).toBe(CODE.BAD_REQUEST)
        expect((body as unknown as { _devMsg?: string })._devMsg).toBe(
          'business.auth.noVerifyMethodAvailable',
        )
      }

      // ① 伪造 / 未知票（无这段逻辑时 controller 会 40103，不应是 20000）。
      expectStepUpFallback(
        await miniappSignedRequest(
          'POST',
          '/auth/opaque/user/change-password/finish',
          session,
          cap,
          finishBody('0'.repeat(64)),
        ),
      )

      // ② 缺 reauthToken：同样回落 step-up（不是 20000，也不是 40099）。
      expectStepUpFallback(
        await miniappSignedRequest(
          'POST',
          '/auth/opaque/user/change-password/finish',
          session,
          cap,
          finishBody(),
        ),
      )

      // ③ 错操作：把一枚票先绑定到 register，再拿到 change-password/finish 用 → 找不到票。
      const registerTicket = await obtainPasswordReauthToken(user.userName, PASSWORD, session, cap)
      const registerReg = opaque.client.startRegistration({ password: `Mini-Reg-${SEED}#55` })
      const registerStart = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/register/start',
        session,
        cap,
        { start: registerReg.registrationRequest, reauthToken: registerTicket },
      )
      expectOk(registerStart, 'bind reauth ticket to register')
      expectStepUpFallback(
        await miniappSignedRequest(
          'POST',
          '/auth/opaque/user/change-password/finish',
          session,
          cap,
          finishBody(registerTicket),
        ),
      )

      // ④ 过期：change-password/start 绑定后把票键 TTL 压到 1s，过期再 finish → 回落 step-up。
      const expiringTicket = await obtainPasswordReauthToken(user.userName, PASSWORD, session, cap)
      const expReg = opaque.client.startRegistration({ password: `Mini-Exp-${SEED}#66` })
      const expStart = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/start',
        session,
        cap,
        { start: expReg.registrationRequest, reauthToken: expiringTicket },
      )
      expectOk(expStart, 'change-password start before expiry')
      const expKey = reauthTicketKey(
        user.userId,
        api.deviceId,
        sid,
        AUTH_REAUTH_OPERATION.CHANGE_PASSWORD,
        expiringTicket,
      )
      expect(await api.hasWalnutCacheKey(expKey)).toBe(true)
      // 压到 1ms TTL 并短轮询直到 Redis 键真正到期（不依赖固定 sleep）。
      const redis = app.get(AppTechRedisService).getClient()
      const rawExpKey = walnutCacheKey(expKey)
      await redis.pExpire(rawExpKey, 1)
      const expiryDeadline = Date.now() + 2_000
      while (Date.now() < expiryDeadline && (await redis.exists(rawExpKey)) > 0) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      expect(await api.hasWalnutCacheKey(expKey), 'TTL 到达后票键消失').toBe(false)
      expectStepUpFallback(
        await miniappSignedRequest(
          'POST',
          '/auth/opaque/user/change-password/finish',
          session,
          cap,
          finishBody(expiringTicket),
        ),
      )
    })

    it('跨设备 reauth 票不能绕过：设备 B 拿设备 A 的改密票 → 40000；A 原票未被烧仍可消费', async () => {
      const user = await createAppUser('mini-cross-device', PASSWORD)
      // 默认 app×miniapp 是 on_new_login=replace（同端新设备会替换旧设备）；本用例需要 A/B 并存。
      const [policyBefore] = await pg().query<
        Array<{ on_new_login: string | null; max_sessions: number | null }>
      >(
        `SELECT on_new_login, max_sessions FROM auth_client_policy
          WHERE realm = 'app' AND client_type = 'miniapp'`,
      )
      await pg().query(
        `UPDATE auth_client_policy SET on_new_login = 'allow', max_sessions = 5, updated_at = now()
          WHERE realm = 'app' AND client_type = 'miniapp'`,
      )
      app.get(AuthClientPolicyService).invalidate('app', 'miniapp')

      const secondClient = await WalnutApiClient.create(app)
      trackDevice(secondClient)
      try {
        const sessionA = await signedSessionFor(user.userName, PASSWORD)
        const sessionB = await signedSessionFor(user.userName, PASSWORD, secondClient)
        const sidA = String(decodeJwt(sessionA.accessToken).sid)
        const sidB = String(decodeJwt(sessionB.accessToken).sid)
        expect(sidA).not.toBe(sidB)

        const capA = await mintRawCapToken()
        const ticket = await obtainPasswordReauthToken(user.userName, PASSWORD, sessionA, capA)
        const reg = opaque.client.startRegistration({ password: `Mini-Cross-${SEED}#88` })
        const startRes = await miniappSignedRequest(
          'POST',
          '/auth/opaque/user/change-password/start',
          sessionA,
          capA,
          { start: reg.registrationRequest, reauthToken: ticket },
        )
        expectOk(startRes, 'cross-device: device A change-password start')
        const record = opaque.client.finishRegistration({
          clientRegistrationState: reg.clientRegistrationState,
          registrationResponse: bodyOf<string>(startRes).data,
          password: `Mini-Cross-${SEED}#88`,
          identifiers: { client: user.userName, server: appName },
        }).registrationRecord

        // 设备 B（不同 deviceId + sid）拿设备 A 的票：assert 不匹配 → 回落 step-up → OTP-only 40000。
        const capB = await mintRawCapToken(secondClient)
        const crossAttempt = await miniappSignedRequest(
          'POST',
          '/auth/opaque/user/change-password/finish',
          sessionB,
          capB,
          { finish: record, reauthToken: ticket },
          {},
          secondClient,
        )
        const crossBody = bodyOf(crossAttempt)
        expect(crossBody.code, '跨设备票不能当 sensitive proof').toBe(CODE.BAD_REQUEST)
        expect((crossBody as unknown as { _devMsg?: string })._devMsg).toBe(
          'business.auth.noVerifyMethodAvailable',
        )

        const ticketKeyA = reauthTicketKey(
          user.userId,
          api.deviceId,
          sidA,
          AUTH_REAUTH_OPERATION.CHANGE_PASSWORD,
          ticket,
        )
        expect(await api.hasWalnutCacheKey(ticketKeyA), '跨设备失败不消费 A 的原票').toBe(true)

        // 设备 A 用同一枚票完成 → 成功：票本身有效，设备 B 只是被 user/device/sid 绑定拒绝。
        const finishA = await miniappSignedRequest(
          'POST',
          '/auth/opaque/user/change-password/finish',
          sessionA,
          capA,
          { finish: record, reauthToken: ticket },
        )
        expectOk(finishA, 'cross-device: device A change-password finish')
        expect(await api.hasWalnutCacheKey(ticketKeyA), 'A 消费后票键消失').toBe(false)
      } finally {
        await pg().query(
          `UPDATE auth_client_policy SET on_new_login = $1, max_sessions = $2, updated_at = now()
            WHERE realm = 'app' AND client_type = 'miniapp'`,
          [policyBefore?.on_new_login ?? null, policyBefore?.max_sessions ?? null],
        )
        app.get(AuthClientPolicyService).invalidate('app', 'miniapp')
      }
    })

    it('其他高敏端点不认 reauth 票：totp/unbind 仍走 step-up（40000）；同一枚票仅在声明的 change-password/finish 可用', async () => {
      const user = await createAppUser('mini-other-sensitive', PASSWORD)
      const session = await signedSessionFor(user.userName, PASSWORD)
      const cap = await mintRawCapToken()
      const ticket = await obtainPasswordReauthToken(user.userName, PASSWORD, session, cap)

      // 未声明 reauthOperation 的端点：body 里塞 reauth token 也不能当 sensitive proof。
      const unbind = await miniappSignedRequest(
        'DELETE',
        '/system/user/mfa/totp/unbind',
        session,
        cap,
        { reauthToken: ticket },
      )
      const unbindBody = bodyOf(unbind)
      expect(unbindBody.code, 'totp/unbind 无 X-Sign-Ticket → 仍 40000').toBe(CODE.BAD_REQUEST)
      expect((unbindBody as unknown as { _devMsg?: string })._devMsg).toBe(
        'business.auth.noVerifyMethodAvailable',
      )

      // 同一枚票仍有效：在显式声明的 change-password/finish 上可以直接用（证明拒绝只是端点未声明）。
      const changedPassword = `Mini-Other-${SEED}#99`
      const reg = opaque.client.startRegistration({ password: changedPassword })
      const startRes = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/start',
        session,
        cap,
        { start: reg.registrationRequest, reauthToken: ticket },
      )
      expectOk(startRes, 'other-sensitive: change-password start')
      const record = opaque.client.finishRegistration({
        clientRegistrationState: reg.clientRegistrationState,
        registrationResponse: bodyOf<string>(startRes).data,
        password: changedPassword,
        identifiers: { client: user.userName, server: appName },
      }).registrationRecord
      const finishRes = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/finish',
        session,
        cap,
        { finish: record, reauthToken: ticket },
      )
      expectOk(finishRes, 'same reauth ticket works on declared change-password finish')
      expect(bodyOf<boolean>(finishRes).data).toBe(true)
    })

    it('miniapp 畸形/超长/越权 payload：40099 / 40103 / 40122', async () => {
      const user = await createAppUser('mini-bounds', PASSWORD)
      const cap = await mintRawCapToken()
      const { startLoginRequest } = opaque.client.startLogin({ password: PASSWORD })

      const oversized = await miniappRequest(
        'POST',
        '/auth/opaque/login/start',
        { identifier: `${'a'.repeat(250)}@example.com`, start: startLoginRequest },
        { capToken: cap },
      )
      expect(bodyOf(oversized).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)

      const extraField = await miniappRequest(
        'POST',
        '/auth/opaque/login/start',
        { identifier: user.userName, start: startLoginRequest, extra: 1 },
        { capToken: cap },
      )
      expect(bodyOf(extraField).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)

      // 非法声明端：CAP 守卫按声明/凭据顺序先判；用已持有有效 CAP cookie 的浏览器客户端
      // 走到 RealmGuard 的 40099（与 server-e2e smoke 同口径），不伪造 header 绕过。
      await clearThrottlerState(app)
      const invalidClientType = await api.anonWithHeaders(
        'POST',
        api.apiPath('/auth/opaque/login/start'),
        { identifier: user.userName, start: startLoginRequest },
        { 'x-client-type': 'smart-fridge' },
      )
      expect(bodyOf(invalidClientType).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)

      // 用正确口令 start 但 finish 畸形 → 40103；无 state finish → 40103
      const started = await opaqueStartMiniapp(user.userName, PASSWORD, cap)
      expect(started.code).toBe(20000)
      const malformedFinish = await miniappRequest(
        'POST',
        '/auth/opaque/login/finish',
        { userName: user.userName, finish: 'malformed-finish' },
        { capToken: cap },
      )
      expect(bodyOf(malformedFinish).code).toBe(CODE.UNAUTHORIZED_INVALID_CREDENTIALS)
      const noStateFinish = await miniappRequest(
        'POST',
        '/auth/opaque/login/finish',
        { userName: user.userName, finish: 'another-malformed-finish' },
        { capToken: cap },
      )
      expect(bodyOf(noStateFinish).code).toBe(CODE.UNAUTHORIZED_INVALID_CREDENTIALS)

      // 已登录 miniapp：register/start 缺 reauthToken → 40099；伪票 → 40103
      const session = await signedSessionFor(user.userName, PASSWORD)
      const cap2 = await mintRawCapToken()
      const noTicket = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/register/start',
        {
          accessToken: session.accessToken,
          sessionKey: session.sessionKey,
        },
        cap2,
        { start: startLoginRequest },
      )
      expect(bodyOf(noTicket).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)
      const forged = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/register/start',
        {
          accessToken: session.accessToken,
          sessionKey: session.sessionKey,
        },
        cap2,
        { start: startLoginRequest, reauthToken: '0'.repeat(64) },
      )
      expect(bodyOf(forged).code).toBe(CODE.UNAUTHORIZED_INVALID_CREDENTIALS)
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // refresh rotation / reuse / CAP / cross-client
  // ───────────────────────────────────────────────────────────────────────────
  describe('miniapp refresh：轮换 / 宽限期 / 跨端 / CAP / reuse detection', () => {
    async function miniappRefresh(
      refreshToken: string,
      options: {
        capToken?: string | null
        headers?: Record<string, string>
        bodyClientType?: string
      } = {},
    ) {
      return miniappRequest(
        'POST',
        '/auth/refresh',
        {
          refreshToken,
          ...(options.bodyClientType === undefined ? {} : { clientType: options.bodyClientType }),
        },
        {
          capToken: options.capToken === undefined ? null : options.capToken,
          headers: options.headers,
        },
      )
    }

    async function activeMiniRows(userId: string, deviceId: string) {
      return pg().query<
        Array<{ jti: string; revoked: boolean; revoke_reason: string | null; created_at: string }>
      >(
        `SELECT jti, revoked, revoke_reason, created_at FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND client_type = 'miniapp'
          ORDER BY created_at DESC`,
        [userId, deviceId],
      )
    }

    it('body RT 轮换 → 宽限期内旧 RT 重放 40102（不撤销后继）→ 跨端声明 40121 → 缺 CAP 拒绝 → 宽限期外 40124', async () => {
      const user = await createAppUser('mini-refresh', PASSWORD)
      const session = await signedSessionFor(user.userName, PASSWORD)
      const oldRt = session.refreshToken
      const cap = await mintRawCapToken()

      const first = await miniappRefresh(oldRt, { capToken: cap })
      expectOk(first, 'miniapp refresh 1')
      const data1 = bodyOf<{ accessToken: string; refreshToken: string; clientType: string }>(
        first,
      ).data
      expect(data1.clientType).toBe(ClientType.MINIAPP)
      expect(data1.accessToken).not.toBe(session.accessToken)
      expect(data1.refreshToken).not.toBe(oldRt)
      expect(decodeJwt(data1.accessToken).ct).toBe(ClientType.MINIAPP)

      // 宽限期内重放旧 RT：40102（rotate 行）；后继行未被撤销
      const replayInGrace = await miniappRefresh(oldRt, { capToken: cap })
      expect(bodyOf(replayInGrace).code).toBe(CODE.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
      const rowsAfterGrace = await activeMiniRows(user.userId, api.deviceId)
      expect(rowsAfterGrace.filter((row) => row.revoked === false)).toHaveLength(1)
      expect(rowsAfterGrace.find((row) => row.revoked === false)?.jti).toBe(data1.refreshToken)

      // 跨端声明（body + header 都是 mobile-app）→ 40121，不轮换
      const cross = await miniappRefresh(data1.refreshToken, {
        capToken: cap,
        bodyClientType: ClientType.MOBILE_APP,
        headers: { 'x-client-type': ClientType.MOBILE_APP },
      })
      expect(bodyOf(cross).code).toBe(CODE.UNAUTHORIZED_CLIENT_MISMATCH)
      const rowsAfterCross = await activeMiniRows(user.userId, api.deviceId)
      expect(rowsAfterCross.filter((row) => row.revoked === false)).toHaveLength(1)

      // 缺 CAP（不带 X-Cap-Token、无 cookie）→ 40116/40117
      const noCap = await miniappRefresh(data1.refreshToken, { capToken: null })
      expect([
        CODE.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
        CODE.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
      ]).toContain(bodyOf(noCap).code)

      // 带新鲜 CAP 正常再轮换一次
      const cap2 = await mintRawCapToken()
      const second = await miniappRefresh(data1.refreshToken, { capToken: cap2 })
      expectOk(second, 'miniapp refresh 2')
      const data2 = bodyOf<{ accessToken: string; refreshToken: string }>(second).data
      expect(data2.refreshToken).not.toBe(data1.refreshToken)
      const rowsAfterSecond = await activeMiniRows(user.userId, api.deviceId)
      expect(rowsAfterSecond.filter((row) => row.revoked === false)).toHaveLength(1)

      // 宽限期外重放：把后继行年龄推到 1 小时前，再重放已 rotate 的 data1.refreshToken
      await pg().query(
        `UPDATE auth_refresh_token
            SET created_at = now() - interval '1 hour'
          WHERE user_id = $1 AND device_id = $2 AND client_type = 'miniapp' AND revoked = false`,
        [user.userId, api.deviceId],
      )
      const cap3 = await mintRawCapToken()
      const reuse = await miniappRefresh(data1.refreshToken, { capToken: cap3 })
      expect(bodyOf(reuse).code).toBe(CODE.UNAUTHORIZED_RT_REUSE_DETECTED)
      const rowsAfterReuse = await activeMiniRows(user.userId, api.deviceId)
      expect(rowsAfterReuse.every((row) => row.revoked)).toBe(true)
      expect(rowsAfterReuse.some((row) => row.revoke_reason === 'userKickOther')).toBe(true)

      // 旧 AT 立即失效（会话已清）→ 40101；后继 RT 也已撤销 → 40102
      const cap4 = await mintRawCapToken()
      const stale = await miniappSignedRequest(
        'GET',
        '/auth/permissions',
        { accessToken: data2.accessToken, sessionKey: session.sessionKey },
        cap4,
      )
      expect([
        CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
        CODE.UNAUTHORIZED_AUTHZ_VERSION_STALE,
      ]).toContain(bodyOf(stale).code)
      const after = await miniappRefresh(data2.refreshToken, { capToken: cap4 })
      expect(bodyOf(after).code).toBe(CODE.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
    })

    it('已撤销原生 RT + servicewechat Referer：header/body RT 走 origin 原生通道放行 → 40102 + meta.revokeReason（非 40000）', async () => {
      const user = await createAppUser('mini-origin-revoked', PASSWORD)
      const session = await signedSessionFor(user.userName, PASSWORD)
      await pg().query(
        `UPDATE auth_refresh_token SET revoked = true, revoke_reason = 'userKickOther' WHERE jti = $1`,
        [session.refreshToken],
      )
      const cap = await mintRawCapToken()
      const referer = 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html'

      // 真 miniapp 通道：RT 只走 x-refresh-token 头（body 为空）；servicewechat Referer 不再被 40000 拦截。
      const headerChannel = await miniappRequest(
        'POST',
        '/auth/refresh',
        {},
        {
          capToken: cap,
          headers: {
            [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: session.refreshToken,
            Referer: referer,
            Origin: 'https://servicewechat.com',
          },
        },
      )
      expect(bodyOf(headerChannel).code).toBe(CODE.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
      expect(bodyOf<{ meta?: { revokeReason?: string } }>(headerChannel).meta?.revokeReason).toBe(
        'userKickOther',
      )

      // body RT 通道同构（mobile-app 即走此通道）；用同一 miniapp revoked 行验证 origin 豁免。
      const cap2 = await mintRawCapToken()
      const bodyChannel = await miniappRequest(
        'POST',
        '/auth/refresh',
        { refreshToken: session.refreshToken },
        { capToken: cap2, headers: { Referer: referer, Origin: 'https://servicewechat.com' } },
      )
      expect(bodyOf(bodyChannel).code).toBe(CODE.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
      expect(bodyOf<{ meta?: { revokeReason?: string } }>(bodyChannel).meta?.revokeReason).toBe(
        'userKickOther',
      )
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // Origin / Referer guard
  // ───────────────────────────────────────────────────────────────────────────
  describe('Origin/Referer 同源守卫（refresh / signout）', () => {
    it('浏览器：跨站 Origin/Referer、servicewechat Referer、Origin:null 均 40000；无来源放行', async () => {
      // adminApi 已在 beforeAll 完成 admin-web OPAQUE 登录（RT cookie）。
      const before = await pg().query<Array<{ jti: string; revoked: boolean }>>(
        `SELECT jti, revoked FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND client_type = 'admin-web'
          ORDER BY created_at DESC`,
        [rootFixture!.userId, adminApi.deviceId],
      )
      const activeBefore = before.filter((row) => row.revoked === false)
      expect(activeBefore.length).toBeGreaterThanOrEqual(1)

      const deniedHeaders: Array<{ label: string; headers: Record<string, string> }> = [
        { label: 'evil Origin', headers: { Origin: 'https://evil.example.com' } },
        {
          label: 'evil Referer',
          headers: { Referer: 'https://evil.example.com/attack.html' },
        },
        {
          label: 'servicewechat Referer without miniapp declaration',
          headers: {
            Referer: 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html',
          },
        },
        { label: 'Origin null', headers: { Origin: 'null' } },
        { label: 'malformed Origin', headers: { Origin: '%%%not-a-url' } },
        {
          label: 'evil Origin + servicewechat Referer',
          headers: {
            Origin: 'https://evil.example.com',
            Referer: 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html',
          },
        },
      ]
      for (const item of deniedHeaders) {
        const refresh = await adminApi.root(
          'POST',
          adminApi.apiPath('/auth/refresh'),
          undefined,
          item.headers,
        )
        expect(bodyOf(refresh).code, `refresh ${item.label}`).toBe(CODE.BAD_REQUEST)
        const signout = await adminApi.root(
          'POST',
          adminApi.apiPath('/auth/signout'),
          undefined,
          item.headers,
        )
        expect(bodyOf(signout).code, `signout ${item.label}`).toBe(CODE.BAD_REQUEST)
      }

      // 被拒请求不轮换 / 不撤销
      const afterDenied = await pg().query<Array<{ jti: string; revoked: boolean }>>(
        `SELECT jti, revoked FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND client_type = 'admin-web'
          ORDER BY created_at DESC`,
        [rootFixture!.userId, adminApi.deviceId],
      )
      expect(afterDenied.filter((row) => row.revoked === false)).toEqual(activeBefore)

      // 无 Origin/Referer 的 CLI/原生请求放行（既有契约）
      const allowed = await adminApi.root('POST', adminApi.apiPath('/auth/refresh'))
      expectOk(allowed, 'browser refresh without Origin/Referer')
    })

    it('miniapp：servicewechat Referer/Origin 放行；无 Referer 也放行；凭据走 body RT', async () => {
      const user = await createAppUser('mini-origin', PASSWORD)
      const session = await signedSessionFor(user.userName, PASSWORD)

      const cap = await mintRawCapToken()
      const withServiceWechat = await miniappRequest(
        'POST',
        '/auth/refresh',
        { refreshToken: session.refreshToken, clientType: ClientType.MINIAPP },
        {
          capToken: cap,
          headers: {
            Referer: 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html',
            Origin: 'https://servicewechat.com',
          },
        },
      )
      expectOk(withServiceWechat, 'miniapp refresh with servicewechat Referer')
      const data = bodyOf<{ accessToken: string; refreshToken: string; clientType: string }>(
        withServiceWechat,
      ).data
      expect(data.clientType).toBe(ClientType.MINIAPP)
      expect(data.refreshToken).not.toBe(session.refreshToken)

      const cap2 = await mintRawCapToken()
      const noReferer = await miniappRequest(
        'POST',
        '/auth/refresh',
        { refreshToken: data.refreshToken, clientType: ClientType.MINIAPP },
        { capToken: cap2 },
      )
      expectOk(noReferer, 'miniapp refresh without Referer')
    })
  })
})
