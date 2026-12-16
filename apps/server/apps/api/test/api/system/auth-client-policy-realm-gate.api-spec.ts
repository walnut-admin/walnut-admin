import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Response as SuperTestResponse } from 'supertest'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { AuthClientPolicyService } from '@walnut-server/auth'
import {
  AppTechCacheMfaService,
  AppTechCacheVerifyCodeService,
  AppTechRedisService,
} from '@walnut-server/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import {
  ClientType,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import { clearOtpSendQuota } from '../helpers/otp-abuse'

/**
 * K7c · 双 realm 策略 × 原生登录 / 刷新的收口（真实 HTTP + PG + Redis）。
 *
 * 断言三条约束：admin 行停用时 app 账号仍可 OTP/refresh，但 admin 账号签发 40122；
 * admin 行 require_cap=true 时 app 账号照常、admin 签发与既有 RT 轮换 40122 且不撤销；
 * app 行停用时 admin 正常、app 签发 40122。签发拒绝必须在 RT/session/MFA 写入之前。
 *
 * 策略表是全局配置：每个用例后恢复当前八行基线（全部启用）并清进程内缓存。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-realm-from-account-plan.md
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

interface IOtpLoginData {
  accessToken: string
  refreshToken?: string
  clientType?: string
  sessionKey?: string
}

function decodeAccessToken(token: string): IDecodedAccessToken {
  const payload = token.split('.')[1] ?? ''
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as IDecodedAccessToken
}

/** 当前基线：八行、配置列全 NULL；app×admin-web/desktop 已启用 */
const BASELINE_POLICY_ROWS = `INSERT INTO auth_client_policy
  (realm, client_type, allow_concurrent, share_token, max_sessions, on_new_login,
   replace_scope, absolute_ttl_seconds, require_device, require_sign,
   require_cap, require_mfa, allowed_login_channels, require_mfa_setup, status, version)
 VALUES
  ('admin', 'admin-web',   NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
  ('admin', 'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
  ('admin', 'miniapp',     NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
  ('admin', 'mobile-app',  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
  ('app',   'admin-web',   NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
  ('app',   'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
  ('app',   'miniapp',     NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
  ('app',   'mobile-app',  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1)`

