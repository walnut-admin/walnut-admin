import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import type { TestSessionKeyRegistration } from '../../helpers/sign-handshake'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { AuthOpaqueCoreService } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { SysUserIdentitySharedService, SysUserSharedService } from '@walnut-server/identity'
import {
  ClientType,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../../helpers/auth-login'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'
import { buildSignV3TestHeaders, solveCapChallenge } from '../../helpers/sign-handshake'

/**
 * 小程序 WXWebAssembly 适配后的真实 HTTP 认证闭环（CAP cap-wx + OPAQUE password）：
 * - `/auth/capabilities` 对 miniapp 返回 capSolver='cap-wx' / opaqueClient=true / opaque 可用；
 * - miniapp 标准 CAP：raw challenge/redeem（非统一信封）+ `X-Cap-Token` header 通过 CapGuard；
 * - 缺 CAP token 的登录 / OPAQUE 入口被 40116/40117 拒绝；带 token 后正常；
 * - miniapp OPAQUE 登录 username / 已验证邮箱 / 已验证手机号 + post-auth header CAP fallback；
 * - OPAQUE 口令状态端点对 miniapp 会话开放（签名请求）。
 */

interface AppUserFixture {
  userId: string
  userName: string
  email: string
  phone: string
  password: string
}

const SEED = randomUUID().slice(0, 8)
const PASSWORD = `Mini-Wasm-${SEED}#42`

function decodeJwt(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >
}

describe('小程序 WXWebAssembly 认证闭环（cap-wx CAP + OPAQUE）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let appName = ''
  let apiPrefix = ''
  let apiVersion: string | number = ''
  let opaqueCore: AuthOpaqueCoreService
  let identityShared: SysUserIdentitySharedService
  let userShared: SysUserSharedService
  let adminFixture: WalnutRootUserFixture | null = null
  let appUser: AppUserFixture | null = null
  let restoreSettings: (() => Promise<void>) | null = null
  const createdUserIds: string[] = []

  async function withoutCookies<T>(fn: () => Promise<T>): Promise<T> {
    const keys = [
      WalnutAdminConstCookieKeys.RT_JTI,
      WalnutAdminConstCookieKeys.CAPJS_TOKEN,
      WalnutAdminConstCookieKeys.DEVICE_ID,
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

  function rawHeaders(extra: Record<string, string> = {}): Record<string, string> {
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
    options: { capToken?: string | null; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = rawHeaders(options.headers)
    if (options.capToken !== null && options.capToken !== undefined && options.capToken !== '') {
      headers[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN] = options.capToken
    }
    return withoutCookies(async () => api.unsigned(method, api.apiPath(path), body, headers))
  }

  async function mintRawCapToken(): Promise<string> {
    const challengeRes = await miniappRequest('POST', '/security/cap/challenge')
    expect(challengeRes.status).toBe(200)
    const challengeBody = challengeRes.body as {
      challenge?: { c: number; s: number; d: number }
      token?: string
      code?: number
    }
    expect(challengeBody.code).toBeUndefined() // raw cap.js body（非统一信封）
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

  async function createAppUser(): Promise<AppUserFixture> {
    const suffix = randomUUID().slice(0, 8)
    const userName = `mini-opaque-${SEED}-${suffix}`
    const email = `mini-opaque-${SEED}-${suffix}@example.com`
    const phone = `139${String(Math.floor(Math.random() * 1_000_000_00)).padStart(8, '0')}`
    const user = await userShared.createForAuthUser({ userName }, api.pgDataSource.manager, 'app')
    createdUserIds.push(user.id)

    await identityShared.createIdentity(user.id, 'emailAddress', 'login', email)
    await identityShared.createIdentity(user.id, 'phoneNumber', 'login', phone)
    await api.pgDataSource.query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type IN ('emailAddress', 'phoneNumber') AND purpose = 'login'`,
      [user.id],
    )

    const start = opaque.client.startRegistration({ password: PASSWORD })
    const registrationResponse = await opaqueCore.startRegister(userName, start.registrationRequest)
    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState: start.clientRegistrationState,
      registrationResponse,
      password: PASSWORD,
      identifiers: { client: userName, server: appName },
    })
    await opaqueCore.finishRegister(user.id, registrationRecord, api.pgDataSource.manager)

    return { userId: user.id, userName, email, phone, password: PASSWORD }
  }

  async function opaqueLoginMiniapp(
    identifier: string,
    password: string,
    capToken: string,
  ): Promise<{
    accessToken: string
    sessionKey: string
    refreshToken?: string
    clientType?: string
  }> {
    const start = opaque.client.startLogin({ password })
    const startRes = await miniappRequest(
      'POST',
      '/auth/opaque/login/start',
      { identifier, start: start.startLoginRequest },
      { capToken },
    )
    expectOk(startRes, `miniapp opaque start (${identifier})`)
    const startData = bodyOf<{ start: string; identifier: string }>(startRes).data

    const finish = opaque.client.finishLogin({
      clientLoginState: start.clientLoginState,
      loginResponse: startData.start,
      password,
      identifiers: { client: startData.identifier, server: appName },
    })
    if (finish === undefined || finish === null) throw new Error('opaque client finishLogin failed')

    const finishRes = await miniappRequest(
      'POST',
      '/auth/opaque/login/finish',
      { userName: startData.identifier, finish: finish.finishLoginRequest },
      { capToken },
    )
    expectOk(finishRes, `miniapp opaque finish (${identifier})`)
    return bodyOf<{
      accessToken: string
      sessionKey: string
      refreshToken?: string
      clientType?: string
    }>(finishRes).data
  }

  async function miniappSignedRequest(
    method: 'GET' | 'POST',
    path: string,
    auth: { accessToken: string; sessionKey: string },
    capToken: string,
    body?: unknown,
  ) {
    const headers = await miniappV3Headers(method, path, auth.accessToken, body)
    return miniappRequest(method, path, body, {
      capToken,
      headers: {
        authorization: `Bearer ${auth.accessToken}`,
        ...headers,
      },
    })
  }

  /** 每个 AT 的 sk1 登记结果（null = 登记被拒 → 退回设备 pk1 的 v3-pre 头）。 */
  const sessionKeyRegs = new Map<string, TestSessionKeyRegistration | null>()

  async function registrationFor(accessToken: string): Promise<TestSessionKeyRegistration | null> {
    if (sessionKeyRegs.has(accessToken)) return sessionKeyRegs.get(accessToken) ?? null
    const reg = await api.ensureTestSessionKey(accessToken)
    sessionKeyRegs.set(accessToken, reg)
    return reg
  }

  /**
   * Sign v3 请求头（v3-only）：已登记 sk1 → v3（canonical 含 sid）；登记被拒 → 设备 pk1 的
   * v3-pre（canonical 含 deviceId）。UA 固定 MINIAPP_SIGN_UA。
   */
  async function miniappV3Headers(
    method: 'GET' | 'POST',
    path: string,
    accessToken: string,
    body?: unknown,
    options: { timestamp?: number; nonce?: string } = {},
  ): Promise<Record<string, string>> {
    const reg = await registrationFor(accessToken)
    return buildSignV3TestHeaders({
      method,
      url: api.apiPath(path),
      ...(body === undefined ? {} : { body }),
      ...(reg === null
        ? { key: api.getTestPreAuthKey(), deviceId: api.deviceId }
        : { key: reg.key, sid: reg.sid }),
      ...(options.timestamp === undefined ? {} : { timestamp: options.timestamp }),
      ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
      ua: MINIAPP_SIGN_UA,
      apiPrefix,
      apiVersion,
    }).headers
  }

  beforeAll(async () => {
    await opaque.ready
    app = await createApiApp()
    const configService = app.get(ConfigService)
    apiPrefix = configService.get<string>('app.api.prefix')!
    apiVersion = configService.get<string>('app.api.version')!
    api = await WalnutApiClient.create(app)
    opaqueCore = app.get(AuthOpaqueCoreService)
    identityShared = app.get(SysUserIdentitySharedService)
    userShared = app.get(SysUserSharedService)
    appName = app.get(ConfigService).get<string>('app.name')!

    adminFixture = await registerRootUserFixture(app, api.pgDataSource, `mini-wasm-${SEED}`)
    appUser = await createAppUser()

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
  })

  afterAll(async () => {
    if (restoreSettings !== null) await restoreSettings()
    if (api !== undefined) {
      for (const userId of createdUserIds) {
        await api.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [userId])
        await api.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [userId])
        await api.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
        await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [userId])
      }
      if (adminFixture !== null) {
        await api.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
          adminFixture.userId,
        ])
        await cleanupRootUserFixture(api.pgDataSource, adminFixture)
      }
      await api.pgDataSource.query('DELETE FROM sys_log_auth WHERE device_id = $1', [api.deviceId])
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(
        SEED,
        api.deviceId,
        ...createdUserIds,
        ...(appUser ? [appUser.email, appUser.phone] : []),
      )
      await app.close()
    }
  })

  it('capabilities：miniapp 返回 capSolver=cap-wx / opaqueClient=true / channels.opaque.enabled', async () => {
    const res = await miniappRequest('GET', '/auth/capabilities', undefined, { capToken: null })
    expectOk(res, 'miniapp capabilities')
    const data = bodyOf<{
      carrier: { capSolver: string | null; opaqueClient: boolean; clientType: string }
      channels: { opaque: { enabled: boolean } }
    }>(res).data
    expect(data.carrier).toMatchObject({
      clientType: 'miniapp',
      capSolver: 'cap-wx',
      opaqueClient: true,
    })
    expect(data.channels.opaque.enabled).toBe(true)
  })

  it('标准 CAP：raw challenge/redeem + X-Cap-Token 通过；缺 token 被 CAP guard 拒绝', async () => {
    const capToken = await mintRawCapToken()

    // 无 CAP token：OTP send（miniapp 标准 CAP 生效）被 40116/40117 拒
    const denied = await miniappRequest(
      'POST',
      '/auth/otp/send',
      { type: 'email', identifier: `mini-cap-${SEED}@example.com` },
      { capToken: null },
    )
    expect([
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_BOT_VERIFY_FAILED,
    ]).toContain(bodyOf(denied).code)

    // 带刚 redeem 的 X-Cap-Token：通过 CAP guard（OTP send 200 true）
    const allowed = await miniappRequest(
      'POST',
      '/auth/otp/send',
      { type: 'email', identifier: `mini-cap-${SEED}@example.com` },
      { capToken },
    )
    expectOk(allowed, 'miniapp otp send with X-Cap-Token')
    expect(bodyOf<boolean>(allowed).data).toBe(true)
  })

  it('OPAQUE 登录：miniapp 缺 CAP token 被拒；带 token 可 userName / email / phone 登录', async () => {
    const capToken = await mintRawCapToken()

    const noCapStart = opaque.client.startLogin({ password: appUser!.password })
    const denied = await miniappRequest(
      'POST',
      '/auth/opaque/login/start',
      { identifier: appUser!.userName, start: noCapStart.startLoginRequest },
      { capToken: null },
    )
    expect([
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
    ]).toContain(bodyOf(denied).code)

    // app 账号：username / email / phone 三种标识均可登录，响应带 body refreshToken（miniapp 原生通道）
    for (const identifier of [appUser!.userName, appUser!.email, appUser!.phone]) {
      const data = await opaqueLoginMiniapp(identifier, appUser!.password, capToken)
      expect(data.clientType).toBe(ClientType.MINIAPP)
      expect(typeof data.refreshToken).toBe('string')
      const claims = decodeJwt(data.accessToken)
      expect(claims.realm).toBe('app')
      expect(claims.ct).toBe(ClientType.MINIAPP)
    }

    // admin 账号（userName）走 miniapp OPAQUE 登录 → admin AT（MFA 由后续 guard 处理）
    const adminData = await opaqueLoginMiniapp(
      adminFixture!.userName,
      adminFixture!.password,
      capToken,
    )
    expect(adminData.clientType).toBe(ClientType.MINIAPP)
    expect(decodeJwt(adminData.accessToken).realm).toBe('admin')
  })

  it('post-auth CAP header fallback + OPAQUE 自服务状态对 miniapp 开放（签名请求）', async () => {
    const capToken = await mintRawCapToken()
    const login = await opaqueLoginMiniapp(appUser!.userName, appUser!.password, capToken)
    // app 账号没有 MFA 要求；登录响应给 AT + sessionKey，签名材料走设备 RSA 握手（api 已持有）
    const auth = {
      accessToken: login.accessToken,
      sessionKey: login.sessionKey,
    }

    // 带 X-Cap-Token 的 miniapp 签名请求：AT ct=miniapp → post-auth CAP header fallback 通过
    const permissions = await miniappSignedRequest('GET', '/auth/permissions', auth, capToken)
    expectOk(permissions, 'miniapp signed /auth/permissions with CAP header')

    const status = await miniappSignedRequest('GET', '/auth/opaque/user/status', auth, capToken)
    expectOk(status, 'miniapp opaque user status')
    expect(bodyOf<{ usable: boolean; resetRequired: boolean }>(status).data).toMatchObject({
      usable: true,
      resetRequired: false,
    })

    // 去掉 CAP token：post-auth CAP 仍要求标准 CAP（40116/40117），不因 header fallback 放行
    const noCapHeaders = await miniappV3Headers('GET', '/auth/permissions', login.accessToken)
    const noCap = await withoutCookies(async () =>
      api.unsigned('GET', api.apiPath('/auth/permissions'), undefined, {
        ...rawHeaders(),
        authorization: `Bearer ${login.accessToken}`,
        ...noCapHeaders,
      }),
    )
    expect([
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
    ]).toContain(bodyOf(noCap).code)
  })
})
