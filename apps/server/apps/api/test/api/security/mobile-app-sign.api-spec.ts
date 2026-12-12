import type { NestExpressApplication } from '@nestjs/platform-express'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import * as process from 'node:process'
import { AppTechCacheVerifyCodeService, AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { ClientType } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { ADMIN_MOBILE_SIGN_UA, buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCacheKey } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import { createApiApp } from '../helpers/create-api-app'
import { generateNonce } from '../helpers/sign-handshake'

/**
 * M1：C 端 APP（`x-client-type: mobile-app` / `ct=mobile-app`）的 native 签名通道。
 *
 * 与 miniapp 共用同一通道（`MINIAPP_SIGN_UA` + `MiniAppSignService`），因此真实链路是：
 * 无 cookie OTP 登录（app realm）→ `/security/sign/miniapp/key` 取 per-session signKey →
 * native HMAC 访问受保护端点。反例：用 admin-mobile 的 UA 签名必须 40122（通道 UA 不串用）。
 *
 * 显式打开 `AUTH_ADMISSION_OBLIGATIONS=policy`：OTP 登录入口的 `@NativePreAuth` 免签只在
 * policy 模式生效（与 otp.app-realm.api-spec 同口径）。
 */
describe('mobile-app native 签名通道（M1：与 miniapp 共用 UA / signKey）', () => {
  const EMAIL_SETTING_KEY = 'app.auth.email'
  let app: NestExpressApplication
  let client: WalnutApiClient
  let verifyCodeService: AppTechCacheVerifyCodeService
  let redis: ReturnType<AppTechRedisService['getClient']>
  let restoreSettings: (() => Promise<void>) | null = null

  const seed8 = randomUUID().slice(0, 8)
  const email = `mobile-app-sign-${seed8}@example.com`
  const createdUserIds: string[] = []
  let session: {
    accessToken: string
    refreshToken: string
    sessionKey: string
    sid: string
  } | null = null
  let signKey: { signKey: string; signKeyId: string } | null = null

  const previousObligations = process.env.AUTH_ADMISSION_OBLIGATIONS

  function emailSetting(): string {
    return JSON.stringify({
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 50,
      sendTtl: 600,
      newUserSignup: 1,
      dailyLimit: 0,
    })
  }

  function decodeAccessToken(token: string): {
    realm?: string
    ct?: string
    userId?: string
    sid?: string
  } {
    return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
      realm?: string
      ct?: string
      userId?: string
      sid?: string
    }
  }

  /** OTP 滥用键里的标识摘要（sha256 前 16 位，与服务实现同口径；只用于清理） */
  function abuseDigestOf(canonicalIdentifier: string): string {
    return createHash('sha256').update(canonicalIdentifier, 'utf8').digest('hex').slice(0, 16)
  }

  /**
   * 无 cookie 的 mobile-app 请求：临时清空 cookie jar（DEVICE_ID / CAPJS_TOKEN /
   * SIGN_TICKET / RT_JTI），只保留调用方显式给的头；响应再签发的 cookie 在本次调用
   * 结束后还原 —— 断言链路里不出现任何 Cookie 头。
   */
  async function withoutCookies<T>(fn: () => Promise<T>): Promise<T> {
    const keys = [
      WalnutAdminConstCookieKeys.RT_JTI,
      WalnutAdminConstCookieKeys.CAPJS_TOKEN,
      WalnutAdminConstCookieKeys.DEVICE_ID,
      WalnutAdminConstCookieKeys.SIGN_TICKET,
    ]
    const snapshot = keys.map((key) => [key, client.getCookie(key)] as const)

    for (const key of keys) {
      client.dropCookie(key)
    }

    try {
      return await fn()
    } finally {
      for (const [key, value] of snapshot) {
        if (value !== undefined) {
          client.setCookie(key, value)
        }
      }
    }
  }

  async function mobileRequest(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): ReturnType<WalnutApiClient['unsigned']> {
    return withoutCookies(async () =>
      client.unsigned(method, client.apiPath(path), body, {
        'x-client-type': ClientType.MOBILE_APP,
        'x-device-id': client.deviceId,
        ...headers,
      }),
    )
  }

  beforeAll(async () => {
    process.env.AUTH_ADMISSION_OBLIGATIONS = 'policy'

    app = await createApiApp()
    client = await WalnutApiClient.create(app)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)
    redis = app.get(AppTechRedisService).getClient()
    restoreSettings = await overrideAppSettings(app, { [EMAIL_SETTING_KEY]: emailSetting() })
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (app !== undefined) {
      for (const userId of createdUserIds) {
        await client.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [
          userId,
        ])
        await client.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
          userId,
        ])
        await client.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
        await client.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [userId])
      }

      const digest = abuseDigestOf(email)
      const day = new Date().toISOString().slice(0, 10)
      await redis.del(
        [
          `AUTH:OTP:COOLDOWN:email:${digest}`,
          `AUTH:OTP:SEND:ID:email:${digest}`,
          `AUTH:OTP:SEND:IDD:email:${digest}`,
          `AUTH:OTP:VERIFY_FAIL:email:${digest}`,
          `AUTH:OTP:BUDGET:email:${day}`,
        ].map((key) => walnutCacheKey(key)),
      )

      await verifyCodeService.delVerifyCodeForVisitorCache(email)
      await client.cleanupWalnutCacheKeys(seed8, client.deviceId, email)
      await client.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [
        client.deviceId,
      ])

      await app.close()
    }

    if (previousObligations === undefined) {
      delete process.env.AUTH_ADMISSION_OBLIGATIONS
    } else {
      process.env.AUTH_ADMISSION_OBLIGATIONS = previousObligations
    }
  })

  it('无 cookie OTP 登录：AT 的 ct/realm 是 mobile-app/app，RT 回 body', async () => {
    const send = await mobileRequest('POST', '/auth/otp/send', {
      type: 'email',
      identifier: email,
    })
    expectOk(send, 'mobile-app otp send')

    const code = String(await verifyCodeService.getVerifyCodeForVisitorCache(email))
    expect(code).toMatch(/^\d{6}$/)

    const verify = await mobileRequest('POST', '/auth/otp/verify', {
      type: 'email',
      identifier: email,
      verifyCode: code,
    })
    expectOk(verify, 'mobile-app otp verify')

    const data = bodyOf<{
      accessToken: string
      sessionKey: string
      refreshToken?: string
      clientType?: string
    }>(verify).data
    expect(data.clientType).toBe(ClientType.MOBILE_APP)
    expect(typeof data.accessToken).toBe('string')
    expect(typeof data.sessionKey).toBe('string')
    expect(typeof data.refreshToken).toBe('string')

    const claims = decodeAccessToken(data.accessToken)
    expect(claims.realm).toBe('app')
    expect(claims.ct).toBe(ClientType.MOBILE_APP)
    expect(typeof claims.userId).toBe('string')
    expect(typeof claims.sid).toBe('string')
    createdUserIds.push(claims.userId!)

    session = {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken!,
      sessionKey: data.sessionKey,
      sid: claims.sid!,
    }
  })

  it('mobile-app AT 可取 per-session signKey（与 miniapp 共用签发端点）', async () => {
    expect(session, '上一个用例必须已完成 mobile-app 登录').not.toBeNull()

    const res = await mobileRequest('POST', '/security/sign/miniapp/key', undefined, {
      authorization: `Bearer ${session!.accessToken}`,
    })
    expectOk(res, 'mobile-app signKey issue')

    const data = bodyOf<{ signKey: string; signKeyId: string }>(res).data
    expect(typeof data.signKey).toBe('string')
    expect(typeof data.signKeyId).toBe('string')
    signKey = data
  })

  it('mobile-app + miniapp UA + x-sign-mode=native → 受保护端点 20000', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()
    expect(signKey, 'signKey 用例必须先通过').not.toBeNull()

    const timestamp = Date.now()
    const nonce = generateNonce()
    const raw = buildSignRaw({
      method: 'GET',
      path: '/auth/permissions',
      timestamp,
      nonce,
      ua: MINIAPP_SIGN_UA,
    })
    const sign = createHmac('sha256', signKey!.signKey).update(raw, 'utf8').digest('hex')

    const res = await mobileRequest('GET', '/auth/permissions', undefined, {
      authorization: `Bearer ${session!.accessToken}`,
      'x-sign-mode': 'native',
      'x-sign-key-id': signKey!.signKeyId,
      'x-sign': sign,
      'x-nonce': nonce,
      'x-timestamp': String(timestamp),
    })

    expectOk(res, 'mobile-app native signed GET /auth/permissions')
  })

  it('mobile-app 用 admin-mobile 的 UA 签名 → 40122（通道 UA 不串用）', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()
    expect(signKey, 'signKey 用例必须先通过').not.toBeNull()

    const timestamp = Date.now()
    const nonce = generateNonce()
    const raw = buildSignRaw({
      method: 'GET',
      path: '/auth/permissions',
      timestamp,
      nonce,
      ua: ADMIN_MOBILE_SIGN_UA,
    })
    const sign = createHmac('sha256', signKey!.signKey).update(raw, 'utf8').digest('hex')

    const res = await mobileRequest('GET', '/auth/permissions', undefined, {
      authorization: `Bearer ${session!.accessToken}`,
      'x-sign-mode': 'native',
      'x-sign-key-id': signKey!.signKeyId,
      'x-sign': sign,
      'x-nonce': nonce,
      'x-timestamp': String(timestamp),
    })

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
  })
})
