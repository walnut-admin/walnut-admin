import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { AuthClientPolicyService } from '@walnut-server/auth'
import { AppTechCacheVerifyCodeService, AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAppRealmDefaultRole } from '@walnut-server/const/role'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { ClientType, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCacheKey } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../../helpers/auth-login'
import { OPAQUE_SETTING_KEY, opaqueSetting } from '../../helpers/auth-policy-fixtures'
import { createApiApp } from '../../helpers/create-api-app'
import { clearOtpSendQuota } from '../../helpers/otp-abuse'
import { generateNonce } from '../../helpers/sign-handshake'

/**
 * B2 · app realm OTP（手机 / 邮箱）真实 HTTP 全链（计划 auth-app-realm-otp-plan §10.2）。
 *
 * 覆盖：无 cookie 原生客户端（只带 `x-client-type` + `x-device-id`）、send → 真实 Redis
 * 验证码 → verify 换发 app AT/RT、跨 realm 40137、admin OTP 零回归、限流矩阵、审计摘要。
 * `@NativePreAuth` 与 CapGuard native 策略由 policy 唯一裁决（K6 起无模式开关）。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md
 */

const EMAIL_SETTING_KEY = 'app.auth.email'

function emailSetting(patch: Record<string, unknown> = {}): string {
  return JSON.stringify({
    authEnable: 1,
    sendEnable: 1,
    verifyFigure: 6,
    verifyTtl: 300,
    sendLimit: 50,
    sendTtl: 600,
    newUserSignup: 1,
    dailyLimit: 0,
    ...patch,
  })
}

interface IDecodedAccessToken {
  realm?: string
  ct?: string
  userId?: string
  sid?: string
}

function decodeAccessToken(token: string): IDecodedAccessToken {
  const payload = token.split('.')[1] ?? ''
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as IDecodedAccessToken
}

/** 审计摘要格式：app-otp:<channel>:<sha256 前 12 位> */
function expectedAuditDigest(channel: 'sms' | 'email', canonicalIdentifier: string): string {
  const digest = createHash('sha256').update(canonicalIdentifier, 'utf8').digest('hex').slice(0, 12)
  return `app-otp:${channel}:${digest}`
}

/** OTP 滥用键里的标识摘要（sha256 前 16 位，与服务实现同口径；只用于清理） */
function abuseDigestOf(canonicalIdentifier: string): string {
  return createHash('sha256').update(canonicalIdentifier, 'utf8').digest('hex').slice(0, 16)
}

