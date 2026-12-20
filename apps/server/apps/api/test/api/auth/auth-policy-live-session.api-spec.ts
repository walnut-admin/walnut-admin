import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Response as SuperTestResponse } from 'supertest'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AuthAuditService, AuthClientPolicyService } from '@walnut-server/auth'
import { AppTechCacheVerifyCodeService } from '@walnut-server/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  ClientType,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../helpers/auth-login'
import {
  createAuthPolicyFixture,
  EMAIL_SETTING_KEY,
  emailSetting,
} from '../helpers/auth-policy-fixtures'
import {
  attemptHttpOpaqueLoginWithClient,
  decodeJwtPayload,
  performHttpOpaqueLoginWithClient,
  resignAccessToken,
} from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * R2-C · 端策略运行时矩阵（真实 HTTP + PG + Redis）。
 * 补管理面 CRUD 之外的行为：登录/刷新/旧 AT 的 on_new_login/max_sessions/
 * allow_concurrent/absolute_ttl 中途变更、share_token 跨端声明、跨 realm/跨端 40121、
 * 声明优先级 header > body > query、端停用 old-AT 40122、app 原生 require_cap。
 */

interface NativeTokens {
  userId: string
  userName: string
  email: string
  accessToken: string
  refreshToken: string
  sessionKey: string
}