describe('K7c P1 · auth client policy × 原生登录 / 刷新收口（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let miniapp: WalnutApiClient
  let mobileApp: WalnutApiClient
  let verifyCodeService: AppTechCacheVerifyCodeService
  let identityShared: SysUserIdentitySharedService
  let mfaCache: AppTechCacheMfaService
  let rootFixture: WalnutRootUserFixture | null = null
  let restoreSettings: (() => Promise<void>) | null = null

  const seed8 = randomUUID().slice(0, 8)
  const adminEmail = `gate-admin-${seed8}@example.com`
  const appUserIds = new Set<string>()
  const deviceIds = new Set<string>()
  let adminUserId = ''

  const MATRIX = [
    { label: 'miniapp', clientType: ClientType.MINIAPP },
    { label: 'mobile-app', clientType: ClientType.MOBILE_APP },
  ] as const

  function clientOf(clientType: (typeof MATRIX)[number]['clientType']): WalnutApiClient {
    return clientType === ClientType.MINIAPP ? miniapp : mobileApp
  }

  function policyService(): AuthClientPolicyService {
    return app.get(AuthClientPolicyService)
  }

  function redis() {
    return app.get(AppTechRedisService).getClient()
  }

  function codeOf(response: SuperTestResponse): number | undefined {
    return bodyOf<{ code?: number }>(response).code
  }

  /** 无 cookie 原生请求（只保留显式头；响应里的 cookie 在调用后还原） */
  async function withoutCookies<T>(client: WalnutApiClient, fn: () => Promise<T>): Promise<T> {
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

  async function nativePost(
    client: WalnutApiClient,
    clientType: (typeof MATRIX)[number]['clientType'],
    path: string,
    body?: unknown,
  ): Promise<SuperTestResponse> {
    return withoutCookies(client, async () =>
      client.unsigned('POST', client.apiPath(path), body, {
        'x-client-type': clientType,
        'x-device-id': client.deviceId,
        // ADR 0044：mobile-app 标准 cap.js；miniapp 仍走带期限的等价门禁
        ...(clientType === ClientType.MOBILE_APP
          ? { [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: client.capToken }
          : {}),
      }),
    )
  }

  async function resetPolicies(): Promise<void> {
    await miniapp.pgDataSource.query('DELETE FROM auth_client_policy')
    await miniapp.pgDataSource.query(BASELINE_POLICY_ROWS)
    // 179349（小程序微信）的显式档位：本批不拥有、但要恢复成集成库基线
    await miniapp.pgDataSource.query(
      `UPDATE auth_client_policy
          SET on_new_login = 'replace'
        WHERE realm = 'app' AND client_type = 'miniapp'`,
    )
    policyService().invalidate()
  }

  async function updatePolicy(
    realm: 'admin' | 'app',
    clientType: (typeof MATRIX)[number]['clientType'],
    patch: { status?: boolean; requireCap?: boolean },
  ): Promise<void> {
    await miniapp.pgDataSource.query(
      `UPDATE auth_client_policy
          SET status = COALESCE($3, status),
              require_cap = COALESCE($4, require_cap),
              version = version + 1,
              updated_at = now()
        WHERE realm = $1 AND client_type = $2`,
      [realm, clientType, patch.status ?? null, patch.requireCap ?? null],
    )
    policyService().invalidate(realm, clientType)
  }

  async function activeRtRows(
    userId: string,
    deviceId: string,
    clientType: (typeof MATRIX)[number]['clientType'],
  ): Promise<Array<{ jti: string; revoked: boolean }>> {
    return miniapp.pgDataSource.query(
      `SELECT jti, revoked
         FROM auth_refresh_token
        WHERE user_id = $1 AND device_id = $2 AND client_type = $3
        ORDER BY created_at ASC`,
      [userId, deviceId, clientType],
    )
  }

  async function sessionCount(userId: string, deviceId: string): Promise<number> {
    const keys = await redis().keys(`*AUTH:SESSIONS:${userId}:${deviceId}:*`)
    return keys.length
  }

  /** 清测试用户的 RT / Redis 会话 / MFA 缓存，避免同设备同端重复登录 40109 */
  async function cleanupAuthArtifacts(userId: string, deviceId: string): Promise<void> {
    await miniapp.pgDataSource.query(
      'DELETE FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2',
      [userId, deviceId],
    )

    const keys = await redis().keys(`*AUTH:SESSIONS:${userId}:${deviceId}:*`)
    if (keys.length > 0) {
      await redis().del(keys)
    }

    await mfaCache.delVerifiedCacheForUser(userId)
  }

  async function userIdByIdentity(email: string): Promise<string | undefined> {
    const hash = identityShared.generateValueHash(email)
    const rows: Array<{ user_id: string }> = await miniapp.pgDataSource.query(
      `SELECT user_id
         FROM sys_user_identity
        WHERE type = 'emailAddress' AND purpose = 'login' AND value_hash = $1
        LIMIT 1`,
      [hash],
    )
    return rows[0]?.user_id
  }

  /**
   * app 账号真实 OTP send → verify（自动建号）。成功时记录 userId 供清理；
   * 被 40122 拒绝时用户可能已创建，调用方用 `userIdByIdentity` 自行登记。
   */
  async function loginAppViaOtp(
    clientType: (typeof MATRIX)[number]['clientType'],
    email: string,
  ): Promise<{ userId: string; jti: string; data: IOtpLoginData }> {
    const client = clientOf(clientType)

    const send = await nativePost(client, clientType, '/auth/otp/send', {
      type: 'email',
      identifier: email,
    })
    expectOk(send, `app otp send (${clientType})`)

    const code = String(await verifyCodeService.getVerifyCodeForVisitorCache(email))
    expect(code).toMatch(/^\d{6}$/)

    const verify = await nativePost(client, clientType, '/auth/otp/verify', {
      type: 'email',
      identifier: email,
      verifyCode: code,
    })
    expectOk(verify, `app otp verify (${clientType})`)

    const data = bodyOf<IOtpLoginData>(verify).data
    const claims = decodeAccessToken(data.accessToken)
    if (typeof claims.userId !== 'string' || data.refreshToken === undefined) {
      throw new Error('app otp verify did not return userId / refreshToken')
    }

    appUserIds.add(claims.userId)

    return { userId: claims.userId, jti: data.refreshToken, data }
  }

  async function loginAdminViaOtp(
    clientType: (typeof MATRIX)[number]['clientType'],
  ): Promise<IOtpLoginData> {
    const client = clientOf(clientType)
    await verifyCodeService.setVerifyCodeForVisitorCache(adminEmail, 314159, 300, 'login')

    const verify = await nativePost(client, clientType, '/auth/otp/verify', {
      type: 'email',
      identifier: adminEmail,
      verifyCode: '314159',
    })
    expectOk(verify, `admin otp verify baseline (${clientType})`)

    const data = bodyOf<IOtpLoginData>(verify).data
    expect(decodeAccessToken(data.accessToken).realm).toBe('admin')
    return data
  }

  async function refreshNative(
    clientType: (typeof MATRIX)[number]['clientType'],
    jti: string,
  ): Promise<{ response: SuperTestResponse; code?: number; data?: unknown }> {
    const response = await nativePost(clientOf(clientType), clientType, '/auth/refresh', {
      refreshToken: jti,
    })

    return {
      response,
      code: codeOf(response),
      data: bodyOf<{ refreshToken?: string; clientType?: string }>(response).data,
    }
  }

  beforeAll(async () => {
    app = await createApiApp()
    miniapp = await WalnutApiClient.create(app)
    mobileApp = await WalnutApiClient.create(app)
    deviceIds.add(miniapp.deviceId)
    deviceIds.add(mobileApp.deviceId)

    verifyCodeService = app.get(AppTechCacheVerifyCodeService)
    identityShared = app.get(SysUserIdentitySharedService)
    mfaCache = app.get(AppTechCacheMfaService)

    rootFixture = await registerRootUserFixture(app, miniapp.pgDataSource, `gate-root-${seed8}`)
    adminUserId = rootFixture.userId
    await identityShared.createIdentity(adminUserId, 'emailAddress', 'login', adminEmail)

    restoreSettings = await overrideAppSettings(app, { [EMAIL_SETTING_KEY]: emailSetting() })

    await resetPolicies()
  })

  // 共享 supertest 源 IP：矩阵内多次 OTP send 逐用例清掉 IP / 设备配额维度
  beforeEach(async () => {
    await clearOtpSendQuota(app)
  })

  afterEach(async () => {
    for (const userId of [adminUserId, ...appUserIds]) {
      for (const deviceId of deviceIds) {
        await cleanupAuthArtifacts(userId, deviceId)
      }
    }

    // 保留设备级 CAP 验证缓存（同 spec 两 client 的引导 token 只签发一次；
    // 消费后靠 deviceId+token 指纹缓存命中，afterAll 再统一清）
    await resetPolicies()
    await miniapp.cleanupWalnutCacheKeys(seed8, adminUserId)
  })

  afterAll(async () => {
    await resetPolicies()

    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (app !== undefined) {
      for (const userId of appUserIds) {
        await miniapp.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [
          userId,
        ])
        await miniapp.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
          userId,
        ])
        await miniapp.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
        await miniapp.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [userId])
      }

      for (const email of [adminEmail]) {
        await verifyCodeService.delVerifyCodeForVisitorCache(email)
      }

      if (rootFixture !== null) {
        await miniapp.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
          rootFixture.userId,
        ])
        await miniapp.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [rootFixture.userId])
        await cleanupRootUserFixture(miniapp.pgDataSource, rootFixture)
      }

      await miniapp.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        [...deviceIds],
      ])
      await miniapp.cleanupWalnutCacheKeys(seed8, adminUserId, ...deviceIds)
      await clearOtpSendQuota(app)
      await app.close()
    }
  })

  for (const { label, clientType } of MATRIX) {
    it(`a · 停用 (admin,${label})：app send/verify + refresh 20000；admin verify 40122 且无 RT/session/MFA`, async () => {
      const client = clientOf(clientType)

      // 基线先跑一轮 app 登录 + 刷新，证明策略变更前链路完整
      const first = await loginAppViaOtp(clientType, `gate-${label}-a1-${seed8}@example.com`)
      const warmed = await refreshNative(clientType, first.jti)
      expectOk(warmed.response, `app refresh baseline (${label})`)
      // mobile-app 基线 on_new_login=reject：清掉同设备同端现役行再登录一次
      await cleanupAuthArtifacts(first.userId, client.deviceId)

      await updatePolicy('admin', clientType, { status: false })

      // 停用 admin 行后，app 账号仍能完成 send → verify → refresh
      const second = await loginAppViaOtp(clientType, `gate-${label}-a2-${seed8}@example.com`)
      const refreshed = await refreshNative(clientType, second.jti)
      expectOk(refreshed.response, `app refresh after admin disabled (${label})`)
      expect((refreshed.data as { refreshToken?: string } | undefined)?.refreshToken).toBeTruthy()

      // admin 账号：CAP 预认证可走 app 回退，但签发必须 40122，且没有任何副作用
      await cleanupAuthArtifacts(adminUserId, client.deviceId)
      expect(await activeRtRows(adminUserId, client.deviceId, clientType)).toEqual([])
      expect(await sessionCount(adminUserId, client.deviceId)).toBe(0)

      await verifyCodeService.setVerifyCodeForVisitorCache(adminEmail, 314159, 300, 'login')
      const denied = await nativePost(client, clientType, '/auth/otp/verify', {
        type: 'email',
        identifier: adminEmail,
        verifyCode: '314159',
      })
      expect(codeOf(denied)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)

      expect(await activeRtRows(adminUserId, client.deviceId, clientType)).toEqual([])
      expect(await sessionCount(adminUserId, client.deviceId)).toBe(0)
      expect(await mfaCache.getVerifiedCache(adminUserId, client.deviceId)).toBeNull()
    })

    it(`b · (admin,${label}).require_cap=true：miniapp 拒签 40122；mobile-app 标准 CAP 可满足`, async () => {
      const client = clientOf(clientType)

      // 基线登录 admin，拿到一枚真实 admin RT
      await cleanupAuthArtifacts(adminUserId, client.deviceId)
      const adminSession = await loginAdminViaOtp(clientType)
      const adminJti = adminSession.refreshToken
      if (adminJti === undefined) throw new Error('admin login did not return refreshToken')

      await updatePolicy('admin', clientType, { requireCap: true })

      // app 账号不受 admin 行影响
      const appSession = await loginAppViaOtp(clientType, `gate-${label}-b-${seed8}@example.com`)
      const appRefresh = await refreshNative(clientType, appSession.jti)
      expectOk(appRefresh.response, `app refresh while admin require_cap (${label})`)

      if (clientType === ClientType.MINIAPP) {
        // miniapp 无 cap.js：require_cap=true 不可满足 → 既有 RT 轮换 40122 且旧 RT 保持现役
        const deniedRefresh = await refreshNative(clientType, adminJti)
        expect(deniedRefresh.code).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
        )
        expect(await activeRtRows(adminUserId, client.deviceId, clientType)).toEqual([
          { jti: adminJti, revoked: false },
        ])

        // admin OTP verify 同样 40122，不落新 RT
        await verifyCodeService.setVerifyCodeForVisitorCache(adminEmail, 314159, 300, 'login')
        const deniedVerify = await nativePost(client, clientType, '/auth/otp/verify', {
          type: 'email',
          identifier: adminEmail,
          verifyCode: '314159',
        })
        expect(codeOf(deniedVerify)).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
        )
        expect(await activeRtRows(adminUserId, client.deviceId, clientType)).toEqual([
          { jti: adminJti, revoked: false },
        ])
        return
      }

      // mobile-app 已接标准 cap.js：require_cap=true 可满足；带 X-Cap-Token 的既有 RT 可轮换
      const rotated = await refreshNative(clientType, adminJti)
      expectOk(rotated.response, `mobile-app admin refresh with CAP (${label})`)
      const rotatedData = rotated.data as { refreshToken?: string } | undefined
      const nextJti = rotatedData?.refreshToken
      expect(typeof nextJti).toBe('string')

      // 重新走 admin OTP verify（清掉现役 RT 避免 40109 duplicate）
      await cleanupAuthArtifacts(adminUserId, client.deviceId)
      await verifyCodeService.setVerifyCodeForVisitorCache(adminEmail, 314159, 300, 'login')
      const verify = await nativePost(client, clientType, '/auth/otp/verify', {
        type: 'email',
        identifier: adminEmail,
        verifyCode: '314159',
      })
      expectOk(verify, `mobile-app admin verify with CAP (${label})`)
    })

    it(`c · 停用 (app,${label})：admin verify 20000；app verify 40122`, async () => {
      await updatePolicy('app', clientType, { status: false })

      // admin 账号走 admin 行：不受 app 行停用影响
      await cleanupAuthArtifacts(adminUserId, clientOf(clientType).deviceId)
      const adminSession = await loginAdminViaOtp(clientType)
      expect(adminSession.clientType).toBe(clientType)

      // app 账号：send（发码不签发）成功，但 verify 在签发前 40122
      const email = `gate-${label}-c-${seed8}@example.com`
      const client = clientOf(clientType)

      const send = await nativePost(client, clientType, '/auth/otp/send', {
        type: 'email',
        identifier: email,
      })
      expectOk(send, `app otp send while app disabled (${label})`)

      const code = String(await verifyCodeService.getVerifyCodeForVisitorCache(email))
      const denied = await nativePost(client, clientType, '/auth/otp/verify', {
        type: 'email',
        identifier: email,
        verifyCode: code,
      })
      expect(codeOf(denied)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)

      const failedUserId = await userIdByIdentity(email)
      if (failedUserId !== undefined) {
        appUserIds.add(failedUserId)
        expect(await activeRtRows(failedUserId, client.deviceId, clientType)).toEqual([])
      }
    })
  }

  // 断言清理口径本身不依赖 seed 片段大小写（email 里带 seed8）
  it('测试基线完整性：八行策略均存在且 app:miniapp on_new_login=replace', async () => {
    const rows: Array<{
      realm: string
      client_type: string
      on_new_login: string | null
      status: boolean
    }> = await miniapp.pgDataSource.query(
      'SELECT realm, client_type, on_new_login, status FROM auth_client_policy ORDER BY realm, client_type',
    )

    expect(rows).toHaveLength(8)
    expect(
      rows.find((row) => row.realm === 'app' && row.client_type === 'miniapp')?.on_new_login,
    ).toBe('replace')
    expect(rows.find((row) => row.realm === 'app' && row.client_type === 'admin-web')?.status).toBe(
      true,
    )
    expect(
      rows.find((row) => row.realm === 'app' && row.client_type === 'admin-desktop')?.status,
    ).toBe(true)

    // 基线审计：不引入未登记的策略行（八行 key 与 一致）
    const expected = new Set([
      'admin:admin-web',
      'admin:admin-desktop',
      'admin:miniapp',
      'admin:mobile-app',
      'app:admin-web',
      'app:admin-desktop',
      'app:miniapp',
      'app:mobile-app',
    ])
    for (const row of rows) {
      expect(expected.has(`${row.realm}:${row.client_type}`)).toBe(true)
    }
  })
})
