import type { NestExpressApplication } from '@nestjs/platform-express'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { AuthOpaqueCoreService } from '@walnut-server/auth'
import { AppTechCacheCapService, AppTechCacheVerifyCodeService } from '@walnut-server/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { SysUserIdentitySharedService, SysUserSharedService } from '@walnut-server/identity'
import {
  ClientType,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../../helpers/auth-login'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'
import { clearOtpSendQuota } from '../../helpers/otp-abuse'
import { seedSensitiveEmailAnchor } from '../../helpers/sensitive-availability'
import {
  buildSignV2TestHeaders,
  computeDualFactorSign,
  deriveApiSignKey,
  solveCapChallenge,
} from '../../helpers/sign-handshake'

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

  async function withoutCookies<T>(fn: () => Promise<T>): Promise<T> {
    const keys = [
      WalnutAdminConstCookieKeys.RT_JTI,
      WalnutAdminConstCookieKeys.CAPJS_TOKEN,
      WalnutAdminConstCookieKeys.DEVICE_ID,
      WalnutAdminConstCookieKeys.SIGN_TICKET,
    ]
    const snapshot = keys.map((key) => [key, api.getCookie(key)] as const)
    for (const key of keys) api.dropCookie(key)
    try {
      return await fn()
    } finally {
      for (const [key, value] of snapshot) {
        if (value !== undefined) api.setCookie(key, value)
      }
    }
  }

  function miniHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return {
      'x-client-type': ClientType.MINIAPP,
      'x-device-id': api.deviceId,
      'X-Fingerprint': api.deviceId,
      ...extra,
    }
  }

  async function miniappRequest(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    options: {
      capToken?: string | null
      headers?: Record<string, string>
      authToken?: string
    } = {},
  ) {
    const headers: Record<string, string> = miniHeaders(options.headers)
    if (options.capToken !== null && options.capToken !== undefined && options.capToken !== '') {
      headers[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN] = options.capToken
    }
    if (options.authToken !== undefined) {
      headers.authorization = `Bearer ${options.authToken}`
    }
    return withoutCookies(async () => api.unsigned(method, api.apiPath(path), body, headers))
  }

  async function mintRawCapToken(): Promise<string> {
    await clearThrottlerState(app)
    const challengeRes = await miniappRequest('POST', '/security/cap/challenge')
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
    const redeemRes = await miniappRequest('POST', '/security/cap/redeem', {
      token: challengeBody.token,
      solutions,
    })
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
    options: { identifierType?: string; headers?: Record<string, string> } = {},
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
      { capToken, headers: options.headers },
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
    options: { headers?: Record<string, string> } = {},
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
      { capToken, headers: options.headers },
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

  async function miniappSignedRequest(
    method: 'GET' | 'POST',
    path: string,
    auth: { accessToken: string; sessionKey: string },
    capToken: string | null,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ) {
    const timestamp = Date.now()
    const nonce = randomUUID().replaceAll('-', '')
    const raw = buildSignRaw({
      method,
      path,
      body,
      timestamp,
      nonce,
      ua: MINIAPP_SIGN_UA,
    })
    const sign = computeDualFactorSign(
      raw,
      deriveApiSignKey(auth.sessionKey, api.handshakeAesKey, api.handshakeHkdfInfo),
    )
    return miniappRequest(method, path, body, {
      capToken,
      authToken: auth.accessToken,
      headers: {
        'x-sign': sign,
        'x-nonce': nonce,
        'x-timestamp': String(timestamp),
        ...extraHeaders,
      },
    })
  }

  /** Round7：`/security/sensitive/verify` 在 required-v2 清单中，单独走 v2 签名。 */
  async function miniappSignedV2Request(
    method: 'GET' | 'POST',
    path: string,
    auth: { accessToken: string; sessionKey: string },
    capToken: string | null,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ) {
    const signed = buildSignV2TestHeaders({
      method,
      url: path,
      body,
      sessionKey: auth.sessionKey,
      aesKey: api.handshakeAesKey,
      ua: MINIAPP_SIGN_UA,
      apiPrefix: 'w',
      apiVersion: '1',
    })
    return miniappRequest(method, path, body, {
      capToken,
      authToken: auth.accessToken,
      headers: {
        'x-sign-version': signed.headers['X-Sign-Version'] ?? '2',
        'x-sign': signed.headers['X-Sign'] ?? '',
        'x-nonce': signed.headers['X-Nonce'] ?? '',
        'x-timestamp': signed.headers['X-Timestamp'] ?? '',
        ...extraHeaders,
      },
    })
  }

  async function signedSessionFor(
    identifier: string,
    password: string,
  ): Promise<{
    accessToken: string
    sessionKey: string
    refreshToken: string
  }> {
    const capToken = await mintRawCapToken()
    const login = await opaqueLoginMiniapp(identifier, password, capToken)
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
      // 一次性 ticket：改密 finish 需高敏验证；给该 app 用户挂 security email 锚点，
      // 下面通过真实 verify（email 码）拿 ticket 后重放一次（不再有 15 分钟旧授权）。
      const anchorEmail = await seedSensitiveEmailAnchor(app, user.userId, 'mini-set-change')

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

      // 4) 旧口令 reauth → change-password/start|finish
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
      const changeResponse = bodyOf<string>(changeStart).data
      const changeRecord = opaque.client.finishRegistration({
        clientRegistrationState: changeReg.clientRegistrationState,
        registrationResponse: changeResponse,
        password: CHANGE_PASSWORD,
        identifiers: { client: user.userName, server: appName },
      }).registrationRecord
      const changeFinishBody = { finish: changeRecord, reauthToken: changeTicket }
      const changeFinishDenied = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/finish',
        {
          accessToken: session2.accessToken,
          sessionKey: session2.sessionKey,
        },
        cap4,
        changeFinishBody,
      )
      const deniedBody = bodyOf<{
        code: number
        meta?: {
          challengeId?: string
          level?: string
          operationType?: string
          availableMethods?: string[]
        }
      }>(changeFinishDenied)
      expect(deniedBody.code, '改密 finish 缺一次性 ticket → 40119').toBe(
        CODE.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      )
      const challengeId = deniedBody.meta?.challengeId ?? ''
      expect(challengeId).not.toBe('')
      expect(deniedBody.meta?.availableMethods ?? []).toContain('email')

      // 真实 verify：写入 security email 验证码 → /security/sensitive/verify → ticket。
      const emailCode = 246810
      await verifyCodeService.setVerifyCodeForAuthUserCache(
        user.userId,
        anchorEmail,
        emailCode,
        300,
        'identity:security',
      )
      const verifyTicket = await miniappSignedV2Request(
        'POST',
        '/security/sensitive/verify',
        {
          accessToken: session2.accessToken,
          sessionKey: session2.sessionKey,
        },
        await mintRawCapToken(),
        {
          level: deniedBody.meta?.level ?? 'account_critical',
          operationType: deniedBody.meta?.operationType ?? 'password_change',
          method: 'email',
          credential: String(emailCode),
          challengeId,
        },
      )
      expectOk(verifyTicket, 'miniapp sensitive verify email')
      const ticket = bodyOf<{ ticket: string }>(verifyTicket).data.ticket
      expect(ticket).toMatch(/^st_/)

      const changeFinish = await miniappSignedRequest(
        'POST',
        '/auth/opaque/user/change-password/finish',
        {
          accessToken: session2.accessToken,
          sessionKey: session2.sessionKey,
        },
        await mintRawCapToken(),
        changeFinishBody,
        { 'x-sign-ticket': ticket },
      )
      expectOk(changeFinish, 'miniapp change-password finish')
      expect(bodyOf<boolean>(changeFinish).data).toBe(true)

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
