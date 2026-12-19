import type { NestExpressApplication } from '@nestjs/platform-express'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import {
  AppTechCacheLockService,
  AppTechCacheVerifyCodeService,
  AppTechRedisService,
} from '@walnut-server/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { ClientType, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCacheKey } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import { createApiApp } from '../helpers/create-api-app'
import { clearOtpSendQuota } from '../helpers/otp-abuse'
import { generateNonce } from '../helpers/sign-handshake'

/**
 * M1：C 端 APP（`x-client-type: mobile-app` / `ct=mobile-app`）的 native 签名通道。
 *
 * 与 miniapp 共用同一通道（`MINIAPP_SIGN_UA` + `MiniAppSignService`），因此真实链路是：
 * 无 cookie OTP 登录（app realm）→ `/security/sign/miniapp/key` 取 per-session signKey →
 * native HMAC 访问受保护端点。反例：用未知通道 UA 签名必须 40122（通道 UA 不串用）。
 *
 * OTP 登录入口的 `@NativePreAuth` 免签由 policy 唯一裁决（K6 起无模式开关）。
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
        // ADR 0044：无 cookie jar 的 mobile-app 走 X-Cap-Token 回落（标准 cap.js）
        [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: client.capToken,
        ...headers,
      }),
    )
  }

  /**
   * 已登录 mobile-app 的 native 签名头（GET /auth/permissions，无 cookie）。
   * 默认新格式最小三头：`X-Sign: v1.<kid>.<hmac>` / `X-Nonce` / `X-Timestamp`；
   * 传 `sign` 可覆盖 X-Sign（畸形 / 冲突用例），`extra` 追加旧头（兼容窗口用例）。
   */
  function nativeSignHeaders(
    sign?: string,
    extra: Record<string, string> = {},
  ): Record<string, string> {
    const timestamp = Date.now()
    const nonce = generateNonce()
    const raw = buildSignRaw({
      method: 'GET',
      path: '/auth/permissions',
      timestamp,
      nonce,
      ua: MINIAPP_SIGN_UA,
    })
    const hmac = createHmac('sha256', signKey!.signKey).update(raw, 'utf8').digest('hex')

    return {
      authorization: `Bearer ${session!.accessToken}`,
      'x-sign': sign ?? `v1.${signKey!.signKeyId}.${hmac}`,
      'x-nonce': nonce,
      'x-timestamp': String(timestamp),
      ...extra,
    }
  }

  /** 已登录 mobile-app 的 native 签名 GET /auth/permissions（无 cookie，仅 header） */
  async function signedPermissions(): ReturnType<WalnutApiClient['unsigned']> {
    return mobileRequest('GET', '/auth/permissions', undefined, nativeSignHeaders())
  }

  beforeAll(async () => {
    app = await createApiApp()
    client = await WalnutApiClient.create(app)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)
    redis = app.get(AppTechRedisService).getClient()
    restoreSettings = await overrideAppSettings(app, { [EMAIL_SETTING_KEY]: emailSetting() })
  })

  // 共享 supertest 源 IP：首个用例的 OTP send 可能被前面 spec 累积的 IP 配额挡成 42901，
  // 逐用例清掉 IP / 设备维度（本文件不测 IP 限流，不会掩盖被测断言）。
  beforeEach(async () => {
    await clearOtpSendQuota(app)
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
      await clearOtpSendQuota(app)
      await client.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [
        client.deviceId,
      ])

      await app.close()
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

  it('mobile-app（已认证 / 匿名）调 Web/Desktop-only RSA 端点 → 40122，不被 native 通道接受', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()

    const probes: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = [
      {
        method: 'POST',
        path: '/security/sign/initial',
        body: {
          rsaPubKey: '-----BEGIN PUBLIC KEY-----\nAA==\n-----END PUBLIC KEY-----',
          force: false,
        },
      },
      { method: 'POST', path: '/security/sign/aes-key' },
      { method: 'GET', path: '/security/rsa/public-key' },
    ]

    for (const probe of probes) {
      const authed = await mobileRequest(probe.method, probe.path, probe.body, {
        authorization: `Bearer ${session!.accessToken}`,
      })
      expect(bodyOf(authed).code, `authed ${probe.method} ${probe.path}`).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      )

      // 匿名无 AT 也按声明的 x-client-type 收窄（非 AuthFlow Public 仍吃 @RequireClientType）。
      const anonymous = await mobileRequest(probe.method, probe.path, probe.body)
      expect(bodyOf(anonymous).code, `anon ${probe.method} ${probe.path}`).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      )
    }
  })

  it('v1 最小三头（无 X-Sign-Mode / 无 X-Sign-Key-Id）→ 受保护端点 20000', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()
    expect(signKey, 'signKey 用例必须先通过').not.toBeNull()

    const res = await mobileRequest('GET', '/auth/permissions', undefined, nativeSignHeaders())

    expectOk(res, 'mobile-app v1 minimal headers GET /auth/permissions')
  })

  it('v1 信封 + 同时带一致的旧 X-Sign-Key-Id → 20000（双发窗口）', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()
    expect(signKey, 'signKey 用例必须先通过').not.toBeNull()

    const res = await mobileRequest(
      'GET',
      '/auth/permissions',
      undefined,
      nativeSignHeaders(undefined, { 'x-sign-key-id': signKey!.signKeyId }),
    )

    expectOk(res, 'mobile-app v1 + matching legacy X-Sign-Key-Id')
  })

  it('v1 信封 + 旧 X-Sign-Key-Id 不一致 → 40112（fail-closed）', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()
    expect(signKey, 'signKey 用例必须先通过').not.toBeNull()

    const res = await mobileRequest(
      'GET',
      '/auth/permissions',
      undefined,
      nativeSignHeaders(undefined, { 'x-sign-key-id': 'another-key-id' }),
    )

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
  })

  it('v1 畸形信封（缺 kid / kid 多段 / hmac 非 hex / 缺 hmac 段）→ 40112', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()
    expect(signKey, 'signKey 用例必须先通过').not.toBeNull()

    const kid = signKey!.signKeyId
    for (const sign of [
      `v1..${'a'.repeat(64)}`,
      `v1.bad.kid.${'a'.repeat(64)}`,
      `v1.${kid}.nothex`,
      `v1.${kid}`,
    ]) {
      const res = await mobileRequest(
        'GET',
        '/auth/permissions',
        undefined,
        nativeSignHeaders(sign),
      )

      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
    }
  })

  it('X-Sign-Mode 非法非空值 → 40112（即使 v1 信封有效）', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()
    expect(signKey, 'signKey 用例必须先通过').not.toBeNull()

    const res = await mobileRequest(
      'GET',
      '/auth/permissions',
      undefined,
      nativeSignHeaders(undefined, { 'x-sign-mode': 'browser' }),
    )

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
  })

  it('旧格式（X-Sign-Mode: native + X-Sign-Key-Id + 裸 hex）仍通过 → 20000（兼容窗口）', async () => {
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

  it('mobile-app 用未知通道 UA 签名 → 40122（通道 UA 不串用）', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()
    expect(signKey, 'signKey 用例必须先通过').not.toBeNull()

    const timestamp = Date.now()
    const nonce = generateNonce()
    const raw = buildSignRaw({
      method: 'GET',
      path: '/auth/permissions',
      timestamp,
      nonce,
      ua: 'walnut-legacy-native',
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

  it('mobile-app 锁定设备：x-device-id 命中 Lock guard → 40118；解锁后恢复 20000', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()
    expect(signKey, 'signKey 用例必须先通过').not.toBeNull()
    const userId = createdUserIds[0]
    expect(typeof userId).toBe('string')

    await client.pgDataSource.query(
      'UPDATE sys_user_device SET locked = true WHERE user_id = $1 AND device_id = $2',
      [userId, client.deviceId],
    )
    // 直接改 DB 绕过了 lock 端点的同步缓存写：先清掉前序请求回填的 false 快照
    const lockCache = app.get(AppTechCacheLockService)
    await lockCache.clearUserLockCache(userId!)

    try {
      const lockedRows = await client.pgDataSource.query<Array<{ locked: boolean }>>(
        'SELECT locked FROM sys_user_device WHERE user_id = $1 AND device_id = $2',
        [userId, client.deviceId],
      )
      expect(lockedRows).toHaveLength(1)
      expect(lockedRows[0]?.locked).toBe(true)

      const locked = await signedPermissions()
      expect(bodyOf(locked).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_LOCKED)
    } finally {
      await client.pgDataSource.query(
        'UPDATE sys_user_device SET locked = false WHERE user_id = $1 AND device_id = $2',
        [userId, client.deviceId],
      )
      await lockCache.clearUserLockCache(userId!)
    }

    const restored = await signedPermissions()
    expectOk(restored, 'mobile-app native after unlock')
  })
})