describe('端策略 live-session 运行时矩阵（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  /** 设备 A / B：多设备新登录与刷新并发/顺序场景 */
  let clientA: WalnutApiClient
  let clientB: WalnutApiClient
  /** root 管理面：策略 API 写 + 审计/版本 */
  let rootClient: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []
  const adminRealmUserIds: string[] = []
  const appUserIds = new Set<string>()
  const appUserEmails = new Set<string>()
  let defaultReplaceFixture: WalnutRootUserFixture
  let webPolicyFixture: WalnutRootUserFixture
  let webAllowFixture: WalnutRootUserFixture
  let desktopFixture: WalnutRootUserFixture
  let ttlFixture: WalnutRootUserFixture
  let shareFixture: WalnutRootUserFixture
  let statusFixture: WalnutRootUserFixture
  let rootFixture: WalnutRootUserFixture
  let restoreSettings: (() => Promise<void>) | null = null
  let policyFixture: Awaited<ReturnType<typeof createAuthPolicyFixture>>

  function pg() {
    return clientA.pgDataSource
  }

  function verifyCodeService(): AppTechCacheVerifyCodeService {
    return app.get(AppTechCacheVerifyCodeService)
  }

  async function resetPolicies(): Promise<void> {
    await policyFixture.reset()
  }

  async function setPolicyColumns(
    realm: Parameters<typeof policyFixture.setColumns>[0],
    clientType: Parameters<typeof policyFixture.setColumns>[1],
    columns: Record<string, boolean | number | string | null>,
  ): Promise<void> {
    await policyFixture.setColumns(realm, clientType, columns)
  }

  async function logout(client: WalnutApiClient): Promise<void> {
    const current = client.getAuth()
    if (current !== null) {
      const res = await client.root('POST', client.apiPath('/auth/signout'))
      if (bodyOf(res).code !== WalnutAdminConstAppResponseCode.SUCCESS) {
        await pg().query(
          `UPDATE auth_refresh_token SET revoked = true
            WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
          [current.userId, client.deviceId],
        )
      }
    }
    client.setAuth(null)
  }

  async function loginAdmin(
    client: WalnutApiClient,
    fixture: Pick<WalnutRootUserFixture, 'userName' | 'password' | 'userId'>,
    clientType: string = ClientType.ADMIN_WEB,
  ) {
    await logout(client)
    const tokens = await performHttpOpaqueLoginWithClient(client, app, fixture, {
      'x-client-type': clientType,
    })
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(fixture.userId)
    return tokens
  }

  async function attemptAdminLogin(
    client: WalnutApiClient,
    fixture: Pick<WalnutRootUserFixture, 'userName' | 'password' | 'userId'>,
    clientType: string = ClientType.ADMIN_WEB,
  ) {
    await logout(client)
    return attemptHttpOpaqueLoginWithClient(client, app, fixture, {
      'x-client-type': clientType,
    })
  }

  async function activeRows(userId: string, deviceId: string, clientType?: string) {
    return pg().query<
      Array<{
        jti: string
        device_id: string
        client_type: string
        realm: string
        revoked: boolean
        absolute_expires_at: Date | null
      }>
    >(
      `SELECT jti, device_id, client_type, realm, revoked, absolute_expires_at
         FROM auth_refresh_token
        WHERE user_id = $1 AND device_id = $2
          AND ($3::text IS NULL OR client_type = $3)
        ORDER BY created_at ASC`,
      [userId, deviceId, clientType ?? null],
    )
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

  async function nativePost(
    client: WalnutApiClient,
    clientType: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<SuperTestResponse> {
    return withoutCookies(client, async () =>
      client.unsigned('POST', client.apiPath(path), body, {
        'x-client-type': clientType,
        'x-device-id': client.deviceId,
        // 四端（含 miniapp cap-wx）都走标准 CAP：无 cookie jar 走 X-Cap-Token header
        [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: client.capToken,
        ...extraHeaders,
      }),
    )
  }

  async function loginAppViaOtp(
    client: WalnutApiClient,
    clientType: 'miniapp' | 'mobile-app',
    email: string,
    expected: 'ok' | number = 'ok',
  ): Promise<NativeTokens | null> {
    appUserEmails.add(email)
    await verifyCodeService().setVerifyCodeForVisitorCache(email, 246810, 300, 'login')
    const verify = await nativePost(client, clientType, '/auth/otp/verify', {
      type: 'email',
      identifier: email,
      verifyCode: '246810',
    })

    if (expected !== 'ok') {
      expect(bodyOf(verify).code, `otp verify expected ${expected}`).toBe(expected)
      return null
    }

    expectOk(verify, `app otp verify ${clientType}`)
    const data = bodyOf<{
      accessToken: string
      refreshToken?: string
      sessionKey: string
      clientType?: string
    }>(verify).data
    expect(typeof data.refreshToken).toBe('string')
    expect(data.clientType).toBe(clientType)

    const payload = decodeJwtPayload(data.accessToken)
    const userId = String(payload.userId)
    const userName = String(payload.userName)
    appUserIds.add(userId)
    return {
      userId,
      userName,
      email,
      accessToken: data.accessToken,
      refreshToken: data.refreshToken!,
      sessionKey: data.sessionKey,
    }
  }

  async function refreshNative(
    client: WalnutApiClient,
    clientType: string,
    refreshToken: string,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ res: SuperTestResponse; code: number; data?: Record<string, unknown> }> {
    const res = await nativePost(
      client,
      clientType,
      '/auth/refresh',
      { refreshToken },
      extraHeaders,
    )
    return {
      res,
      code: bodyOf(res).code,
      data: bodyOf<Record<string, unknown>>(res).data,
    }
  }

  beforeAll(async () => {
    app = await createApiApp()
    clientA = await WalnutApiClient.create(app)
    clientB = await WalnutApiClient.create(app)
    rootClient = await WalnutApiClient.create(app)
    deviceIds.push(clientA.deviceId, clientB.deviceId, rootClient.deviceId)

    webPolicyFixture = await registerRootUserFixture(app, pg(), `policy-web-${seed8}`)
    defaultReplaceFixture = await registerRootUserFixture(app, pg(), `policy-replace-${seed8}`)
    webAllowFixture = await registerRootUserFixture(app, pg(), `policy-allow-${seed8}`)
    desktopFixture = await registerRootUserFixture(app, pg(), `policy-desktop-${seed8}`)
    ttlFixture = await registerRootUserFixture(app, pg(), `policy-ttl-${seed8}`)
    shareFixture = await registerRootUserFixture(app, pg(), `policy-share-${seed8}`)
    statusFixture = await registerRootUserFixture(app, pg(), `policy-status-${seed8}`)
    rootFixture = await registerRootUserFixture(app, pg(), `policy-root-${seed8}`)
    adminRealmUserIds.push(
      defaultReplaceFixture.userId,
      webPolicyFixture.userId,
      webAllowFixture.userId,
      desktopFixture.userId,
      ttlFixture.userId,
      shareFixture.userId,
      statusFixture.userId,
      rootFixture.userId,
    )

    // root 只登录一次（OPAQUE login/finish 4/60s 限流），跨用例复用同一 admin-web 会话
    await loginAdmin(rootClient, rootFixture, ClientType.ADMIN_WEB)

    restoreSettings = await overrideAppSettings(app, { [EMAIL_SETTING_KEY]: emailSetting() })
    policyFixture = await createAuthPolicyFixture({
      pg: pg(),
      invalidate: (realm, clientType) =>
        app.get(AuthClientPolicyService).invalidate(realm, clientType),
    })
    await resetPolicies()
  })

  afterEach(async () => {
    for (const client of [clientA, clientB]) {
      await logout(client)
    }
    await resetPolicies()
    await clientA.cleanupWalnutCacheKeys(...appUserIds)
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (app !== undefined) {
      await resetPolicies()
      await pg().query('DELETE FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])', [
        [...appUserIds, ...adminRealmUserIds],
      ])
      for (const userId of appUserIds) {
        await pg().query('DELETE FROM sys_user_identity WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user WHERE id = $1', [userId])
      }
      for (const userId of adminRealmUserIds) {
        await pg().query('DELETE FROM sys_user WHERE id = $1', [userId])
      }
      for (const fixture of [
        webPolicyFixture,
        webAllowFixture,
        desktopFixture,
        ttlFixture,
        shareFixture,
        statusFixture,
        rootFixture,
      ]) {
        await cleanupRootUserFixture(pg(), fixture)
      }
      await pg().query('DELETE FROM sys_log_auth WHERE device_id = ANY($1::text[])', [deviceIds])
      await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      await clientA.cleanupWalnutCacheKeys(
        seed8,
        ...deviceIds,
        ...adminRealmUserIds,
        ...appUserIds,
        ...appUserEmails,
      )
    }
    await app?.close()
  })

  it('admin-web：max_sessions 与 allow_concurrent 对 reject 新登录即时生效', async () => {
    const fixture = webPolicyFixture
    // 显式 reject 基线（默认已改为 replace）：两台设备可并存
    // （onNewLogin=reject 且 allowConcurrent=true / maxSessions=5）
    await setPolicyColumns('admin', 'admin-web', {
      on_new_login: 'reject',
      allow_concurrent: true,
      max_sessions: 5,
    })
    await loginAdmin(clientA, fixture, ClientType.ADMIN_WEB)
    await loginAdmin(clientB, fixture, ClientType.ADMIN_WEB)
    expect(
      (await activeRows(fixture.userId, clientA.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)
    expect(
      (await activeRows(fixture.userId, clientB.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)

    // 只保留 A 现役，设 max_sessions=1（reject）→ B 新登录 40109
    await logout(clientB)
    await setPolicyColumns('admin', 'admin-web', {
      on_new_login: 'reject',
      max_sessions: 1,
      allow_concurrent: true,
    })
    const overLimit = await attemptAdminLogin(clientB, fixture, ClientType.ADMIN_WEB)
    expect(overLimit.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH)

    // allow_concurrent=false（max_sessions=5）→ 其他设备现役时 B 仍 40109
    await setPolicyColumns('admin', 'admin-web', {
      allow_concurrent: false,
      max_sessions: 5,
    })
    const concurrentDenied = await attemptAdminLogin(clientB, fixture, ClientType.ADMIN_WEB)
    expect(concurrentDenied.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH)
  })

  it('admin-web：默认策略 replace/same_client → 同端新设备登录替换旧设备；旧 AT/RT 失效；异端不受影响；同设备重登成功', async () => {
    // 独立账号：避免复用上一用例同账号的 OPAQUE login/finish 4 次/60s 限流桶。
    const fixture = defaultReplaceFixture
    const audit = app.get(AuthAuditService)
    const replaceBefore = audit.getMetricsSnapshot().byType.session_replace ?? 0
    // 不改策略行：行内 on_new_login=NULL → 继承 contract 默认 replace / same_client。
    const tokensA = await loginAdmin(clientA, fixture, ClientType.ADMIN_WEB)

    // 同账号同 clientType 的新设备登录：成功，第一台设备会话被替换撤销。
    const tokensB = await loginAdmin(clientB, fixture, ClientType.ADMIN_WEB)
    expect(tokensB.accessToken).not.toBe(tokensA.accessToken)
    expect(
      (await activeRows(fixture.userId, clientA.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(0)
    expect(
      (await activeRows(fixture.userId, clientB.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)

    // 旧设备旧 AT 下一次请求 40101；旧 RT 再刷新 40102（被替换撤销，不再复活）。
    clientA.setAuth(tokensA)
    expect(bodyOf(await clientA.root('GET', clientA.apiPath('/auth/permissions'))).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
    expect(bodyOf(await clientA.anon('POST', clientA.apiPath('/auth/refresh'))).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    )
    clientB.setAuth(tokensB)
    expectOk(await clientB.root('GET', clientB.apiPath('/auth/permissions')), 'new device alive')
    expect(
      (audit.getMetricsSnapshot().byType.session_replace ?? 0) - replaceBefore,
    ).toBeGreaterThanOrEqual(1)

    // 不同 clientType 不受影响：同账号换 admin-desktop 登录不会撤掉 admin-web 的现役会话。
    await loginAdmin(clientA, fixture, ClientType.ADMIN_DESKTOP)
    expectOk(
      await clientA.root('GET', clientA.apiPath('/auth/permissions')),
      'admin-desktop session alive',
    )
    clientB.setAuth(tokensB)
    expectOk(
      await clientB.root('GET', clientB.apiPath('/auth/permissions')),
      'admin-web session survives desktop login',
    )
    expect(
      (await activeRows(fixture.userId, clientB.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)

    // 同设备同端重登：默认 replace 下不再 40109 —— 替换本设备旧会话后签发新会话。
    clientB.setAuth(null)
    const tokensB2 = await performHttpOpaqueLoginWithClient(clientB, app, fixture, {
      'x-client-type': ClientType.ADMIN_WEB,
    })
    expect(tokensB2.accessToken).not.toBe(tokensB.accessToken)
    clientB.setAuth(tokensB2)
    await clientB.seedMfaVerifiedCache(fixture.userId)
    expectOk(
      await clientB.root('GET', clientB.apiPath('/auth/permissions')),
      'same-device re-login new session alive',
    )
    clientB.setAuth(tokensB)
    expect(bodyOf(await clientB.root('GET', clientB.apiPath('/auth/permissions'))).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
    expect(
      (await activeRows(fixture.userId, clientB.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)
  })

  it('admin-web：on_new_login=allow 多设备并存，replace(same_client) 重登撤销旧会话', async () => {
    const fixture = webAllowFixture
    await setPolicyColumns('admin', 'admin-web', {
      on_new_login: 'allow',
      allow_concurrent: true,
      max_sessions: 2,
    })
    await loginAdmin(clientA, fixture, ClientType.ADMIN_WEB)
    await loginAdmin(clientB, fixture, ClientType.ADMIN_WEB)
    expect(
      (await activeRows(fixture.userId, clientA.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)
    expect(
      (await activeRows(fixture.userId, clientB.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)

    // replace(same_client)：B 在已有现役行时重登，A 旧会话被撤销，全端仅剩 B 新行
    await setPolicyColumns('admin', 'admin-web', {
      on_new_login: 'replace',
      replace_scope: 'same_client',
    })
    clientB.setAuth(null)
    const tokens = await performHttpOpaqueLoginWithClient(clientB, app, fixture, {
      'x-client-type': ClientType.ADMIN_WEB,
    })
    clientB.setAuth(tokens)
    await clientB.seedMfaVerifiedCache(fixture.userId)
    const activeA = (await activeRows(fixture.userId, clientA.deviceId, 'admin-web')).filter(
      (r) => !r.revoked,
    )
    const activeB = (await activeRows(fixture.userId, clientB.deviceId, 'admin-web')).filter(
      (r) => !r.revoked,
    )
    expect(activeA).toHaveLength(0)
    expect(activeB).toHaveLength(1)

    // A 设备旧 RT cookie 再刷新 → 40102（被替换撤销，不再复活）
    const staleRefresh = await clientA.anon('POST', clientA.apiPath('/auth/refresh'))
    expect(bodyOf(staleRefresh).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    )
  })

  it('admin-desktop：多设备策略 + cookie 刷新通道 + 响应体不含 refreshToken', async () => {
    const fixture = desktopFixture
    // 显式 reject 基线（默认已改为 replace）：先让 A / B 两台设备并存。
    await setPolicyColumns('admin', 'admin-desktop', {
      on_new_login: 'reject',
      allow_concurrent: true,
      max_sessions: 5,
    })
    await loginAdmin(clientA, fixture, ClientType.ADMIN_DESKTOP)
    await loginAdmin(clientB, fixture, ClientType.ADMIN_DESKTOP)

    // 重置到基线并设 max_sessions=1；只保留 A，B 新登录 40109
    await logout(clientB)
    await setPolicyColumns('admin', 'admin-desktop', {
      on_new_login: 'reject',
      max_sessions: 1,
      allow_concurrent: true,
    })
    const denied = await attemptAdminLogin(clientB, fixture, ClientType.ADMIN_DESKTOP)
    expect(denied.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH)

    await setPolicyColumns('admin', 'admin-desktop', {
      on_new_login: 'allow',
      allow_concurrent: true,
      max_sessions: 2,
    })
    await loginAdmin(clientB, fixture, ClientType.ADMIN_DESKTOP)

    const refreshA = await clientA.root('POST', clientA.apiPath('/auth/refresh'), undefined, {
      'x-client-type': ClientType.ADMIN_DESKTOP,
    })
    expectOk(refreshA, 'desktop refresh A')
    const dataA = bodyOf<{ clientType?: string; refreshToken?: string }>(refreshA).data
    expect(dataA.clientType).toBe(ClientType.ADMIN_DESKTOP)
    expect(Object.hasOwn(dataA, 'refreshToken')).toBe(false)
    expect(
      (await activeRows(fixture.userId, clientA.deviceId, 'admin-desktop')).filter(
        (r) => !r.revoked,
      ),
    ).toHaveLength(1)
    expect(
      (await activeRows(fixture.userId, clientB.deviceId, 'admin-desktop')).filter(
        (r) => !r.revoked,
      ),
    ).toHaveLength(1)
  })

  it('app realm miniapp/mobile：OTP 新登录策略与 body RT 通道（on_new_login/max_sessions/allow_concurrent）', async () => {
    const email = `policy-app-${seed8}-m1@example.com`
    const first = await loginAppViaOtp(clientA, 'miniapp', email)
    expect(first).not.toBeNull()

    // app:miniapp 基线显式整理为 reject / maxSessions=1；同用户另一设备新登录 40109
    await setPolicyColumns('app', 'miniapp', {
      on_new_login: 'reject',
      max_sessions: 1,
      allow_concurrent: true,
    })
    const overLimit = await loginAppViaOtp(
      clientB,
      'miniapp',
      email,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH,
    )
    expect(overLimit).toBeNull()

    // allow + max_sessions=2 + allowConcurrent=true → 第二设备成功，两行并立
    await setPolicyColumns('app', 'miniapp', {
      on_new_login: 'allow',
      allow_concurrent: true,
      max_sessions: 2,
    })
    const second = await loginAppViaOtp(clientB, 'miniapp', email)
    expect(second).not.toBeNull()
    expect(
      (await activeRows(first!.userId, clientA.deviceId, 'miniapp')).filter((r) => !r.revoked),
    ).toHaveLength(1)
    expect(
      (await activeRows(first!.userId, clientB.deviceId, 'miniapp')).filter((r) => !r.revoked),
    ).toHaveLength(1)

    // replace(same_client) → 同端旧行全撤、新登录只留当前设备一行
    await setPolicyColumns('app', 'miniapp', {
      on_new_login: 'replace',
      replace_scope: 'same_client',
      max_sessions: 2,
    })
    const replaced = await loginAppViaOtp(clientA, 'miniapp', email)
    expect(replaced).not.toBeNull()
    expect(
      (await activeRows(first!.userId, clientA.deviceId, 'miniapp')).filter((r) => !r.revoked),
    ).toHaveLength(1)
    expect(
      (await activeRows(first!.userId, clientB.deviceId, 'miniapp')).filter((r) => !r.revoked),
    ).toHaveLength(0)

    // mobile-app 通道同样走 body refreshToken
    const mobileEmail = `policy-app-${seed8}-m2@example.com`
    const mobile = await loginAppViaOtp(clientB, 'mobile-app', mobileEmail)
    expect(mobile).not.toBeNull()
    const rotated = await refreshNative(clientB, 'mobile-app', mobile!.refreshToken)
    expect(rotated.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(rotated.data?.clientType).toBe('mobile-app')
    expect(typeof rotated.data?.refreshToken).toBe('string')
    expect(rotated.data?.refreshToken).not.toBe(mobile!.refreshToken)
  })

  it('已撤销 mobile-app RT + servicewechat Referer：origin 原生刷新通道放行 → 40102 + meta.revokeReason（非 40000）', async () => {
    const mobileEmail = `policy-app-${seed8}-m3@example.com`
    const mobile = await loginAppViaOtp(clientB, 'mobile-app', mobileEmail)
    expect(mobile).not.toBeNull()
    await pg().query(
      `UPDATE auth_refresh_token SET revoked = true, revoke_reason = 'userKickOther' WHERE jti = $1`,
      [mobile!.refreshToken],
    )

    const revoked = await refreshNative(clientB, 'mobile-app', mobile!.refreshToken, {
      Referer: 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html',
      Origin: 'https://servicewechat.com',
    })

    expect(revoked.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
    expect(bodyOf<{ meta?: { revokeReason?: string } }>(revoked.res).meta?.revokeReason).toBe(
      'userKickOther',
    )
  })

  it('absolute_ttl_seconds：登录写入会话绝对上限；mid-session 改策略与 refresh 不重置，重登才生效', async () => {
    const fixture = ttlFixture
    const TOLERANCE_MS = 15_000

    await setPolicyColumns('admin', 'admin-web', { absolute_ttl_seconds: 300 })
    const before = Date.now()
    await loginAdmin(clientA, fixture, ClientType.ADMIN_WEB)
    const firstRows = await activeRows(fixture.userId, clientA.deviceId, 'admin-web')
    const firstActive = firstRows.find((row) => !row.revoked)
    expect(firstActive).toBeDefined()
    const firstAbsolute = firstActive!.absolute_expires_at
    expect(firstAbsolute).not.toBeNull()
    const firstDiff = firstAbsolute!.getTime() - before
    expect(firstDiff).toBeGreaterThan(300_000 - TOLERANCE_MS)
    expect(firstDiff).toBeLessThan(300_000 + TOLERANCE_MS)

    // 中途把策略改为 60s，refresh 轮换不重置绝对上限（仍保持原 ~300s 上限）
    await setPolicyColumns('admin', 'admin-web', { absolute_ttl_seconds: 60 })
    const refreshed = await clientA.root('POST', clientA.apiPath('/auth/refresh'))
    expectOk(refreshed, 'refresh under changed absolute ttl')
    const afterRefresh = (await activeRows(fixture.userId, clientA.deviceId, 'admin-web')).find(
      (row) => !row.revoked,
    )
    expect(afterRefresh).toBeDefined()
    expect(afterRefresh!.jti).not.toBe(firstActive!.jti)
    expect(afterRefresh!.absolute_expires_at).not.toBeNull()
    expect(
      Math.abs(afterRefresh!.absolute_expires_at!.getTime() - firstAbsolute!.getTime()),
    ).toBeLessThan(1000)

    // 重新登录（新会话）才按新策略 60s 写入
    await logout(clientA)
    const beforeRelogin = Date.now()
    await loginAdmin(clientA, fixture, ClientType.ADMIN_WEB)
    const reloginRow = (await activeRows(fixture.userId, clientA.deviceId, 'admin-web')).find(
      (row) => !row.revoked,
    )
    expect(reloginRow).toBeDefined()
    expect(reloginRow!.absolute_expires_at).not.toBeNull()
    const reloginDiff = reloginRow!.absolute_expires_at!.getTime() - beforeRelogin
    expect(reloginDiff).toBeGreaterThan(60_000 - TOLERANCE_MS)
    expect(reloginDiff).toBeLessThan(60_000 + TOLERANCE_MS)
  })

  it('share_token 与声明来源优先级：跨端声明 40121；header > body > query；跨 realm AT 40121', async () => {
    const fixture = shareFixture

    // admin-desktop 会话：刷新声明 admin-web 无 share → 40121 且行不动
    await loginAdmin(clientA, fixture, ClientType.ADMIN_DESKTOP)
    const desktopBefore = (
      await activeRows(fixture.userId, clientA.deviceId, 'admin-desktop')
    ).find((r) => !r.revoked)
    expect(desktopBefore).toBeDefined()
    const mismatched = await clientA.root('POST', clientA.apiPath('/auth/refresh'), undefined, {
      'x-client-type': ClientType.ADMIN_WEB,
    })
    expect(bodyOf(mismatched).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
    )
    const rowsAfterDenied = (
      await activeRows(fixture.userId, clientA.deviceId, 'admin-desktop')
    ).filter((r) => !r.revoked)
    expect(rowsAfterDenied.map((r) => r.jti)).toEqual([desktopBefore!.jti])

    // 开启 admin-desktop share_token 后同一声明放行，响应 clientType 仍取 RT 行
    await setPolicyColumns('admin', 'admin-desktop', { share_token: true })
    const shared = await clientA.root('POST', clientA.apiPath('/auth/refresh'), undefined, {
      'x-client-type': ClientType.ADMIN_WEB,
    })
    expectOk(shared, 'desktop refresh with share_token')
    expect(bodyOf<{ clientType?: string }>(shared).data.clientType).toBe(ClientType.ADMIN_DESKTOP)
    const rowAfterShared = (
      await activeRows(fixture.userId, clientA.deviceId, 'admin-desktop')
    ).find((r) => !r.revoked)
    expect(rowAfterShared?.client_type).toBe(ClientType.ADMIN_DESKTOP)

    // admin-web 会话：query / body 声明不能改写行归属
    await loginAdmin(clientA, fixture, ClientType.ADMIN_WEB)
    const webBefore = (await activeRows(fixture.userId, clientA.deviceId, 'admin-web')).find(
      (r) => !r.revoked,
    )
    expect(webBefore).toBeDefined()

    const querySpoof = await clientA.root(
      'POST',
      clientA.apiPath('/auth/refresh?clientType=miniapp'),
    )
    expect(bodyOf(querySpoof).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
    )

    const bodySpoof = await clientA.root('POST', clientA.apiPath('/auth/refresh'), {
      clientType: 'miniapp',
    })
    expect(bodyOf(bodySpoof).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
    )
    expect(
      (await activeRows(fixture.userId, clientA.deviceId, 'admin-web')).filter((r) => !r.revoked),
    ).toHaveLength(1)

    // header 优先级高于 body：header=admin-web（与行一致）+ body=miniapp → 放行
    const headerWins = await clientA.root(
      'POST',
      clientA.apiPath('/auth/refresh'),
      { clientType: 'miniapp' },
      { 'x-client-type': ClientType.ADMIN_WEB },
    )
    expectOk(headerWins, 'header declaration wins over body')

    // 跨 realm AT：claims.realm 被改为 app（session 仍是 admin）→ 40121
    const tokens = clientA.getAuth()!
    const forgedRealm = await resignAccessToken(app, tokens.accessToken, { realm: 'app' })
    clientA.setAuth({ ...tokens, accessToken: forgedRealm })
    const forgedRes = await clientA.root('GET', clientA.apiPath('/auth/permissions'))
    expect(bodyOf(forgedRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
    )
    clientA.setAuth(tokens)
    expectOk(await clientA.root('GET', clientA.apiPath('/auth/permissions')), 'restored legit AT')
  })

  it('app realm share_token：miniapp ↔ mobile-app 声明 40121 → 共享放行（行 client_type 不变）', async () => {
    const email = `policy-app-${seed8}-share@example.com`
    const session = await loginAppViaOtp(clientA, 'miniapp', email)
    expect(session).not.toBeNull()

    // 声明 mobile-app 但仍是 A 设备（设备与 RT 行一致，避免先命中设备不匹配）
    const denied = await refreshNative(clientA, 'mobile-app', session!.refreshToken)
    expect(denied.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH)
    const tableRowsAfterDeny = await activeRows(session!.userId, clientA.deviceId, 'miniapp')
    expect(tableRowsAfterDeny.filter((r) => !r.revoked).map((r) => r.jti)).toEqual([
      session!.refreshToken,
    ])

    await setPolicyColumns('app', 'miniapp', { share_token: true })
    const shared = await refreshNative(clientA, 'mobile-app', session!.refreshToken)
    expect(shared.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(shared.data?.clientType).toBe('miniapp')
    expect(typeof shared.data?.refreshToken).toBe('string')
    expect(shared.data?.refreshToken).not.toBe(session!.refreshToken)
    const active = (await activeRows(session!.userId, clientA.deviceId, 'miniapp')).filter(
      (r) => !r.revoked,
    )
    expect(active).toHaveLength(1)
    expect(active[0]?.client_type).toBe('miniapp')
  })

  it('app 原生 require_cap=true：miniapp 具备 cap-wx 标准 CAP，新登录可满足并落 RT/会话', async () => {
    const email = `policy-app-${seed8}-cap@example.com`
    const baseline = await loginAppViaOtp(clientA, 'miniapp', email)
    expect(baseline).not.toBeNull()

    await setPolicyColumns('app', 'miniapp', { require_cap: true })
    const allowed = await loginAppViaOtp(clientB, 'miniapp', email)
    expect(allowed).not.toBeNull()
    expect(
      (await activeRows(baseline!.userId, clientB.deviceId, 'miniapp')).filter((r) => !r.revoked),
    ).toHaveLength(1)

    await setPolicyColumns('app', 'miniapp', { require_cap: false })
  })

  it('端停用 mid-session：API 停用 admin-desktop 旧 AT 40122；重启后同 AT 20000（版本 +1）', async () => {
    const fixture = statusFixture
    await loginAdmin(clientA, fixture, ClientType.ADMIN_DESKTOP)

    const readRes = await rootClient.root(
      'GET',
      rootClient.apiPath('/system/auth/policy/admin/admin-desktop'),
    )
    expectOk(readRes, 'read desktop policy')
    const before = bodyOf<{ version: number; status: boolean }>(readRes).data
    expect(before.status).toBe(true)

    const reason = `runtime disable ${seed8}`
    const disableRes = await rootClient.root(
      'PATCH',
      rootClient.apiPath('/system/auth/policy/admin/admin-desktop/status'),
      { status: false, expectedVersion: before.version, reason },
    )
    expectOk(disableRes, 'disable admin-desktop via api')
    const disabled = bodyOf<{ version: number; status: boolean }>(disableRes).data
    expect(disabled.status).toBe(false)
    expect(disabled.version).toBe(before.version + 1)

    const blocked = await clientA.root('GET', clientA.apiPath('/auth/permissions'))
    expect(bodyOf(blocked).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    )

    const enableRes = await rootClient.root(
      'PATCH',
      rootClient.apiPath('/system/auth/policy/admin/admin-desktop/status'),
      { status: true, expectedVersion: disabled.version, reason: `${reason} restore` },
    )
    expectOk(enableRes, 're-enable admin-desktop via api')
    expect(bodyOf<{ status: boolean }>(enableRes).data.status).toBe(true)

    expectOk(
      await clientA.root('GET', clientA.apiPath('/auth/permissions')),
      'same AT works after re-enable',
    )
  })

  it('app 端停用 mid-session：既有 RT refresh 40122 不撤销，恢复后同一 RT 可续期', async () => {
    const email = `policy-app-${seed8}-status@example.com`
    const session = await loginAppViaOtp(clientA, 'miniapp', email)
    expect(session).not.toBeNull()

    const beforeRows = await activeRows(session!.userId, clientA.deviceId, 'miniapp')
    const activeBefore = beforeRows.find((r) => !r.revoked)
    expect(activeBefore).toBeDefined()

    await setPolicyColumns('app', 'miniapp', { status: false })
    const denied = await refreshNative(clientA, 'miniapp', session!.refreshToken)
    expect(denied.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
    // 失败无副作用：同一 RT 行仍现役
    expect(
      (await activeRows(session!.userId, clientA.deviceId, 'miniapp')).filter((r) => !r.revoked),
    ).toEqual([activeBefore])

    await setPolicyColumns('app', 'miniapp', { status: true })
    const allowed = await refreshNative(clientA, 'miniapp', session!.refreshToken)
    expect(allowed.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(typeof allowed.data?.refreshToken).toBe('string')
    const activeAfter = (await activeRows(session!.userId, clientA.deviceId, 'miniapp')).filter(
      (r) => !r.revoked,
    )
    expect(activeAfter).toHaveLength(1)
    expect(activeAfter[0]?.jti).not.toBe(activeBefore!.jti)
  })
})