describe('B2 · auth/otp app realm（无 cookie 原生客户端 + 跨 realm + 限流）', () => {
  let app: NestExpressApplication
  let native: WalnutApiClient
  let adminClient: WalnutApiClient
  let verifyCodeService: AppTechCacheVerifyCodeService
  let identityShared: SysUserIdentitySharedService
  let redis: ReturnType<AppTechRedisService['getClient']>
  let adminFixture: WalnutRootUserFixture | null = null
  let restoreSettings: (() => Promise<void>) | null = null
  /** 首次 app 登录的三件套（后续 signKey / 受保护端点用例复用） */
  let nativeSession: {
    accessToken: string
    refreshToken: string
    sessionKey: string
  } | null = null

  const seed8 = randomUUID().slice(0, 8)
  const createdUserIds: string[] = []

  const newEmail = `otp-app-${seed8}@example.com`
  const adminEmail = `otp-admin-${seed8}@example.com`

  beforeAll(async () => {
    app = await createApiApp()
    native = await WalnutApiClient.create(app)
    adminClient = await WalnutApiClient.create(app)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)
    identityShared = app.get(SysUserIdentitySharedService)
    redis = app.get(AppTechRedisService).getClient()

    adminFixture = await registerRootUserFixture(app, native.pgDataSource, `otp-app-${seed8}`)
    await identityShared.createIdentity(adminFixture.userId, 'emailAddress', 'login', adminEmail)

    restoreSettings = await overrideAppSettings(app, { [EMAIL_SETTING_KEY]: emailSetting() })
  })

  // 共享 supertest 源 IP：逐用例清掉 OTP 发送 IP / 设备配额维度，避免跨 spec 累积触碰
  // 统一限流 20/600s；冷却 / 标识配额 / 日预算 / 失败锁仍由本文件用例自行管理。
  beforeEach(async () => {
    await clearOtpSendQuota(app)
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (app !== undefined) {
      for (const userId of createdUserIds) {
        await native.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [
          userId,
        ])
        await native.pgDataSource.query('DELETE FROM sys_user_preference WHERE user_id = $1', [
          userId,
        ])
        await native.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
          userId,
        ])
        await native.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
        await native.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [userId])
      }

      for (const email of [newEmail, adminEmail]) {
        await verifyCodeService.delVerifyCodeForVisitorCache(email)
        await native.cleanupWalnutCacheKeys(seed8, native.deviceId, adminClient.deviceId, email)
      }

      if (adminFixture !== null) {
        await native.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
          adminFixture.userId,
        ])
        await cleanupRootUserFixture(native.pgDataSource, adminFixture)
      }

      await native.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        [native.deviceId, adminClient.deviceId],
      ])

      await clearOtpSendQuota(app)
      await app.close()
    }
  })

  /**
   * 无 cookie 原生请求：临时清空 cookie jar（DEVICE_ID / CAPJS_TOKEN / SIGN_TICKET /
   * RT_JTI），只保留调用方显式给的头；响应再签发的 cookie 在本次调用结束后还原，
   * 下一次调用重新清空 —— 断言链路里不出现任何 Cookie 头。
   */
  async function withoutCookies<T>(fn: () => Promise<T>): Promise<T> {
    const keys = [
      WalnutAdminConstCookieKeys.RT_JTI,
      WalnutAdminConstCookieKeys.CAPJS_TOKEN,
      WalnutAdminConstCookieKeys.DEVICE_ID,
      WalnutAdminConstCookieKeys.SIGN_TICKET,
    ]
    const snapshot = keys.map((key) => [key, native.getCookie(key)] as const)

    for (const key of keys) {
      native.dropCookie(key)
    }

    try {
      return await fn()
    } finally {
      for (const [key, value] of snapshot) {
        if (value !== undefined) {
          native.setCookie(key, value)
        }
      }
    }
  }

  /** 无 cookie 的 miniapp 请求（声明端 + 设备头 + 标准 CAP token header） */
  async function nativeRequest(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): ReturnType<WalnutApiClient['unsigned']> {
    return withoutCookies(async () =>
      native.unsigned(method, native.apiPath(path), body, {
        'x-client-type': ClientType.MINIAPP,
        'x-device-id': native.deviceId,
        // miniapp 经 WXWebAssembly 适配标准 CAP：无 cookie jar 走 X-Cap-Token header
        [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: native.capToken,
      }),
    )
  }

  /**
   * 登录后无 cookie 的 miniapp 签名请求：`X-Sign-*`（HMAC over buildSignRaw）+
   * Bearer AT + `x-device-id`。用于证明 CAP 预认证 / Sign 在 native 通道上不误拦。
   */
  async function nativeSignedRequest(
    method: 'GET' | 'POST',
    path: string,
    auth: { accessToken: string; signKey: string; signKeyId: string },
    body?: unknown,
  ): ReturnType<WalnutApiClient['unsigned']> {
    const timestamp = Date.now()
    const nonce = generateNonce()
    const raw = buildSignRaw({
      method,
      path,
      body,
      timestamp,
      nonce,
      ua: MINIAPP_SIGN_UA,
    })
    const sign = createHmac('sha256', auth.signKey).update(raw, 'utf8').digest('hex')

    return withoutCookies(async () =>
      native.unsigned(method, native.apiPath(path), body, {
        authorization: `Bearer ${auth.accessToken}`,
        'x-client-type': ClientType.MINIAPP,
        'x-device-id': native.deviceId,
        'x-sign-mode': 'miniapp',
        'x-sign-key-id': auth.signKeyId,
        'x-sign': sign,
        'x-nonce': nonce,
        'x-timestamp': String(timestamp),
        [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: native.capToken,
      }),
    )
  }

  /** 清理 app realm OTP 滥用键（冷却 / 标识配额 / 日预算 / 失败锁）：跨用例互不污染 */
  async function clearOtpAbuseKeys(canonicalEmail: string): Promise<void> {
    const digest = abuseDigestOf(canonicalEmail)
    const day = new Date().toISOString().slice(0, 10)
    const keys = [
      `AUTH:OTP:COOLDOWN:email:${digest}`,
      `AUTH:OTP:SEND:ID:email:${digest}`,
      `AUTH:OTP:SEND:IDD:email:${digest}`,
      `AUTH:OTP:VERIFY_FAIL:email:${digest}`,
      `AUTH:OTP:BUDGET:email:${day}`,
    ].map((key) => walnutCacheKey(key))

    await redis.del(keys)
  }

  async function userRow(userId: string): Promise<{ realm: string } | undefined> {
    const rows: Array<{ realm: string }> = await native.pgDataSource.query(
      'SELECT realm FROM sys_user WHERE id = $1',
      [userId],
    )
    return rows[0]
  }

  async function roleNamesOf(userId: string): Promise<string[]> {
    const rows: Array<{ role_name: string }> = await native.pgDataSource.query(
      `SELECT r.role_name
         FROM sys_user_role ur
         JOIN sys_role r ON r.id = ur.role_id
        WHERE ur.user_id = $1`,
      [userId],
    )
    return rows.map((row) => row.role_name)
  }

  it('无 cookie miniapp：send → 200 true，真码落 visitor 缓存（Risk/CAP/Sign 不误拦）', async () => {
    const res = await nativeRequest('POST', '/auth/otp/send', {
      type: 'email',
      identifier: newEmail,
    })

    expectOk(res, 'app otp send')
    expect(bodyOf<boolean>(res).data).toBe(true)

    const code = await verifyCodeService.getVerifyCodeForVisitorCache(newEmail)
    expect(String(code)).toMatch(/^\d{6}$/)
  })

  it('无 cookie miniapp：verify → AT(realm=app, ct=miniapp) + sessionKey + body.refreshToken；新用户自动建 app 用户', async () => {
    const code = String(await verifyCodeService.getVerifyCodeForVisitorCache(newEmail))
    expect(code).toMatch(/^\d{6}$/)

    const res = await nativeRequest('POST', '/auth/otp/verify', {
      type: 'email',
      identifier: newEmail,
      verifyCode: code,
    })
    expectOk(res, 'app otp verify')

    const data = bodyOf<{ accessToken: string; sessionKey: string; refreshToken?: string }>(
      res,
    ).data
    expect(typeof data.accessToken).toBe('string')
    expect(typeof data.sessionKey).toBe('string')
    expect(typeof data.refreshToken).toBe('string')
    nativeSession = {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken!,
      sessionKey: data.sessionKey,
    }

    const claims = decodeAccessToken(data.accessToken)
    expect(claims.realm).toBe('app')
    expect(claims.ct).toBe('miniapp')
    expect(typeof claims.userId).toBe('string')
    createdUserIds.push(claims.userId!)

    // 用户行 realm = app；默认角色 app-user（SELF、最小自助：仅 system:user:updateProfile）
    expect(await userRow(claims.userId!)).toEqual({ realm: 'app' })
    expect(await roleNamesOf(claims.userId!)).toEqual([WalnutAdminConstAppRealmDefaultRole.NAME])

    // identity：verified + app-otp metadata（不含明文标识）
    const identities: Array<{ verified: boolean; metadata: Record<string, unknown> }> =
      await native.pgDataSource.query(
        'SELECT verified, metadata FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
        [claims.userId, 'emailAddress', 'login'],
      )
    expect(identities).toHaveLength(1)
    expect(identities[0]?.verified).toBe(true)
    expect(identities[0]?.metadata).toEqual({ source: 'app-otp', channel: 'email' })

    // RT 行：client_type=miniapp、realm=app；body 里的 jti 与行一致
    const rtRows: Array<{ client_type: string; realm: string; revoked: boolean }> =
      await native.pgDataSource.query(
        'SELECT client_type, realm, revoked FROM auth_refresh_token WHERE jti = $1',
        [data.refreshToken],
      )
    expect(rtRows).toHaveLength(1)
    expect(rtRows[0]).toEqual({ client_type: 'miniapp', realm: 'app', revoked: false })

    // 码被消费
    expect(await verifyCodeService.getVerifyCodeForVisitorCache(newEmail)).toBeNull()
  })

  it('审计只写摘要：sys_log_auth.type=emailAddress、identifier=app-otp:email:<12hex>、msg 无验证码', async () => {
    const userId = createdUserIds[0]!
    let rows: Array<{
      identifier: string
      type: string
      realm: string
      client_type: string
      msg: string
    }> = []

    for (let attempt = 0; attempt < 20 && rows.length === 0; attempt++) {
      rows = await native.pgDataSource.query(
        'SELECT identifier, type, realm, client_type, msg FROM sys_log_auth WHERE user_id = $1 ORDER BY authenticated_at DESC LIMIT 1',
        [userId],
      )
      if (rows.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }

    expect(rows).toHaveLength(1)
    expect(rows[0]?.type).toBe('emailAddress')
    expect(rows[0]?.realm).toBe('app')
    expect(rows[0]?.client_type).toBe('miniapp')
    expect(rows[0]?.identifier).toBe(expectedAuditDigest('email', newEmail))
    expect(rows[0]?.identifier).not.toContain(newEmail)
    expect(rows[0]?.msg).not.toMatch(/\d{6}/)
  })

  it('登录后无 cookie：signKey + `/auth/permissions` / `/system/user/me/profile` 不被 CAP 预认证误拦', async () => {
    expect(nativeSession, '前置 verify 用例必须已写入 nativeSession').not.toBeNull()

    const keyRes = await withoutCookies(async () =>
      native.unsigned('POST', native.apiPath('/security/sign/miniapp/key'), undefined, {
        authorization: `Bearer ${nativeSession!.accessToken}`,
        'x-client-type': ClientType.MINIAPP,
        'x-device-id': native.deviceId,
      }),
    )
    expectOk(keyRes, 'miniapp signKey issue')

    const keyData = bodyOf<{ signKey: string; signKeyId: string }>(keyRes).data
    const auth = {
      accessToken: nativeSession!.accessToken,
      signKey: keyData.signKey,
      signKeyId: keyData.signKeyId,
    }

    for (const path of ['/auth/permissions', '/system/user/me/profile']) {
      const res = await nativeSignedRequest('GET', path, auth)
      expectOk(res, `native signed GET ${path}`)
    }
  })

  it('已有 app 用户再次登录：不新增 user / identity（标识大小写 / 空格等价）', async () => {
    // 上一个用例的 60s 冷却仍在：清掉冷却 / 标识配额再发码
    await clearOtpAbuseKeys(newEmail)

    const usersBefore: Array<{ c: number }> = await native.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    const identitiesBefore: Array<{ c: number }> = await native.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE type = $1 AND purpose = $2',
      ['emailAddress', 'login'],
    )

    const resend = await nativeRequest('POST', '/auth/otp/send', {
      type: 'email',
      identifier: `  ${newEmail.toUpperCase()}  `,
    })
    expectOk(resend, 'app otp send (existing, case variant)')

    const code = String(await verifyCodeService.getVerifyCodeForVisitorCache(newEmail))
    expect(code).toMatch(/^\d{6}$/)

    const res = await nativeRequest('POST', '/auth/otp/verify', {
      type: 'email',
      identifier: `  ${newEmail.toUpperCase()}  `,
      verifyCode: code,
    })
    expectOk(res, 'app otp verify (existing)')

    const usersAfter: Array<{ c: number }> = await native.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    const identitiesAfter: Array<{ c: number }> = await native.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE type = $1 AND purpose = $2',
      ['emailAddress', 'login'],
    )
    expect(usersAfter).toEqual(usersBefore)
    expect(identitiesAfter).toEqual(identitiesBefore)
  })

  it('k7c：admin 用户标识走 miniapp OTP → admin 会话（不建新 user / identity）', async () => {
    const usersBefore: Array<{ c: number }> = await native.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    await verifyCodeService.setVerifyCodeForVisitorCache(adminEmail, 314159, 300, 'login')

    const res = await nativeRequest('POST', '/auth/otp/verify', {
      type: 'email',
      identifier: adminEmail,
      verifyCode: '314159',
    })

    const body = bodyOf<{ accessToken?: string; clientType?: string }>(res)
    expect(body.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(body.data.clientType).toBe('miniapp')
    expect(decodeAccessToken(body.data.accessToken ?? '').realm).toBe('admin')

    const usersAfter: Array<{ c: number }> = await native.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    expect(usersAfter).toEqual(usersBefore)

    const identityHash = identityShared.generateValueHash(adminEmail)
    const rows: Array<{ user_id: string }> = await native.pgDataSource.query(
      'SELECT user_id FROM sys_user_identity WHERE type = $1 AND purpose = $2 AND value_hash = $3',
      ['emailAddress', 'login', identityHash],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.user_id).toBe(adminFixture!.userId)
  })

  it('双域：app 用户标识走 admin-web / admin-desktop OTP → app AT/RT(cookie) + refresh + 自助偏好；管理面仍 40122', async () => {
    const appUserId = createdUserIds[0]!
    const userRows: Array<{ user_name: string }> = await adminClient.pgDataSource.query(
      'SELECT user_name FROM sys_user WHERE id = $1',
      [appUserId],
    )
    const appUserName = userRows[0]?.user_name ?? ''

    for (const [index, clientType] of [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP].entries()) {
      await adminClient.pgDataSource.query(
        'DELETE FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2',
        [appUserId, adminClient.deviceId],
      )
      const verifyCode = index === 0 ? 271828 : 271829
      await verifyCodeService.setVerifyCodeForVisitorCache(newEmail, verifyCode, 300, 'login')

      const res = await adminClient.anonWithHeaders(
        'POST',
        adminClient.apiPath('/auth/otp/verify'),
        { type: 'email', identifier: newEmail, verifyCode: String(verifyCode) },
        { 'x-client-type': clientType },
      )
      expectOk(res, `app otp verify on ${clientType}`)

      const data = bodyOf<{
        accessToken: string
        sessionKey: string
        refreshToken?: string
        clientType?: string
      }>(res).data
      expect(data.clientType).toBe(clientType)
      // 浏览器 / 桌面壳 RT 只走 HttpOnly cookie，不在 body
      expect(data.refreshToken).toBeUndefined()
      const setCookies = res.headers['set-cookie'] as unknown as string[] | undefined
      expect(setCookies?.some((raw) => raw.startsWith('__Host-RT_JTI='))).toBe(true)

      const claims = decodeAccessToken(data.accessToken)
      expect(claims.realm).toBe('app')
      expect(claims.ct).toBe(clientType)
      expect(claims.userId).toBe(appUserId)

      const rtRows: Array<{ client_type: string; realm: string; revoked: boolean }> =
        await adminClient.pgDataSource.query(
          `SELECT client_type, realm, revoked FROM auth_refresh_token
            WHERE user_id = $1 AND device_id = $2 AND client_type = $3
            ORDER BY created_at DESC LIMIT 1`,
          [appUserId, adminClient.deviceId, clientType],
        )
      expect(rtRows).toEqual([{ client_type: clientType, realm: 'app', revoked: false }])

      adminClient.setAuth({
        userId: appUserId,
        userName: appUserName,
        accessToken: data.accessToken,
        sessionKey: data.sessionKey,
      })

      try {
        // 刷新按 (app, clientType) 策略行读取并保持 app 域
        const refreshed = await adminClient.root(
          'POST',
          adminClient.apiPath('/auth/refresh'),
          undefined,
          { 'x-client-type': clientType },
        )
        expectOk(refreshed, `app refresh on ${clientType}`)
        const refreshedData = bodyOf<{ accessToken?: string; clientType?: string }>(refreshed).data
        expect(refreshedData.clientType).toBe(clientType)
        expect(decodeAccessToken(refreshedData.accessToken ?? '').realm).toBe('app')
        adminClient.setAuth({
          userId: appUserId,
          userName: appUserName,
          accessToken: refreshedData.accessToken ?? data.accessToken,
          sessionKey: data.sessionKey,
        })

        // 个人中心偏好 PATCH：双域自助（只写当前 userId）
        const pref = await adminClient.root(
          'PATCH',
          adminClient.apiPath('/system/user/preference/theme'),
          { dark: true },
        )
        expectOk(pref, `app preference patch on ${clientType}`)

        // 权限菜单 / 个人资料：app 域自助面可用
        expectOk(
          await adminClient.root('GET', adminClient.apiPath('/auth/permissions')),
          `app permissions on ${clientType}`,
        )
        expectOk(
          await adminClient.root('GET', adminClient.apiPath('/system/user/me/profile')),
          `app profile on ${clientType}`,
        )

        // 管理面端点仍是 admin-only（权限/realm 任一闸拒绝；app realm 不可能 20000）
        const mgmt = await adminClient.root('POST', adminClient.apiPath('/system/user/list'), {})
        expect([
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
        ]).toContain(bodyOf(mgmt).code)
      } finally {
        expectOk(
          await adminClient.anon('POST', adminClient.apiPath('/auth/signout')),
          `app signout on ${clientType}`,
        )
        adminClient.setAuth(null)
        adminClient.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
      }
    }
  })

  it('allowed_login_channels 收窄：app×admin-web 关闭 otp → app 用户 OTP verify 40122（fail-closed）', async () => {
    const appUserId = createdUserIds[0]!
    const policyService = app.get(AuthClientPolicyService)
    await adminClient.pgDataSource.query(
      `DELETE FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2`,
      [appUserId, adminClient.deviceId],
    )
    await adminClient.pgDataSource.query(
      `UPDATE auth_client_policy
          SET allowed_login_channels = '["qr"]'::jsonb, version = version + 1, updated_at = now()
        WHERE realm = 'app' AND client_type = 'admin-web'`,
    )
    policyService.invalidate('app', 'admin-web')

    try {
      await verifyCodeService.setVerifyCodeForVisitorCache(newEmail, 271830, 300, 'login')
      const res = await adminClient.anon('POST', adminClient.apiPath('/auth/otp/verify'), {
        type: 'email',
        identifier: newEmail,
        verifyCode: '271830',
      })
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
    } finally {
      await adminClient.pgDataSource.query(
        `UPDATE auth_client_policy
            SET allowed_login_channels = NULL, version = version + 1, updated_at = now()
          WHERE realm = 'app' AND client_type = 'admin-web'`,
      )
      policyService.invalidate('app', 'admin-web')
      await verifyCodeService.delVerifyCodeForVisitorCache(newEmail)
    }
  })

  it('admin OTP 零回归：admin 用户 + admin-web 声明 → 200、admin AT、RT 走 cookie（body 无 refreshToken）', async () => {
    const res = await adminClient.anon('POST', adminClient.apiPath('/auth/otp/send'), {
      type: 'email',
      identifier: adminEmail,
    })
    expectOk(res, 'admin otp send (regression)')
    const code = String(await verifyCodeService.getVerifyCodeForVisitorCache(adminEmail))
    expect(code).toMatch(/^\d{6}$/)

    const verify = await adminClient.anon('POST', adminClient.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier: adminEmail,
      verifyCode: code,
    })
    expectOk(verify, 'admin otp verify (regression)')

    const data = bodyOf<{ accessToken: string; refreshToken?: string; clientType?: string }>(
      verify,
    ).data
    expect(data.clientType).toBe('admin-web')
    expect(data.refreshToken).toBeUndefined()
    expect(decodeAccessToken(data.accessToken).realm).toBe('admin')

    const setCookies = verify.headers['set-cookie'] as unknown as string[] | undefined
    expect(setCookies?.some((raw) => raw.startsWith('__Host-RT_JTI='))).toBe(true)
  })

  it('newUserSignup=0 + 未知标识：send 200 true 但码缓存为 null；不建号', async () => {
    await restoreSettings!()
    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ newUserSignup: 0 }),
    })

    const unknownEmail = `otp-unknown-${seed8}@example.com`
    const usersBefore: Array<{ c: number }> = await native.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )

    const res = await nativeRequest('POST', '/auth/otp/send', {
      type: 'email',
      identifier: unknownEmail,
    })
    expectOk(res, 'app otp send (unknown, signup off)')
    expect(bodyOf<boolean>(res).data).toBe(true)
    expect(await verifyCodeService.getVerifyCodeForVisitorCache(unknownEmail)).toBeNull()

    const usersAfter: Array<{ c: number }> = await native.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    expect(usersAfter).toEqual(usersBefore)
  })

  it('发送冷却：同一 app 标识第二次 send → 42901（dimension=cooldown，retryAfterSec>0）', async () => {
    await restoreSettings!()
    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ newUserSignup: 1 }),
    })

    const cooledEmail = `otp-cool-${seed8}@example.com`
    const first = await nativeRequest('POST', '/auth/otp/send', {
      type: 'email',
      identifier: cooledEmail,
    })
    expectOk(first, 'app otp send #1 (cooldown)')

    const second = await nativeRequest('POST', '/auth/otp/send', {
      type: 'email',
      identifier: cooledEmail,
    })
    expect(bodyOf(second).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED)

    const meta = bodyOf<{ meta?: { dimension?: string; retryAfterSec?: number } }>(second).meta
    expect(meta?.dimension).toBe('cooldown')
    expect(meta?.retryAfterSec).toBeGreaterThan(0)
  })

  it('通道日预算：dailyLimit=1 → 第二次发码 42901（dimension=daily-budget），被拒请求不写码缓存', async () => {
    await restoreSettings!()
    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ newUserSignup: 1, dailyLimit: 1 }),
    })

    const budgetA = `otp-budget-a-${seed8}@example.com`
    const budgetB = `otp-budget-b-${seed8}@example.com`

    // 前序用例已消耗通道日预算：清零后从 0 开始断言
    await clearOtpAbuseKeys(budgetA)

    const first = await nativeRequest('POST', '/auth/otp/send', {
      type: 'email',
      identifier: budgetA,
    })
    expectOk(first, 'app otp send (budget #1)')

    const second = await nativeRequest('POST', '/auth/otp/send', {
      type: 'email',
      identifier: budgetB,
    })
    expect(bodyOf(second).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED)
    expect((bodyOf<{ meta?: { dimension?: string } }>(second).meta ?? {}).dimension).toBe(
      'daily-budget',
    )

    // 被拒请求不写码缓存（不入 queue 的同一判据）
    expect(await verifyCodeService.getVerifyCodeForVisitorCache(budgetB)).toBeNull()
  })

  it('验证端每标识失败锁：10 次错码后 42901（dimension=verify-fail-lock）', async () => {
    await restoreSettings!()
    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ newUserSignup: 1 }),
    })

    const lockEmail = `otp-lock-${seed8}@example.com`
    await clearOtpAbuseKeys(lockEmail)

    for (let attempt = 0; attempt < 10; attempt++) {
      const res = await nativeRequest('POST', '/auth/otp/verify', {
        type: 'email',
        identifier: lockEmail,
        verifyCode: '000000',
      })
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    }

    const locked = await nativeRequest('POST', '/auth/otp/verify', {
      type: 'email',
      identifier: lockEmail,
      verifyCode: '000000',
    })
    expect(bodyOf(locked).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED)
    expect((bodyOf<{ meta?: { dimension?: string } }>(locked).meta ?? {}).dimension).toBe(
      'verify-fail-lock',
    )
  })

  it('capabilities：公开只读，返回布尔形状（无敏感值）', async () => {
    const res = await nativeRequest('GET', '/auth/app/capabilities')

    expectOk(res, 'app capabilities')
    const data = bodyOf<{
      password: { enabled: boolean }
      otp: {
        sms: { enabled: boolean; sendEnabled: boolean; configured: boolean }
        email: { enabled: boolean; sendEnabled: boolean; configured: boolean }
      }
      wechat: { enabled: boolean; legacy: boolean }
    }>(res).data

    expect(data.password).toEqual({ enabled: false })
    expect(data.otp.email).toEqual({
      enabled: true,
      sendEnabled: true,
      configured: expect.any(Boolean),
    })
    // 旧 seed 语义：email/phone 默认 authEnable=1（匿名注册仍关闭）
    expect(data.otp.sms.enabled).toBe(true)
    expect(data.wechat.legacy).toBe(true)
    expect(typeof data.wechat.enabled).toBe('boolean')

    const raw = JSON.stringify(data)
    expect(raw).not.toContain('@')
    expect(raw).not.toMatch(/secret|password"\s*:\s*"/i)
  })

  it('统一能力探测：公开只读（GET /auth/capabilities），返回载体能力 + 通道 + 注册摘要', async () => {
    // OPAQUE 通道开关由 app.auth.opaque 设置驱动：测试内显式开启并最后恢复。
    const restoreOpaque = await overrideAppSettings(app, {
      [OPAQUE_SETTING_KEY]: opaqueSetting(),
    })
    const mini = await nativeRequest('GET', '/auth/capabilities')
    expectOk(mini, 'unified capabilities (miniapp)')
    const miniData = bodyOf<{
      carrier: {
        clientType: string
        refreshToken: string
        capSolver: string | null
        sign: string
        mfaFactorUi: boolean
        qrConfirmUi: boolean
        opaqueClient: boolean
      }
      channels: {
        otp: {
          sms: { enabled: boolean; sendEnabled: boolean; configured: boolean }
          email: { enabled: boolean; sendEnabled: boolean; configured: boolean }
        }
        opaque: { enabled: boolean }
        qr: { enabled: boolean }
        oauth: { enabled: boolean; providers: Record<string, boolean> }
        wechat: { enabled: boolean; legacy: boolean }
      }
      registration: { allowed: boolean; targetRealm: string | null; allowedRealms: string[] }
    }>(mini).data

    expect(miniData.carrier).toMatchObject({
      clientType: 'miniapp',
      refreshToken: 'body',
      capSolver: 'cap-wx',
      sign: 'session',
      opaqueClient: true,
    })
    expect(miniData.channels.opaque.enabled).toBe(true)
    expect(miniData.channels.otp.email.enabled).toBe(true)
    expect(miniData.channels.wechat.legacy).toBe(true)
    expect(miniData.registration).toEqual({
      allowed: true,
      targetRealm: 'app',
      allowedRealms: ['app'],
    })

    const web = await withoutCookies(async () =>
      adminClient.unsigned('GET', adminClient.apiPath('/auth/capabilities'), undefined, {
        'x-client-type': ClientType.ADMIN_WEB,
      }),
    )
    expectOk(web, 'unified capabilities (admin-web)')
    const webData = bodyOf<{
      carrier: { clientType: string; refreshToken: string; capSolver: string | null }
      channels: { oauth: { enabled: boolean; providers: Record<string, boolean> } }
      registration: { allowed: boolean; targetRealm: string; allowedRealms: string[] }
    }>(web).data

    await restoreOpaque()

    expect(webData.carrier).toMatchObject({
      clientType: 'admin-web',
      refreshToken: 'cookie',
      capSolver: 'cap-js',
    })
    expect(typeof webData.channels.oauth.enabled).toBe('boolean')
    // (app, admin-web) 已启用 → 公开注册摘要可用（目标域仍 app）
    expect(webData.registration).toEqual({
      allowed: true,
      targetRealm: 'app',
      allowedRealms: ['app'],
    })

    const rawWeb = JSON.stringify(webData)
    expect(rawWeb).not.toContain('@')
    expect(rawWeb).not.toMatch(/secret|password"\s*:\s*"/i)
  })

  it('BE-02 spoof：声明 admin-web 不能绕过 OTP 滥用冷却（全 realm 统一限流）', async () => {
    await restoreSettings!()
    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ newUserSignup: 1 }),
    })
    await clearOtpAbuseKeys(newEmail)

    const first = await adminClient.anon('POST', adminClient.apiPath('/auth/otp/send'), {
      type: 'email',
      identifier: newEmail,
    })
    expectOk(first, 'admin-web otp send #1')

    const second = await adminClient.anon('POST', adminClient.apiPath('/auth/otp/send'), {
      type: 'email',
      identifier: newEmail,
    })
    expect(bodyOf(second).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED)
    expect((bodyOf<{ meta?: { dimension?: string } }>(second).meta ?? {}).dimension).toBe(
      'cooldown',
    )

    await clearOtpAbuseKeys(newEmail)
    await verifyCodeService.delVerifyCodeForVisitorCache(newEmail)
  })

  it('admin-web 新标识走共享 OTP → 建 app 域账号（不因 adminSignup 建 admin 账号）', async () => {
    await restoreSettings!()
    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ newUserSignup: 1, adminSignup: 1 }),
    })

    const spoofEmail = `otp-admin-spoof-${seed8}@example.com`
    const identityHash = identityShared.generateValueHash(spoofEmail)
    await verifyCodeService.setVerifyCodeForVisitorCache(spoofEmail, 246810, 300, 'login')

    const res = await adminClient.anon('POST', adminClient.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier: spoofEmail,
      verifyCode: '246810',
    })
    expectOk(res, 'admin-web new identifier otp verify')
    const data = bodyOf<{ accessToken: string; clientType?: string }>(res).data
    const claims = decodeAccessToken(data.accessToken)
    expect(claims.realm).toBe('app')
    expect(claims.ct).toBe(ClientType.ADMIN_WEB)
    expect(typeof claims.userId).toBe('string')
    createdUserIds.push(claims.userId!)

    const userRows: Array<{ realm: string }> = await adminClient.pgDataSource.query(
      'SELECT realm FROM sys_user WHERE id = $1',
      [claims.userId],
    )
    expect(userRows[0]?.realm).toBe('app')
    const identities: Array<{ c: number }> = await adminClient.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE value_hash = $1',
      [identityHash],
    )
    expect(identities[0]?.c).toBe(1)

    // 清理本用例种下的 admin-web RT cookie，避免后续 admin 回归命中 40109
    expectOk(await adminClient.anon('POST', adminClient.apiPath('/auth/signout')), 'signout')
    adminClient.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    await verifyCodeService.delVerifyCodeForVisitorCache(spoofEmail)
  })

  it('BE-06：OTP 登录身份被禁用（status=false）→ 40104，不签发会话', async () => {
    await restoreSettings!()
    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ newUserSignup: 1 }),
    })
    await clearOtpAbuseKeys(newEmail)

    const disabledHash = identityShared.generateValueHash(newEmail)
    await native.pgDataSource.query(
      `UPDATE sys_user_identity SET status = false
        WHERE type = 'emailAddress' AND purpose = 'login' AND value_hash = $1`,
      [disabledHash],
    )

    try {
      const identityRows: Array<{ user_id: string }> = await native.pgDataSource.query(
        'SELECT user_id FROM sys_user_identity WHERE value_hash = $1',
        [disabledHash],
      )
      const disabledUserId = identityRows[0]?.user_id
      const beforeRows: Array<{ c: number }> = await native.pgDataSource.query(
        'SELECT count(*)::int AS c FROM auth_refresh_token WHERE user_id = $1 AND revoked = false',
        [disabledUserId],
      )

      await verifyCodeService.setVerifyCodeForVisitorCache(newEmail, 135790, 300, 'login')
      const res = await nativeRequest('POST', '/auth/otp/verify', {
        type: 'email',
        identifier: newEmail,
        verifyCode: '135790',
      })
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED)

      // 被拒请求不新增任何现役 RT 行（不签发会话）
      const afterRows: Array<{ c: number }> = await native.pgDataSource.query(
        'SELECT count(*)::int AS c FROM auth_refresh_token WHERE user_id = $1 AND revoked = false',
        [disabledUserId],
      )
      expect(afterRows[0]?.c).toBe(beforeRows[0]?.c)
    } finally {
      await native.pgDataSource.query(
        `UPDATE sys_user_identity SET status = true
          WHERE type = 'emailAddress' AND purpose = 'login' AND value_hash = $1`,
        [disabledHash],
      )
      await verifyCodeService.delVerifyCodeForVisitorCache(newEmail)
    }
  })

  it('admin-web 负向对照：无 CAP cookie 的匿名 admin-web 发码仍被 CAP 拦（native 策略不误放行浏览器）', async () => {
    // 只删 CAPJS_TOKEN（保留 DEVICE_ID —— 设备缺失会先走 40605，测不到 CAP）
    const capToken = adminClient.getCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)
    adminClient.dropCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)

    try {
      const response = await adminClient.anon('POST', adminClient.apiPath('/auth/otp/send'), {
        type: 'email',
        identifier: newEmail,
      })

      expect(
        [
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
        ],
        'admin-web 必须继续走 CAP（policy native 策略只对非浏览器声明生效）',
      ).toContain(bodyOf(response).code)
    } finally {
      if (capToken !== undefined) {
        adminClient.setCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN, capToken)
      }
    }
  })
})
