import type { NestExpressApplication } from '@nestjs/platform-express'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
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
import {
  buildSignV2TestHeaders,
  decryptAesKeyEnvelope,
  decryptSignInitialChallenge,
  generateClientRsaKeyPair,
  generateNonce,
  WALNUT_TEST_USER_AGENT,
} from '../helpers/sign-handshake'

/**
 * Round6（A+B）：mobile-app 四端统一 browser-only 签名通道（真实 HTTP 全链）。
 * 覆盖：① @NativePreAuth 登录前免签 → 登录给 AT+sessionKey；② sign/RSA 端点四端开放，native 用
 * AT 绑定的 x-device-id（匿名/错配/无 AT 拒绝）；③ 旧 signKey 全部 40112、miniapp/key 退役 40122；
 * ④ native 同一 v2 通道：X-Sign-Version:2 + v2.<kid>.<hmac>、固定 MINIAPP_SIGN_UA、无 signTicket、双因子；
 * ⑤ 登录后完整 PoP 握手 + /aes-key 响应信封（EncryptResponse 按 header deviceId 取公钥）；
 * ⑥ AT 错配 JWT / Lock 等既有 guard 不回归。
 */

describe('mobile-app browser-only 签名通道（Round6：四端统一 A/B）', () => {
  const EMAIL_SETTING_KEY = 'app.auth.email'
  let app: NestExpressApplication
  let client: WalnutApiClient
  let verifyCodeService: AppTechCacheVerifyCodeService
  let redis: ReturnType<AppTechRedisService['getClient']>
  let restoreSettings: (() => Promise<void>) | null = null

  const seed8 = randomUUID().slice(0, 8)
  const email = `mobile-app-sign-${seed8}@example.com`
  const createdUserIds: string[] = []
  const extraDeviceIds: string[] = []
  let session: {
    accessToken: string
    refreshToken: string
    sessionKey: string
    sid: string
    userId: string
  } | null = null
  /** 当前设备有效的 aesKey（初始来自 admin 客户端握手；native 重新 PoP 换钥后更新） */
  let activeAesKey = ''
  /** API 前缀 / 版本（v2 canonical 剥前缀需要） */
  let apiPrefix = ''
  let apiVersion: string | number = ''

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

  /** 只带显式头的最小无 cookie 请求（CAP token 走 X-Cap-Token 回落，ADR 0044） */
  async function rawMobileRequest(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): ReturnType<WalnutApiClient['unsigned']> {
    return withoutCookies(async () =>
      client.unsigned(method, client.apiPath(path), body, {
        [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: client.capToken,
        ...headers,
      }),
    )
  }

  /** mobile-app 标准请求：x-client-type + x-device-id header（无 cookie），CAP 走 header */
  async function mobileRequest(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): ReturnType<WalnutApiClient['unsigned']> {
    return rawMobileRequest(method, path, body, {
      'x-client-type': ClientType.MOBILE_APP,
      'x-device-id': client.deviceId,
      ...headers,
    })
  }

  /**
   * Sign v2 签名头（与 SignGuard 同 canonical / HKDF 口径；默认 required 后 v1 已 sunset）：
   * `X-Sign-Version:2` + `X-Sign: v2.<kid>.<hmac>` + `X-Nonce`/`X-Timestamp`；canonical UA 固定
   * `MINIAPP_SIGN_UA`；已登录取 sessionKey 双因子，未登录走匿名单因子。
   */
  function signedHeaders(options: {
    method: 'GET' | 'POST'
    path: string
    body?: unknown
    sessionKey?: string
    aesKey?: string
    ua?: string
    timestamp?: number
    nonce?: string
    deviceId?: string
    includeAuth?: boolean
    extra?: Record<string, string>
  }): Record<string, string> {
    const aesKey = options.aesKey ?? activeAesKey
    const signed = buildSignV2TestHeaders({
      method: options.method,
      url: client.apiPath(options.path),
      ...(options.body === undefined ? {} : { body: options.body }),
      sessionKey: options.sessionKey ?? null,
      aesKey,
      ua: options.ua ?? MINIAPP_SIGN_UA,
      ...(options.timestamp === undefined ? {} : { timestamp: options.timestamp }),
      ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
      apiPrefix,
      apiVersion,
    })
    const signedHeaders = signed.headers

    return {
      ...(options.includeAuth === false ? {} : { authorization: `Bearer ${session!.accessToken}` }),
      'x-device-id': options.deviceId ?? client.deviceId,
      'x-sign-version': signedHeaders['X-Sign-Version']!,
      'x-sign': signedHeaders['X-Sign']!,
      'x-timestamp': signedHeaders['X-Timestamp']!,
      'x-nonce': signedHeaders['X-Nonce']!,
      ...(options.extra ?? {}),
    }
  }

  /** 已登录 mobile-app 的 browser-style 签名 GET /auth/permissions */
  async function signedPermissions(
    options: Partial<Parameters<typeof signedHeaders>[0]> = {},
  ): ReturnType<WalnutApiClient['unsigned']> {
    return mobileRequest(
      'GET',
      '/auth/permissions',
      undefined,
      signedHeaders({
        method: 'GET',
        path: '/auth/permissions',
        sessionKey: session!.sessionKey,
        ...options,
      }),
    )
  }

  beforeAll(async () => {
    app = await createApiApp()
    const configService = app.get(ConfigService)
    apiPrefix = configService.get<string>('app.api.prefix')!
    apiVersion = configService.get<string>('app.api.version')!
    client = await WalnutApiClient.create(app)
    activeAesKey = client.handshakeAesKey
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
      for (const deviceId of [client.deviceId, ...extraDeviceIds]) {
        await client.cleanupWalnutCacheKeys(deviceId)
        await client.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
      }

      await app.close()
    }
  })

  it('无 cookie OTP 登录（@NativePreAuth 免签）：AT 的 ct/realm 是 mobile-app/app，响应给 sessionKey + refreshToken', async () => {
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
      userId: claims.userId!,
    }
  })

  it('四端开放：/security/rsa/public-key 四端可取；sign 端点匿名 header-only / 无 AT / header 错配 → 40605', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()

    const anonKey = await mobileRequest('GET', '/security/rsa/public-key')
    expectOk(anonKey, 'anonymous mobile-app rsa public-key (DeviceGuard header)')

    const authedKey = await mobileRequest('GET', '/security/rsa/public-key', undefined, {
      authorization: `Bearer ${session!.accessToken}`,
    })
    expectOk(authedKey, 'authenticated mobile-app rsa public-key')

    const probeKey = generateClientRsaKeyPair()
    const probes: Array<{
      path: string
      body?: unknown
    }> = [
      {
        path: '/security/sign/challenge',
        body: { rsaPubKey: probeKey.publicKeyPem, force: false },
      },
      {
        path: '/security/sign/initial',
        body: { rsaPubKey: probeKey.publicKeyPem, force: false },
      },
      { path: '/security/sign/aes-key' },
    ]
    const mismatchedDeviceId = `d1_${'f'.repeat(32)}`

    for (const probe of probes) {
      // 匿名（无 AT）+ 仅 x-device-id header：不做匿名 header-only 放行
      const anonymous = await mobileRequest('POST', probe.path, probe.body)
      expect(bodyOf(anonymous).code, `anon ${probe.path}`).toBe(
        WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
      )

      // 有 AT 但 x-device-id 与 AT 绑定设备不一致 → 40605
      const mismatched = await mobileRequest('POST', probe.path, probe.body, {
        authorization: `Bearer ${session!.accessToken}`,
        'x-device-id': mismatchedDeviceId,
      })
      expect(bodyOf(mismatched).code, `mismatch ${probe.path}`).toBe(
        WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
      )

      // 有 AT 但缺 x-device-id header：Risk guard 无设备可评估（sign 端点 Risk fail-close）
      // → 40667，先于控制器的 40605；同样是拒绝且不泄露 AT 有效性。
      const missingHeader = await rawMobileRequest('POST', probe.path, probe.body, {
        'x-client-type': ClientType.MOBILE_APP,
        authorization: `Bearer ${session!.accessToken}`,
      })
      expect(bodyOf(missingHeader).code, `missing header ${probe.path}`).toBe(
        WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_RISK_UNAVAILABLE,
      )
    }
  })

  it('旧 native signKey 彻底删除：/security/sign/miniapp/key → 40400（路由不存在）；v1 信封 / X-Sign-Key-Id / X-Sign-Mode → 40112', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()

    const retired = await mobileRequest('POST', '/security/sign/miniapp/key', undefined, {
      authorization: `Bearer ${session!.accessToken}`,
    })
    // 路由 / controller 已删除（不再是 40122 的保留端点）：全局异常壳 → 40400（NOT_FOUND）。
    expect(bodyOf(retired).code, 'removed native signKey endpoint').toBe(
      WalnutAdminConstAppResponseCode.NOT_FOUND,
    )

    // 旧 v1 信封：v1.<kid>.<hmac>（HMAC 用旧 signKey 口径的任意 key；服务端应在格式闸拒绝）
    const timestamp = Date.now()
    const nonce = generateNonce()
    const raw = buildSignRaw({
      method: 'GET',
      path: '/auth/permissions',
      timestamp,
      nonce,
      ua: MINIAPP_SIGN_UA,
    })
    const oldHmac = createHmac('sha256', '0'.repeat(64)).update(raw, 'utf8').digest('hex')

    const v1 = await mobileRequest('GET', '/auth/permissions', undefined, {
      authorization: `Bearer ${session!.accessToken}`,
      'x-sign': `v1.${'a'.repeat(32)}.${oldHmac}`,
      'x-timestamp': String(timestamp),
      'x-nonce': nonce,
    })
    expect(bodyOf(v1).code, 'legacy v1 X-Sign').toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )

    // 旧五头：裸 hex + X-Sign-Key-Id（+ X-Sign-Mode）
    const legacy = await mobileRequest('GET', '/auth/permissions', undefined, {
      authorization: `Bearer ${session!.accessToken}`,
      'x-sign': oldHmac,
      'x-sign-key-id': 'native-key-id',
      'x-sign-mode': 'native',
      'x-timestamp': String(timestamp),
      'x-nonce': nonce,
    })
    expect(bodyOf(legacy).code, 'legacy bare hex + X-Sign-Key-Id').toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )

    // 合法 browser-style 签名 + 任一旧头 → 仍 40112（旧头是显式退役标记，不能混用）
    const valid = signedHeaders({
      method: 'GET',
      path: '/auth/permissions',
      sessionKey: session!.sessionKey,
    })
    const legacyMarkers: Array<Record<string, string>> = [
      { 'x-sign-key-id': 'old-key-id' },
      { 'x-sign-mode': 'native' },
    ]
    for (const extra of legacyMarkers) {
      const mixed = await mobileRequest('GET', '/auth/permissions', undefined, {
        ...valid,
        ...extra,
      })
      expect(bodyOf(mixed).code, `valid sign + ${Object.keys(extra)[0]}`).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
      )
    }
  })

  it('native browser-style 双因子签名成功；raw UA 固定 MINIAPP_SIGN_UA（请求 UA 不参与）；错签/缺头 → 40112', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()

    // 正对照：请求 User-Agent 是真实浏览器 UA（supertest 默认），但签名 raw 用 MINIAPP_SIGN_UA →
    // 服务端按 clientType 固定 UA 验签，必须 20000（证明不依赖网络 UA 可读）。
    expectOk(await signedPermissions(), 'mobile-app browser-style signed GET /auth/permissions')

    // 用请求 UA 当作 raw UA 签名 → 40112（服务端固定 MINIAPP_SIGN_UA）
    const wrongUa = await signedPermissions({ ua: WALNUT_TEST_USER_AGENT })
    expect(bodyOf(wrongUa).code, 'signed with network UA').toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )

    // 篡改签名 → 40112
    const tampered = signedHeaders({
      method: 'GET',
      path: '/auth/permissions',
      sessionKey: session!.sessionKey,
    })
    tampered['x-sign'] = '0'.repeat(64)
    const tamperedRes = await mobileRequest('GET', '/auth/permissions', undefined, tampered)
    expect(bodyOf(tamperedRes).code, 'tampered signature').toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )

    // 缺 X-Sign（AT 有效 + header 正确）→ 40112
    const noSign = signedHeaders({
      method: 'GET',
      path: '/auth/permissions',
      sessionKey: session!.sessionKey,
    })
    delete noSign['x-sign']
    const noSignRes = await mobileRequest('GET', '/auth/permissions', undefined, noSign)
    expect(bodyOf(noSignRes).code, 'missing X-Sign').toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )

    // 登录后只给单因子（不用 sessionKey）→ 40112（不降级）
    const singleFactor = signedHeaders({
      method: 'GET',
      path: '/auth/permissions',
      extra: {},
    })
    const singleRes = await mobileRequest('GET', '/auth/permissions', undefined, singleFactor)
    expect(bodyOf(singleRes).code, 'post-auth single-factor downgrade').toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )

    // 缺 x-device-id header：DeviceGuard（先于 JWT）找不到设备 → 40605
    const noDevice = signedHeaders({
      method: 'GET',
      path: '/auth/permissions',
      sessionKey: session!.sessionKey,
    })
    delete noDevice['x-device-id']
    const noDeviceRes = await rawMobileRequest('GET', '/auth/permissions', undefined, {
      'x-client-type': ClientType.MOBILE_APP,
      ...noDevice,
    })
    expect(bodyOf(noDeviceRes).code, 'AT without x-device-id').toBe(
      WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
    )

    // header 指向另一**已登记**设备：DeviceGuard 通过，JWT 层用该设备查不到本 AT 的会话 → 40101
    //（AT ↔ x-device-id 绑定；证明不是「只要 header 是合法设备就放行」）。
    const otherDeviceRes = await rawMobileRequest(
      'POST',
      '/system/device/initial',
      {
        deviceInfo: {},
        hardwareInfo: {},
        sr: { height: 1080, width: 1920 },
        vp: { height: 900, width: 1600 },
        private: false,
      },
      { 'x-client-type': ClientType.MOBILE_APP },
    )
    expectOk(otherDeviceRes, 'create second device for AT-binding negative case')
    const otherDeviceId = bodyOf<{ deviceId: string }>(otherDeviceRes).data.deviceId
    extraDeviceIds.push(otherDeviceId)

    const wrongDevice = await signedPermissions({ deviceId: otherDeviceId })
    expect(bodyOf(wrongDevice).code, 'AT with mismatched x-device-id').toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
  })

  it('native 登录后 AT 绑定完整 PoP 握手：challenge → 解密 nonce → initial(force) → aes-key(解信封) → 新 aesKey 签名；旧 aesKey 立即失效', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()

    const oldAesKey = activeAesKey
    const key = generateClientRsaKeyPair()
    const authHeaders = { authorization: `Bearer ${session!.accessToken}` }

    const challengeRes = await mobileRequest(
      'POST',
      '/security/sign/challenge',
      { rsaPubKey: key.publicKeyPem, force: true },
      authHeaders,
    )
    expectOk(challengeRes, 'native challenge with AT + x-device-id')
    const challengeData = bodyOf<{
      challengeId: string
      challenge: string
      expiresAt: number
      previousChallenge?: string
    }>(challengeRes).data
    expect(challengeData.challengeId).toBeTruthy()
    expect(challengeData.expiresAt).toBeGreaterThan(Date.now())
    // R2-B：force 覆盖不同旧公钥，必须同时证明旧私钥持有 → 解 previousChallenge。
    expect(challengeData.previousChallenge).toBeTruthy()

    const nonce = decryptSignInitialChallenge(key.privateKeyPem, challengeData.challenge)
    const previousNonce = decryptSignInitialChallenge(
      client.clientRsaPrivateKeyPem,
      challengeData.previousChallenge!,
    )

    const initialRes = await mobileRequest(
      'POST',
      '/security/sign/initial',
      {
        rsaPubKey: key.publicKeyPem,
        force: true,
        challengeId: challengeData.challengeId,
        nonce,
        previousNonce,
      },
      authHeaders,
    )
    expectOk(initialRes, 'native initial with PoP')
    expect(bodyOf(initialRes).data).toBe(true)

    // challenge 一次性：同一 challenge 重放 → 40099
    const replay = await mobileRequest(
      'POST',
      '/security/sign/initial',
      {
        rsaPubKey: key.publicKeyPem,
        force: true,
        challengeId: challengeData.challengeId,
        nonce,
        previousNonce,
      },
      authHeaders,
    )
    expect(bodyOf(replay).code, 'native challenge replay').toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )

    const aesRes = await mobileRequest('POST', '/security/sign/aes-key', undefined, authHeaders)
    expectOk(aesRes, 'native aes-key after PoP')
    const aesData = bodyOf<{ aesKey: string; hkdfInfo: string }>(aesRes).data
    expect(typeof aesData.aesKey).toBe('string')
    expect(aesData.hkdfInfo).toBe(client.handshakeHkdfInfo)

    // 响应字段 aesKey 是 v1 响应信封（@EncryptResponse 必须按 native header deviceId 取公钥）
    const newAesKey = decryptAesKeyEnvelope(key.privateKeyPem, aesData.aesKey)
    expect(typeof newAesKey).toBe('string')
    expect(newAesKey).not.toBe(oldAesKey)

    // 换钥清旧握手态：旧 aesKey 立即失效 → 40112
    const oldKeyRes = await signedPermissions({ aesKey: oldAesKey })
    expect(bodyOf(oldKeyRes).code, 'old aesKey after force overwrite').toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )

    // 新 aesKey + 同一 sessionKey 的 browser-style 双因子签名 → 20000
    activeAesKey = newAesKey
    expectOk(await signedPermissions(), 'new aesKey browser-style signature')
  })

  it('mobile-app 锁定设备：x-device-id 命中 Lock guard → 40118；解锁后恢复 20000', async () => {
    expect(session, '登录用例必须先通过').not.toBeNull()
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
    expectOk(restored, 'mobile-app browser-style after unlock')
  })
})
