import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ScenarioAccount, ScenarioPolicyView } from './helpers/auth-scenario-seed'
import type { ServerE2eAuthTokens, ServerE2eHttpResponse } from './helpers/client'
import type { ServerE2eNativeSession } from './helpers/native-client'
import {
  ClientType,
  Realm,
  Role,
  RoleMode,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { generate } from 'otplib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { clearOtpAbuseKeys, readVerifyCode } from './helpers/app-users'
import {
  installScenarioFetchClose,
  loginNativeWithOtp,
  SCENARIO_MENU_NAMES,
  SCENARIO_PERMISSIONS,
  seedAuthScenario,
} from './helpers/auth-scenario-seed'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { nativeCodeOf, ServerE2eNativeClient } from './helpers/native-client'
import { countDevDbRunKeys, createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'
import { clearServerE2eThrottlerState } from './helpers/throttle'

/**
 * 真实场景认证/权限模拟（真实子进程 + 真实 HTTP + 真实 PG/Redis）。
 * 矩阵见 helpers/auth-scenario-seed.ts；覆盖策略矩阵/OPAQUE+OTP+TOTP/跨端拒绝、策略热更新、
 * 角色菜单与数据权限、会话管理。默认 `test:server:e2e` 收集本文件（无需专用 env），也可
 * `pnpm --filter @walnut/server exec vitest run --config ./apps/api/vitest.config.server-e2e.ts <本文件>`。
 */

const identity = serverE2eIdentity()

const CODE = WalnutAdminConstAppResponseCode

interface Envelope<T = unknown> {
  code?: number
  data?: T
}

interface PermissionsPayload {
  permissionStrings: string[]
  permissionMenuTree: MenuNode[]
  permissionRouteTree: MenuNode[]
  keepAliveNames: string[]
  indexMenuName: string
}

interface MenuNode {
  name?: string | null
  children?: MenuNode[] | null
}

interface UserListRow {
  id: string
  userName?: string | null
  roles_count?: number
}

interface UserListPayload {
  data: UserListRow[]
  total: number
}

interface SessionItem {
  sid: string | null
  deviceId: string
  clientType: string
  realm: string
  revokeReason: string | null
  current: boolean
}

function codeOf(response: ServerE2eHttpResponse): number {
  const body = response.body as Envelope | null
  return typeof body?.code === 'number' ? body.code : response.status
}

function expectOk<T = unknown>(response: ServerE2eHttpResponse, label: string): T {
  expect(response.status, `${label} HTTP`).toBe(200)
  expect(codeOf(response), `${label} code（body=${JSON.stringify(response.body)}）`).toBe(
    CODE.SUCCESS,
  )
  return (response.body as Envelope<T>).data as T
}

function expectCode(response: ServerE2eHttpResponse, expected: number, label: string): void {
  expect(response.status, `${label} HTTP`).toBe(200)
  expect(codeOf(response), `${label} code（body=${JSON.stringify(response.body)}）`).toBe(expected)
}

function decodeAt(accessToken: string): Record<string, unknown> {
  return ServerE2eApiClient.decodeAccessToken(accessToken)
}

function collectMenuNames(nodes: MenuNode[] | undefined | null): Set<string> {
  const names = new Set<string>()
  const visit = (items: MenuNode[] | undefined | null): void => {
    if (!Array.isArray(items)) {
      return
    }
    for (const item of items) {
      if (typeof item.name === 'string' && item.name !== '') {
        names.add(item.name)
      }
      visit(item.children)
    }
  }
  visit(nodes)
  return names
}

function permissionStringsOf(payload: PermissionsPayload): string[] {
  return payload.permissionStrings.filter((item): item is string => typeof item === 'string')
}

function expectNativeOk(response: ServerE2eHttpResponse, label: string): unknown {
  expect(response.status, `${label} HTTP`).toBe(200)
  expect(nativeCodeOf(response), `${label} code`).toBe(CODE.SUCCESS)
  return (response.body as Envelope).data
}

function expectNativeCode(response: ServerE2eHttpResponse, expected: number, label: string): void {
  expect(response.status, `${label} HTTP`).toBe(200)
  expect(nativeCodeOf(response), `${label} code`).toBe(expected)
}

describe('真实场景认证与权限模拟（seeded matrix + 真实 HTTP）', () => {
  let pg: Client
  let redis: RedisClientType
  let matrix: Awaited<ReturnType<typeof seedAuthScenario>>
  let restoreFetch: (() => void) | null = null

  type WebClientType = 'admin-web' | 'admin-desktop'
  const webSlotClients = new Map<number, ServerE2eApiClient>()
  const cachedWebLogins = new Map<
    string,
    { client: ServerE2eApiClient; tokens: ServerE2eAuthTokens }
  >()

  async function createWebClient(): Promise<ServerE2eApiClient> {
    return ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
      forwardedFor: matrix.nextForwardedFor(),
    })
  }

  /** 复用的浏览器设备槽：设备 / CAP / 签名握手只做一次（每次新建设备 ~秒级） */
  async function getWebSlot(slot: number): Promise<ServerE2eApiClient> {
    const existing = webSlotClients.get(slot)
    if (existing !== undefined) {
      return existing
    }
    const created = await createWebClient()
    webSlotClients.set(slot, created)
    return created
  }

  /** 清掉槽位上的旧会话（真实 signout；失败不阻塞，新登录会覆盖 RT cookie） */
  async function clearWebSlot(slot: number): Promise<ServerE2eApiClient> {
    const client = await getWebSlot(slot)
    if (client.authTokens !== null) {
      client.setAuth(null)
      try {
        await client.request({ method: 'POST', path: '/auth/signout', sign: false })
      } catch {
        // 旧会话可能已过期/被替换；忽略清理失败
      }
      client.setAuth(null)
    }
    return client
  }

  function clientTypeHeaders(clientType: WebClientType): Record<string, string> {
    return clientType === ClientType.ADMIN_WEB ? {} : { 'x-client-type': clientType }
  }

  async function sendVerifyOtpWeb(
    client: ServerE2eApiClient,
    email: string,
    clientType: WebClientType,
  ): Promise<{ code: number; data?: { accessToken?: string; sessionKey?: string } }> {
    await clearOtpAbuseKeys(redis, identity)
    const headers = clientTypeHeaders(clientType)
    const send = await client.anon(
      'POST',
      '/auth/otp/send',
      { type: 'email', identifier: email },
      headers,
    )
    if (codeOf(send) !== CODE.SUCCESS) {
      return { code: codeOf(send) }
    }
    const verifyCode = await readVerifyCode(
      redis,
      identity,
      `AUTH:VERIFY_CODE:visitor:login:${email}`,
    )
    const verify = await client.anon(
      'POST',
      '/auth/otp/verify',
      { type: 'email', identifier: email, verifyCode },
      headers,
    )
    const body = verify.body as Envelope<{ accessToken?: string; sessionKey?: string }>
    if (
      body.code !== CODE.SUCCESS ||
      typeof body.data?.accessToken !== 'string' ||
      typeof body.data?.sessionKey !== 'string'
    ) {
      return { code: typeof body.code === 'number' ? body.code : verify.status }
    }
    client.setAuth({ accessToken: body.data.accessToken, sessionKey: body.data.sessionKey })
    return { code: body.code, data: body.data }
  }

  async function loginWebOtp(
    account: Pick<ScenarioAccount, 'userId' | 'mfaSetup'> & { email: string },
    options: { slot?: number; clientType?: WebClientType } = {},
  ): Promise<{ client: ServerE2eApiClient; tokens: ServerE2eAuthTokens }> {
    const client = await clearWebSlot(options.slot ?? 0)
    const result = await sendVerifyOtpWeb(
      client,
      account.email,
      options.clientType ?? ClientType.ADMIN_WEB,
    )
    if (result.code !== CODE.SUCCESS || client.authTokens === null) {
      throw new Error(`[auth-scenario] web OTP 登录失败：code=${result.code}`)
    }
    if (account.mfaSetup) {
      await matrix.trustDevice(account.userId, client.serverDeviceId)
      await client.refresh()
    }
    return { client, tokens: client.authTokens }
  }

  async function attemptWebOtpLogin(
    client: ServerE2eApiClient,
    email: string,
    clientType: WebClientType,
  ): Promise<{ code: number; tokens: ServerE2eAuthTokens | null }> {
    client.setAuth(null)
    const result = await sendVerifyOtpWeb(client, email, clientType)
    if (result.code !== CODE.SUCCESS || client.authTokens === null) {
      return { code: result.code, tokens: null }
    }
    return { code: result.code, tokens: client.authTokens }
  }

  /** 用 RT cookie 轮换 AT（不依赖旧 AT 是否已因 av bump 失效） */
  async function refreshWebWithCookie(
    client: ServerE2eApiClient,
  ): Promise<{ accessToken: string; clientType?: string }> {
    const sessionKey = client.authTokens?.sessionKey ?? ''
    client.setAuth(null)
    const response = await client.request({ method: 'POST', path: '/auth/refresh', sign: false })
    const data = expectOk<{ accessToken: string; clientType?: string }>(response, 'refresh via RT')
    client.setAuth({ accessToken: data.accessToken, sessionKey })
    return data
  }

  async function loginWeb(
    account: Pick<
      ScenarioAccount,
      'key' | 'userId' | 'userName' | 'password' | 'mfaSetup' | 'email'
    >,
    options: {
      clientType?: WebClientType
      trustDevice?: boolean
      slot?: number
      cache?: boolean
    } = {},
  ): Promise<{ client: ServerE2eApiClient; tokens: ServerE2eAuthTokens }> {
    const clientType = options.clientType ?? ClientType.ADMIN_WEB
    const cacheKey = `${account.key}:${clientType}`
    if (options.cache === true) {
      const cached = cachedWebLogins.get(cacheKey)
      if (cached !== undefined && cached.client.authTokens !== null) {
        return cached
      }
    }

    if (account.email !== undefined && account.password === '') {
      const result = await loginWebOtp(
        { userId: account.userId, mfaSetup: account.mfaSetup, email: account.email },
        { slot: options.slot, clientType },
      )
      if (options.cache === true) {
        cachedWebLogins.set(cacheKey, result)
      }
      return result
    }

    const client = await clearWebSlot(options.slot ?? 0)
    await client.loginWithOpaque({
      userName: account.userName,
      password: account.password,
      ...(clientType === ClientType.ADMIN_WEB ? {} : { clientTypeHeader: clientType }),
    })
    const shouldTrust = options.trustDevice ?? account.mfaSetup
    if (shouldTrust) {
      await matrix.trustDevice(account.userId, client.serverDeviceId)
      await client.refresh()
    }
    const tokens = client.authTokens
    if (tokens === null) {
      throw new Error(`[auth-scenario] ${account.userName} 登录后缺少 tokens`)
    }
    const result = { client, tokens }
    if (options.cache === true) {
      cachedWebLogins.set(cacheKey, result)
    }
    return result
  }

  async function loginNative(
    identifier: string,
    clientType: 'miniapp' | 'mobile-app',
  ): Promise<{
    client: ServerE2eNativeClient
    session: ServerE2eNativeSession
    payload: Record<string, unknown>
  }> {
    const result = await loginNativeWithOtp({
      identity,
      redis,
      identifier,
      clientType,
      forwardedFor: matrix.nextForwardedFor(),
    })
    return { client: result.client, session: result.session, payload: result.payload }
  }

  async function webPermissions(client: ServerE2eApiClient): Promise<PermissionsPayload> {
    const response = await client.root('GET', '/auth/permissions')
    return expectOk<PermissionsPayload>(response, 'GET /auth/permissions')
  }

  async function nativePermissions(client: ServerE2eNativeClient): Promise<PermissionsPayload> {
    const response = await client.signed('GET', '/auth/permissions')
    expectNativeOk(response, 'native GET /auth/permissions')
    const data = (response.body as Envelope<PermissionsPayload>).data
    if (data === undefined) {
      throw new Error('[auth-scenario] native GET /auth/permissions 缺少 data')
    }
    return data
  }

  async function listUsers(client: ServerE2eApiClient): Promise<UserListPayload> {
    const response = await client.root('POST', '/system/user/list', {
      page: { page: 1, pageSize: 100 },
      sort: [{ field: 'createdAt', order: 'ascend', priority: 1 }],
    })
    return expectOk<UserListPayload>(response, 'POST /system/user/list')
  }

  async function activeRtCount(
    userId: string,
    filter: { clientType?: string } = {},
  ): Promise<number> {
    const params: unknown[] = [userId]
    let sql = `SELECT count(*)::int AS count
                 FROM auth_refresh_token
                WHERE user_id = $1 AND revoked = false`
    if (filter.clientType !== undefined) {
      params.push(filter.clientType)
      sql += ` AND client_type = $${params.length}`
    }
    const result = await pg.query<{ count: number }>(sql, params)
    return result.rows[0]?.count ?? 0
  }

  async function revokeAllSessions(client: ServerE2eApiClient): Promise<number> {
    const response = await client.root('POST', '/auth/sessions/revoke-all', {
      keepCurrent: false,
    })
    const data = expectOk<{ revoked: number }>(response, 'POST /auth/sessions/revoke-all')
    return data.revoked
  }

  beforeAll(async () => {
    restoreFetch = installScenarioFetchClose()
    pg = await createHarnessPgClient()
    redis = await createHarnessRedisClient()
    matrix = await seedAuthScenario({ identity, pg, redis })
  })

  // v3-only 后每次新登录都要登记 sk1（challenge/register 各 20 次/60s/IP）；本 spec 跨用例复用
  // 少数设备槽 IP，登录数 30+ → 桶会在后段打满（42900 → 退 v3-pre → 40126 mfa_not_pending）。
  // 与 integration spec 的 clearThrottlerState 同口径，每用例前清本轮限流桶（不碰业务数据）。
  beforeEach(async () => {
    await clearServerE2eThrottlerState(redis, identity.cachePrefix)
  })

  afterEach(async () => {
    if (matrix === undefined) return
    const failures: string[] = []
    try {
      await matrix.restorePolicies()
    } catch (error) {
      failures.push(`策略还原失败：${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      await matrix.restoreSettings()
    } catch (error) {
      failures.push(`设置还原失败：${error instanceof Error ? error.message : String(error)}`)
    }
    if (failures.length > 0) {
      throw new Error(
        `[auth-permission-real-scenario] afterEach 还原失败：\n- ${failures.join('\n- ')}`,
      )
    }
  })

  afterAll(async () => {
    const failures: string[] = []

    try {
      await matrix?.cleanup()
    } catch (error) {
      failures.push(`矩阵 cleanup 失败：${error instanceof Error ? error.message : String(error)}`)
    }

    try {
      restoreFetch?.()
      restoreFetch = null
    } catch (error) {
      failures.push(`还原 fetch 失败：${error instanceof Error ? error.message : String(error)}`)
    }

    try {
      await pg?.end()
    } catch (error) {
      failures.push(`关闭 PG 失败：${error instanceof Error ? error.message : String(error)}`)
    }

    try {
      await redis?.quit()
    } catch (error) {
      failures.push(`关闭 Redis 失败：${error instanceof Error ? error.message : String(error)}`)
    }

    expect(await countDevDbRunKeys(identity.runId), 'dev Redis DB0 不得出现本 run 键').toBe(0)

    if (failures.length > 0) {
      throw new Error(`[auth-permission-real-scenario] afterAll 失败：\n- ${failures.join('\n- ')}`)
    }
  })

  // ═════════════════════════════════════════════════════════════════════════
  // 1. 策略基线矩阵 + 策略管理面权限边界
  // ═════════════════════════════════════════════════════════════════════════
  describe('客户端策略矩阵（realm × clientType）', () => {
    it('root 读取策略列表：8 个 (realm, clientType) 组合、默认值 / 生效来源 / 版本齐全', async () => {
      const response = await matrix.rootClient.root('GET', '/system/auth/policy')
      const list = expectOk<{ data: ScenarioPolicyView[]; total: number }>(
        response,
        'GET /system/auth/policy',
      )

      const expectedKeys = [Realm.ADMIN, Realm.APP].flatMap((realm) =>
        [
          ClientType.ADMIN_WEB,
          ClientType.ADMIN_DESKTOP,
          ClientType.MINIAPP,
          ClientType.MOBILE_APP,
        ].map((clientType) => `${realm}:${clientType}`),
      )
      expect(list.total).toBe(expectedKeys.length)
      expect(list.data.map((item) => `${item.realm}:${item.clientType}`)).toEqual(expectedKeys)

      const seededRows = new Set([
        'admin:admin-web',
        'admin:admin-desktop',
        'admin:miniapp',
        'admin:mobile-app',
        'app:admin-web',
        'app:admin-desktop',
        'app:miniapp',
        'app:mobile-app',
      ])

      for (const item of list.data) {
        const key = `${item.realm}:${item.clientType}`
        const isAdminNative =
          item.realm === Realm.ADMIN &&
          (item.clientType === ClientType.MINIAPP || item.clientType === ClientType.MOBILE_APP)

        expect(item.maxSessions, key).toBe(5)
        expect(item.allowConcurrent, key).toBe(true)
        expect(item.shareToken, key).toBe(false)
        expect(item.replaceScope, key).toBe('same_client')
        expect(item.requireDevice, key).toBe(true)
        expect(item.requireSign, key).toBe(true)
        // miniapp 经 WXWebAssembly（cap-wx）走标准 CAP；四端默认均 requireCap=true
        expect(item.requireCap, key).toBe(true)
        // admin 原生载体受 realm floor 约束必须要求 MFA；其余默认不要求
        expect(item.requireMfa, key).toBe(isAdminNative)
        expect(item.absoluteTtlSeconds, key).toBe(item.realm === Realm.ADMIN ? 604800 : 2592000)

        // 默认同端新设备登录替换旧会话（replace / same_client）。
        // app×miniapp 行显式 replace（179349）；其余行 on_new_login=NULL 继承该默认。
        expect(item.onNewLogin, key).toBe('replace')

        if (seededRows.has(key)) {
          expect(item.sources.status, key).toBe('row')
          expect(item.version, key).toBeGreaterThanOrEqual(1)
          expect(item.updatedAt, key).not.toBeNull()
        } else {
          expect(item.sources.status, key).toBe('default')
          expect(item.version, key).toBe(0)
          expect(item.updatedAt, key).toBeNull()
          expect(item.sources.maxSessions, key).toBe('default')
        }
      }

      const detail = await matrix.readPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)
      expect(detail).toMatchObject({
        realm: 'admin',
        clientType: 'admin-web',
        maxSessions: 5,
        status: true,
        sources: { maxSessions: 'default', shareToken: 'default' },
      })
    })

    it('策略管理面权限边界：受限委派可读不可写、visitor/零权限 40105', async () => {
      const delegated = await loginWeb(matrix.accounts.delegated, { slot: 10, cache: true })
      const current = await matrix.readPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)

      expectOk(
        await delegated.client.root(
          'GET',
          `/system/auth/policy/${Realm.ADMIN}/${ClientType.ADMIN_WEB}`,
        ),
        'delegated GET policy detail',
      )
      expectCode(
        await delegated.client.root('GET', '/system/auth/policy'),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'delegated GET policy list（缺 policy:list）',
      )
      expectCode(
        await delegated.client.root(
          'PATCH',
          `/system/auth/policy/${Realm.ADMIN}/${ClientType.ADMIN_WEB}`,
          {
            maxSessions: 5,
            expectedVersion: current.version,
            reason: 'delegated should not patch policy',
          },
        ),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'delegated PATCH policy（缺 policy:update）',
      )
      const after = await matrix.readPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)
      expect(after.version, '被拒的 PATCH 不得推进版本').toBe(current.version)

      const visitor = await loginWeb(matrix.accounts.visitorOnly, { slot: 0 })
      expectCode(
        await visitor.client.root('GET', '/system/auth/policy'),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'visitor GET policy list',
      )
      expectCode(
        await visitor.client.root(
          'GET',
          `/system/auth/policy/${Realm.ADMIN}/${ClientType.ADMIN_WEB}`,
        ),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'visitor GET policy detail',
      )

      const zero = await loginWeb(matrix.accounts.zeroPermission, { slot: 0 })
      expectCode(
        await zero.client.root('GET', '/system/auth/policy'),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'zero GET policy list',
      )
    })
  })

  // ═════════════════════════════════════════════════════════════════════════
  // 2. admin realm 密码登录 / MFA 挑战
  // ═════════════════════════════════════════════════════════════════════════
  describe('admin realm：OPAQUE 登录 / 刷新 / MFA 挑战', () => {
    it('root 已登录并具备 admin-web AT；developer / admin 可登录并访问 /auth/permissions', async () => {
      const rootTokens = matrix.rootClient.authTokens
      expect(rootTokens).not.toBeNull()
      const rootPayload = decodeAt(rootTokens!.accessToken)
      expect(rootPayload.realm).toBe(Realm.ADMIN)
      expect(rootPayload.ct).toBe(ClientType.ADMIN_WEB)
      expect(rootPayload.roleNames).toContain(Role.ROOT)
      expect(rootPayload.mfaSetup).toBe(true)
      expect(rootPayload.mfaVerified).toBe(true)

      const developer = await loginWeb(matrix.accounts.developer, { slot: 0 })
      const devPayload = decodeAt(developer.tokens.accessToken)
      expect(devPayload.realm).toBe(Realm.ADMIN)
      expect(devPayload.ct).toBe(ClientType.ADMIN_WEB)
      expect(devPayload.roleNames).toContain(Role.DEVELOPER)
      expect(devPayload.mfaVerified).toBe(true)
      expect((await webPermissions(developer.client)).permissionMenuTree.length).toBeGreaterThan(0)

      // admin 账号首次登录走未信任设备：40115 挑战 → 可信设备刷新 → 20000
      const admin = await loginWeb(matrix.accounts.admin, {
        trustDevice: false,
        slot: 0,
      })
      const adminPayload = decodeAt(admin.tokens.accessToken)
      expect(adminPayload.realm).toBe(Realm.ADMIN)
      expect(adminPayload.roleNames).toContain(Role.ADMIN)
      expect(adminPayload.mfaSetup).toBe(true)
      expect(adminPayload.mfaVerified).toBe(false)
      expectCode(
        await admin.client.root('GET', '/auth/permissions'),
        CODE.UNAUTHORIZED_MFA_VERIFY_FAILED,
        'untrusted admin-web device',
      )

      await matrix.trustDevice(matrix.accounts.admin.userId, admin.client.serverDeviceId)
      await admin.client.refresh()
      const trustedPayload = decodeAt(admin.client.authTokens!.accessToken)
      expect(trustedPayload.mfaVerified).toBe(true)
      const adminPermissions = await webPermissions(admin.client)
      expect(Array.isArray(adminPermissions.permissionStrings)).toBe(true)

      const cookieBefore = admin.client.cookieValue('RT_JTI')
      expect(cookieBefore).toBeDefined()
      const refreshed = await admin.client.root('POST', '/auth/refresh')
      const refreshedData = expectOk<{ accessToken: string; clientType: string }>(
        refreshed,
        'admin-web refresh',
      )
      expect(typeof refreshedData.accessToken).toBe('string')
      expect(refreshedData.clientType).toBe(ClientType.ADMIN_WEB)
      expect(Object.hasOwn(refreshedData, 'refreshToken')).toBe(false)
      expect(admin.client.cookieValue('RT_JTI')).not.toBe(cookieBefore)
      admin.client.setAuth({
        accessToken: refreshedData.accessToken,
        sessionKey: admin.tokens.sessionKey,
      })
      expect((await webPermissions(admin.client)).permissionStrings.length).toBeGreaterThan(0)
    })

    it('admin-desktop：AT ct / RT 行 / 响应体无 refreshToken 四方一致', async () => {
      const desktop = await loginWeb(matrix.accounts.admin, {
        clientType: ClientType.ADMIN_DESKTOP,
        slot: 0,
      })
      const payload = decodeAt(desktop.tokens.accessToken)
      expect(payload.realm).toBe(Realm.ADMIN)
      expect(payload.ct).toBe(ClientType.ADMIN_DESKTOP)
      expect(payload.mfaVerified).toBe(true)
      expect((await webPermissions(desktop.client)).permissionStrings.length).toBeGreaterThan(0)

      const rows = await pg.query<{ client_type: string; realm: string; revoked: boolean }>(
        `SELECT client_type, realm, revoked
           FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND revoked = false
          ORDER BY id`,
        [matrix.accounts.admin.userId, desktop.client.serverDeviceId],
      )
      expect(rows.rows).toEqual([
        { client_type: ClientType.ADMIN_DESKTOP, realm: Realm.ADMIN, revoked: false },
      ])

      const cookieBefore = desktop.client.cookieValue('RT_JTI')
      const refreshed = await desktop.client.root('POST', '/auth/refresh', undefined, {
        'x-client-type': ClientType.ADMIN_DESKTOP,
      })
      const data = expectOk<{ accessToken: string; clientType: string }>(
        refreshed,
        'admin-desktop refresh',
      )
      expect(data.clientType).toBe(ClientType.ADMIN_DESKTOP)
      expect(Object.hasOwn(data, 'refreshToken')).toBe(false)
      expect(desktop.client.cookieValue('RT_JTI')).not.toBe(cookieBefore)
    })
  })

  // ═════════════════════════════════════════════════════════════════════════
  // 3. 原生载体：admin OTP + MFA；app OTP + 签名握手 + body RT
  // ═════════════════════════════════════════════════════════════════════════
  describe('原生载体（miniapp / mobile-app）', () => {
    it('admin 账号 miniapp OTP → 40115 → 真实 TOTP verify → 业务端点 20000', async () => {
      const login = await loginNative(matrix.adminNative.email, 'miniapp')
      expect(login.payload.userId).toBe(matrix.adminNative.userId)
      expect(login.payload.realm).toBe(Realm.ADMIN)
      expect(login.payload.ct).toBe(ClientType.MINIAPP)
      expect(login.payload.mfaSetup).toBe(true)
      expect(login.payload.mfaVerified).toBe(false)

      await login.client.ensureSignHandshake()
      expectNativeCode(
        await login.client.signed('GET', '/auth/permissions'),
        CODE.UNAUTHORIZED_MFA_VERIFY_FAILED,
        'admin miniapp MFA 未完成',
      )

      const code = await generate({ strategy: 'totp', secret: matrix.adminNative.totpSecret })
      const verified = await login.client.signed(
        'POST',
        '/system/user/mfa/totp/verify',
        { code, trusted: true },
        { 'x-refresh-token': login.session.refreshToken },
      )
      const verifiedData = expectNativeOk(verified, 'admin miniapp TOTP verify') as {
        accessToken?: string
        refreshToken?: string
        clientType?: string
      }
      expect(verifiedData.clientType).toBe(ClientType.MINIAPP)
      expect(typeof verifiedData.accessToken).toBe('string')
      expect(typeof verifiedData.refreshToken).toBe('string')
      expect(verifiedData.refreshToken).not.toBe(login.session.refreshToken)

      const nextPayload = decodeAt(verifiedData.accessToken ?? '')
      expect(nextPayload.realm).toBe(Realm.ADMIN)
      expect(nextPayload.ct).toBe(ClientType.MINIAPP)
      login.client.setSession({
        accessToken: verifiedData.accessToken ?? '',
        sessionKey: login.session.sessionKey,
        refreshToken: verifiedData.refreshToken ?? '',
      })
      expectNativeCode(
        await login.client.signed('GET', '/auth/permissions'),
        CODE.SUCCESS,
        'admin miniapp after TOTP GET permissions',
      )
      expectNativeCode(
        await login.client.signed('GET', '/system/user/me/profile'),
        CODE.SUCCESS,
        'admin miniapp after TOTP GET profile',
      )
    })

    it('admin 账号 mobile-app OTP → 40115 → 可信设备 body RT refresh → 20000', async () => {
      const login = await loginNative(matrix.adminNative.email, 'mobile-app')
      expect(login.payload.realm).toBe(Realm.ADMIN)
      expect(login.payload.ct).toBe(ClientType.MOBILE_APP)
      expect(login.payload.mfaSetup).toBe(true)
      expect(login.payload.mfaVerified).toBe(false)

      await login.client.ensureSignHandshake()
      expectNativeCode(
        await login.client.signed('GET', '/auth/permissions'),
        CODE.UNAUTHORIZED_MFA_VERIFY_FAILED,
        'admin mobile-app MFA 未完成',
      )

      await matrix.trustDevice(matrix.adminNative.userId, login.client.serverDeviceId)
      const rotated = await login.client.refresh()
      expect(rotated.accessToken).not.toBe(login.session.accessToken)
      expect(rotated.refreshToken).not.toBe(login.session.refreshToken)
      const nextPayload = decodeAt(rotated.accessToken)
      expect(nextPayload.realm).toBe(Realm.ADMIN)
      expect(nextPayload.ct).toBe(ClientType.MOBILE_APP)
      expect(nextPayload.mfaVerified).toBe(true)
      expectNativeCode(
        await login.client.signed('GET', '/auth/permissions'),
        CODE.SUCCESS,
        'admin mobile-app trusted refresh permissions',
      )
    })

    it('app 账号 OTP 登录：miniapp / mobile-app 各自 AT / 签名握手 / body RT 刷新', async () => {
      const mini = await loginNative(matrix.appUser.email, 'miniapp')
      expect(mini.payload.userId).toBe(matrix.appUser.userId)
      expect(mini.payload.realm).toBe(Realm.APP)
      expect(mini.payload.ct).toBe(ClientType.MINIAPP)
      expect(mini.payload.mfaSetup).toBe(false)
      await mini.client.ensureSignHandshake()
      const miniPermissions = await nativePermissions(mini.client)
      expect(Array.isArray(miniPermissions.permissionStrings)).toBe(true)
      expect(Array.isArray(miniPermissions.permissionMenuTree)).toBe(true)
      expectNativeCode(
        await mini.client.signed('GET', '/system/user/me/profile'),
        CODE.SUCCESS,
        'app miniapp signed profile',
      )

      const mobile = await loginNative(matrix.appUser.email, 'mobile-app')
      expect(mobile.payload.userId).toBe(matrix.appUser.userId)
      expect(mobile.payload.realm).toBe(Realm.APP)
      expect(mobile.payload.ct).toBe(ClientType.MOBILE_APP)
      await mobile.client.ensureSignHandshake()
      expectNativeCode(
        await mobile.client.signed('GET', '/auth/permissions'),
        CODE.SUCCESS,
        'app mobile-app signed permissions',
      )
      const rotated = await mobile.client.refresh()
      expect(rotated.refreshToken).not.toBe(mobile.session.refreshToken)
      expect(mobile.client.currentSession?.refreshToken).toBe(rotated.refreshToken)
      expect(decodeAt(rotated.accessToken).realm).toBe(Realm.APP)
      expect(decodeAt(rotated.accessToken).ct).toBe(ClientType.MOBILE_APP)
      expectNativeCode(
        await mobile.client.signed('GET', '/auth/permissions'),
        CODE.SUCCESS,
        'app mobile-app after refresh signed permissions',
      )
      expect(
        await activeRtCount(matrix.appUser.userId, { clientType: ClientType.MOBILE_APP }),
      ).toBe(1)
    })
  })

  // ═════════════════════════════════════════════════════════════════════════
  // 4. 跨 realm / 跨端误用拒绝码
  // ═════════════════════════════════════════════════════════════════════════
  describe('跨 realm / 跨端误用拒绝', () => {
    it('app 用户标识走 admin-web OTP → 20000（app 会话），且不新建用户', async () => {
      const before = await pg.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sys_user',
      )
      const web = await clearWebSlot(0)
      await clearOtpAbuseKeys(redis, identity)
      const send = await web.anon('POST', '/auth/otp/send', {
        type: 'email',
        identifier: matrix.appUser.email,
      })
      expectOk(send, 'app identifier OTP send via admin-web')
      const code = await readVerifyCode(
        redis,
        identity,
        `AUTH:VERIFY_CODE:visitor:login:${matrix.appUser.email}`,
      )
      const verify = await web.anon('POST', '/auth/otp/verify', {
        type: 'email',
        identifier: matrix.appUser.email,
        verifyCode: code,
      })
      expectOk(verify, 'app OTP verify via admin-web')
      expectOk(await web.anon('POST', '/auth/signout'), 'app admin-web signout')
      const after = await pg.query<{ count: number }>('SELECT count(*)::int AS count FROM sys_user')
      expect(after.rows[0]?.count).toBe(before.rows[0]?.count)
    })

    it('admin 账号 OPAQUE 入口：miniapp / mobile-app → 40122，非法 clientType → 40099', async () => {
      const probe = await clearWebSlot(0)
      for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP]) {
        const attempt = await probe.attemptOpaqueLogin({
          userName: matrix.accounts.admin.userName,
          password: matrix.accounts.admin.password,
          clientTypeHeader: clientType,
        })
        expect(attempt.code, `OPAQUE login clientType=${clientType}`).toBe(
          CODE.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
        )
        expect(attempt.tokens).toBeNull()
      }
      const invalid = await probe.attemptOpaqueLogin({
        userName: matrix.accounts.admin.userName,
        password: matrix.accounts.admin.password,
        clientTypeHeader: 'smart-fridge',
      })
      expect(invalid.code).toBe(CODE.BAD_REQUEST_DATA_ERROR)
      expect(invalid.tokens).toBeNull()
    })

    it('admin-web RT 用 admin-desktop 声明 refresh → 40121 且不轮换；shareToken=true 放行', async () => {
      const login = await loginWeb(matrix.accounts.policyUser, { slot: 0 })
      const client = login.client
      expect(await activeRtCount(matrix.accounts.policyUser.userId)).toBe(1)
      const cookieBefore = client.cookieValue('RT_JTI')
      const cookieBeforeValue = cookieBefore

      const denied = await client.root('POST', '/auth/refresh', undefined, {
        'x-client-type': ClientType.ADMIN_DESKTOP,
      })
      expectCode(denied, CODE.UNAUTHORIZED_CLIENT_MISMATCH, 'cross-client refresh declaration')
      expect(client.cookieValue('RT_JTI')).toBe(cookieBeforeValue)
      expect(await activeRtCount(matrix.accounts.policyUser.userId)).toBe(1)
      expectOk(
        await client.root('GET', '/auth/permissions'),
        'session alive after rejected refresh',
      )

      try {
        const patched = await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_WEB, {
          shareToken: true,
        })
        const view = expectOk<ScenarioPolicyView>(patched, 'PATCH shareToken=true')
        expect(view.shareToken).toBe(true)
        expect(view.sources.shareToken).toBe('row')

        const allowed = await client.root('POST', '/auth/refresh', undefined, {
          'x-client-type': ClientType.ADMIN_DESKTOP,
        })
        const data = expectOk<{ accessToken: string; clientType: string }>(
          allowed,
          'cross-client refresh with shareToken',
        )
        expect(data.clientType).toBe(ClientType.ADMIN_WEB)
        expect(Object.hasOwn(data, 'refreshToken')).toBe(false)
        expect(client.cookieValue('RT_JTI')).not.toBe(cookieBeforeValue)
        expect(await activeRtCount(matrix.accounts.policyUser.userId)).toBe(1)
      } finally {
        await matrix.resetPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)
      }
      const reset = await matrix.readPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)
      expect(reset.shareToken).toBe(false)
      expect(reset.sources.shareToken).toBe('default')
      await revokeAllSessions(client)
    })

    it('app mobile-app RT 声明 miniapp refresh → 40121（不轮换）', async () => {
      const mobile = await loginNative(matrix.appUser.email, 'mobile-app')
      const beforeRows = await activeRtCount(matrix.appUser.userId, {
        clientType: ClientType.MOBILE_APP,
      })
      const denied = await mobile.client.anon(
        'POST',
        '/auth/refresh',
        {
          refreshToken: mobile.session.refreshToken,
          clientType: ClientType.MINIAPP,
        },
        { 'x-client-type': ClientType.MINIAPP },
      )
      expectNativeCode(denied, CODE.UNAUTHORIZED_CLIENT_MISMATCH, 'app cross-client refresh')
      expect(
        await activeRtCount(matrix.appUser.userId, { clientType: ClientType.MOBILE_APP }),
      ).toBe(beforeRows)
    })
  })

  // ═════════════════════════════════════════════════════════════════════════
  // 5. 策略热更新：停用/启用、onNewLogin / maxSessions / 校验、requireMfa/Cap、TTL
  // ═════════════════════════════════════════════════════════════════════════
  describe('端策略热更新与执行', () => {
    it('停用 admin-desktop：旧 AT 40122、新登录 40122；重新启用后旧 AT 恢复 20000；当前端自锁 40099', async () => {
      const login = await loginWeb(matrix.accounts.policyUser, {
        clientType: ClientType.ADMIN_DESKTOP,
        slot: 0,
      })
      const client = login.client
      expectOk(await client.root('GET', '/auth/permissions'), 'desktop baseline permission')

      try {
        const disabled = await matrix.setPolicyStatus(Realm.ADMIN, ClientType.ADMIN_DESKTOP, false)
        expect(expectOk<ScenarioPolicyView>(disabled, 'disable admin-desktop').status).toBe(false)

        expectCode(
          await client.root('GET', '/auth/permissions'),
          CODE.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
          'disabled endpoint old AT',
        )

        const fresh = await clearWebSlot(1)
        const attempt = await attemptWebOtpLogin(
          fresh,
          matrix.accounts.policyUser.email ?? '',
          ClientType.ADMIN_DESKTOP,
        )
        expect(attempt.code).toBe(CODE.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
        expect(attempt.tokens).toBeNull()

        const enabled = await matrix.setPolicyStatus(Realm.ADMIN, ClientType.ADMIN_DESKTOP, true)
        expect(expectOk<ScenarioPolicyView>(enabled, 'enable admin-desktop').status).toBe(true)
        expectOk(await client.root('GET', '/auth/permissions'), 'same AT recovers after re-enable')

        const current = await matrix.readPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)
        const selfLock = await matrix.rootClient.root(
          'PATCH',
          `/system/auth/policy/${Realm.ADMIN}/${ClientType.ADMIN_WEB}/status`,
          {
            status: false,
            expectedVersion: current.version,
            reason: 'self-lock must be rejected',
          },
        )
        expectCode(selfLock, CODE.BAD_REQUEST_DATA_ERROR, 'disable current endpoint self-lock')
        expect((await matrix.readPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)).status).toBe(true)
      } finally {
        await matrix.resetPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)
        await revokeAllSessions(client)
      }
    })

    it('onNewLogin 默认 replace / 显式 reject / allowConcurrent=false / replace same_client / replace all_clients / allow+maxSessions', async () => {
      const policyEmail = matrix.accounts.policyUser.email ?? ''
      try {
        // ── 默认 replace(same_client)：同端新设备登录成功、旧设备被替换撤销 ──
        const first = await loginWeb(matrix.accounts.policyUser, {
          clientType: ClientType.ADMIN_DESKTOP,
          slot: 0,
        })
        const originalTokens = first.tokens
        const second = await loginWeb(matrix.accounts.policyUser, {
          clientType: ClientType.ADMIN_DESKTOP,
          slot: 1,
        })
        expect(second.tokens.accessToken).not.toBe(originalTokens.accessToken)
        first.client.setAuth(originalTokens)
        expectCode(
          await first.client.root('GET', '/auth/permissions'),
          CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
          'replaced first device old AT',
        )
        expectOk(
          await second.client.root('GET', '/auth/permissions'),
          'second device new session alive',
        )
        expect(
          await activeRtCount(matrix.accounts.policyUser.userId, {
            clientType: ClientType.ADMIN_DESKTOP,
          }),
        ).toBe(1)
        await revokeAllSessions(second.client)

        // ── 显式 reject：同设备重登 40109，旧会话仍可用（40109 旧流程保留为策略选项）──
        expectOk(
          await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
            onNewLogin: 'reject',
          }),
          'patch explicit reject',
        )
        const rejectFirst = await loginWeb(matrix.accounts.policyUser, {
          clientType: ClientType.ADMIN_DESKTOP,
          slot: 0,
        })
        const rejectTokens = rejectFirst.tokens
        const duplicate = await attemptWebOtpLogin(
          rejectFirst.client,
          policyEmail,
          ClientType.ADMIN_DESKTOP,
        )
        expect(duplicate.code).toBe(CODE.UNAUTHORIZED_DUPLICATE_AUTH)
        expect(duplicate.tokens).toBeNull()
        rejectFirst.client.setAuth(rejectTokens)
        expectOk(
          await rejectFirst.client.root('GET', '/auth/permissions'),
          'original session alive',
        )
        expect(
          await activeRtCount(matrix.accounts.policyUser.userId, {
            clientType: ClientType.ADMIN_DESKTOP,
          }),
        ).toBe(1)
        await revokeAllSessions(rejectFirst.client)

        // ── allowConcurrent=false（显式 reject 下）：第二台设备登录 40109 ──
        const noConcurrent = await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
          allowConcurrent: false,
        })
        expect(
          expectOk<ScenarioPolicyView>(noConcurrent, 'allowConcurrent=false').allowConcurrent,
        ).toBe(false)
        const c1 = await loginWeb(matrix.accounts.policyUser, {
          clientType: ClientType.ADMIN_DESKTOP,
          slot: 0,
        })
        const probe = await clearWebSlot(1)
        const c2Attempt = await attemptWebOtpLogin(probe, policyEmail, ClientType.ADMIN_DESKTOP)
        expect(c2Attempt.code).toBe(CODE.UNAUTHORIZED_DUPLICATE_AUTH)
        expect(c2Attempt.tokens).toBeNull()
        expect(
          await activeRtCount(matrix.accounts.policyUser.userId, {
            clientType: ClientType.ADMIN_DESKTOP,
          }),
        ).toBe(1)
        await matrix.resetPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)
        await revokeAllSessions(c1.client)

        // ── replace same_client：同设备重登成功、旧 AT 40101 ──
        expectOk(
          await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
            onNewLogin: 'replace',
            replaceScope: 'same_client',
          }),
          'patch replace/same_client',
        )
        const replaceLogin = await loginWeb(matrix.accounts.policyUser, {
          clientType: ClientType.ADMIN_DESKTOP,
          slot: 0,
        })
        const tokensA = replaceLogin.tokens
        const tokensBResult = await attemptWebOtpLogin(
          replaceLogin.client,
          policyEmail,
          ClientType.ADMIN_DESKTOP,
        )
        expect(tokensBResult.code).toBe(CODE.SUCCESS)
        const tokensB = tokensBResult.tokens
        expect(tokensB).not.toBeNull()
        if (tokensB === null) {
          throw new Error('replace same_client 未返回新 tokens')
        }
        expect(tokensB.accessToken).not.toBe(tokensA.accessToken)
        replaceLogin.client.setAuth(tokensA)
        expectCode(
          await replaceLogin.client.root('GET', '/auth/permissions'),
          CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
          'replaced session old AT',
        )
        replaceLogin.client.setAuth(tokensB)
        expectOk(
          await replaceLogin.client.root('GET', '/auth/permissions'),
          'replacement session alive',
        )
        await matrix.resetPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)
        await revokeAllSessions(replaceLogin.client)

        // ── replace all_clients：登录 admin-desktop 连带踢掉 admin-web 会话 ──
        expectOk(
          await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
            onNewLogin: 'replace',
            replaceScope: 'all_clients',
          }),
          'patch replace/all_clients',
        )
        const webSession = await loginWeb(matrix.accounts.policyUser, { slot: 0 })
        const deskSession = await loginWeb(matrix.accounts.policyUser, {
          clientType: ClientType.ADMIN_DESKTOP,
          slot: 1,
        })
        expectOk(
          await deskSession.client.root('GET', '/auth/permissions'),
          'desktop new session alive',
        )
        expectCode(
          await webSession.client.root('GET', '/auth/permissions'),
          CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
          'admin-web session revoked by all_clients replace',
        )
        await matrix.resetPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)
        await revokeAllSessions(deskSession.client)

        // ── allow + maxSessions=2：第 3 台设备登录驱逐最旧会话 ──
        expectOk(
          await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
            onNewLogin: 'allow',
            maxSessions: 2,
          }),
          'patch allow/maxSessions=2',
        )
        const d1 = await loginWeb(matrix.accounts.policyUser, {
          clientType: ClientType.ADMIN_DESKTOP,
          slot: 0,
        })
        const d2 = await loginWeb(matrix.accounts.policyUser, {
          clientType: ClientType.ADMIN_DESKTOP,
          slot: 1,
        })
        const d3 = await loginWeb(matrix.accounts.policyUser, {
          clientType: ClientType.ADMIN_DESKTOP,
          slot: 2,
        })
        expectCode(
          await d1.client.root('GET', '/auth/permissions'),
          CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
          'oldest session evicted by maxSessions',
        )
        expectOk(await d2.client.root('GET', '/auth/permissions'), 'second session kept')
        expectOk(await d3.client.root('GET', '/auth/permissions'), 'third session active')
        expect(
          await activeRtCount(matrix.accounts.policyUser.userId, {
            clientType: ClientType.ADMIN_DESKTOP,
          }),
        ).toBe(2)
        const sessions = expectOk<{ items: SessionItem[] }>(
          await d3.client.root('GET', `/auth/sessions?clientType=${ClientType.ADMIN_DESKTOP}`),
          'sessions list after maxSessions',
        )
        expect(sessions.items).toHaveLength(2)
        await matrix.resetPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)
        await revokeAllSessions(d3.client)

        // ── 交叉字段校验：allow + maxSessions=1 拒绝 ──
        expectCode(
          await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
            onNewLogin: 'allow',
            maxSessions: 1,
          }),
          CODE.BAD_REQUEST_DATA_ERROR,
          'allow with maxSessions=1 rejected',
        )
      } finally {
        await matrix.resetPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)
      }
    })

    it('requireMfa / requireCap / 校验边界 / absoluteTtlSeconds 到期', async () => {
      try {
        // 校验边界：在线端不允许降级 device/sign；admin 原生 floor 不允许关 MFA；TTL 下限 60
        expectCode(
          await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
            requireDevice: false,
          }),
          CODE.BAD_REQUEST_DATA_ERROR,
          'requireDevice=false on active endpoint',
        )
        expectCode(
          await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
            requireSign: false,
          }),
          CODE.BAD_REQUEST_DATA_ERROR,
          'requireSign=false on active endpoint',
        )
        expectCode(
          await matrix.patchPolicy(Realm.ADMIN, ClientType.MINIAPP, {
            requireMfa: false,
          }),
          CODE.BAD_REQUEST_DATA_ERROR,
          'admin native requireMfa=false',
        )
        expectCode(
          await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
            absoluteTtlSeconds: 59,
          }),
          CODE.BAD_REQUEST_DATA_ERROR,
          'absoluteTtlSeconds=59 below minimum',
        )

        // 停用端允许降档；重新启用前必须先恢复 device/sign
        expectOk(
          await matrix.setPolicyStatus(Realm.ADMIN, ClientType.ADMIN_DESKTOP, false),
          'disable admin-desktop for downgrade',
        )
        const downgraded = await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
          requireDevice: false,
          requireSign: false,
        })
        const downgradedView = expectOk<ScenarioPolicyView>(
          downgraded,
          'downgrade disabled endpoint',
        )
        expect(downgradedView.requireDevice).toBe(false)
        expect(downgradedView.requireSign).toBe(false)
        expectCode(
          await matrix.setPolicyStatus(Realm.ADMIN, ClientType.ADMIN_DESKTOP, true),
          CODE.BAD_REQUEST_DATA_ERROR,
          're-enable before restoring device/sign',
        )
        expectOk(
          await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
            requireDevice: true,
            requireSign: true,
          }),
          'restore device/sign on disabled endpoint',
        )
        expectOk(
          await matrix.setPolicyStatus(Realm.ADMIN, ClientType.ADMIN_DESKTOP, true),
          're-enable admin-desktop',
        )
        await matrix.resetPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)

        // requireMfa on app:miniapp：已有会话被 40114 拦住；恢复后 20000
        const mini = await loginNative(matrix.appUser.email, 'miniapp')
        await mini.client.ensureSignHandshake()
        expectNativeCode(
          await mini.client.signed('GET', '/auth/permissions'),
          CODE.SUCCESS,
          'app miniapp baseline permissions',
        )
        const mfaOn = await matrix.patchPolicy(Realm.APP, ClientType.MINIAPP, { requireMfa: true })
        expect(expectOk<ScenarioPolicyView>(mfaOn, 'app miniapp requireMfa=true').requireMfa).toBe(
          true,
        )
        expectNativeCode(
          await mini.client.signed('GET', '/auth/permissions'),
          CODE.UNAUTHORIZED_MFA_REQUIRED,
          'app miniapp requireMfa=true existing session',
        )
        await matrix.resetPolicy(Realm.APP, ClientType.MINIAPP)
        expectNativeCode(
          await mini.client.signed('GET', '/auth/permissions'),
          CODE.SUCCESS,
          'app miniapp after requireMfa restored',
        )

        // requireCap on app:miniapp：miniapp 具备 cap-wx 标准 CAP，refresh 可现场求解满足
        const capMini = await loginNative(matrix.appUser.email, 'miniapp')
        const capOn = await matrix.patchPolicy(Realm.APP, ClientType.MINIAPP, {
          requireCap: true,
        })
        expect(expectOk<ScenarioPolicyView>(capOn, 'app miniapp requireCap=true').requireCap).toBe(
          true,
        )
        const rotated = await capMini.client.refresh()
        expect(decodeAt(rotated.accessToken).ct).toBe(ClientType.MINIAPP)
        await matrix.resetPolicy(Realm.APP, ClientType.MINIAPP)

        // absoluteTtlSeconds=60：会话 absolute_expires_at 按策略落库；模拟到点后 refresh 40123
        const ttlOn = await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP, {
          absoluteTtlSeconds: 60,
        })
        const ttlView = expectOk<ScenarioPolicyView>(ttlOn, 'absoluteTtlSeconds=60')
        expect(ttlView.absoluteTtlSeconds).toBe(60)
        expect(ttlView.sources.absoluteTtlSeconds).toBe('row')

        const ttlLogin = await loginWeb(matrix.accounts.policyUser, {
          clientType: ClientType.ADMIN_DESKTOP,
          slot: 0,
        })
        const rowRows = await pg.query<{ absolute_expires_at: string | null }>(
          `SELECT absolute_expires_at
           FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2
            AND client_type = $3 AND revoked = false`,
          [
            matrix.accounts.policyUser.userId,
            ttlLogin.client.serverDeviceId,
            ClientType.ADMIN_DESKTOP,
          ],
        )
        expect(rowRows.rows).toHaveLength(1)
        const absoluteExpiresAt = rowRows.rows[0]?.absolute_expires_at
        expect(absoluteExpiresAt).not.toBeNull()
        const remainingSeconds =
          (new Date(absoluteExpiresAt as string).getTime() - Date.now()) / 1000
        expect(remainingSeconds).toBeGreaterThan(40)
        expect(remainingSeconds).toBeLessThan(80)

        await pg.query(
          `UPDATE auth_refresh_token
            SET absolute_expires_at = now() - interval '1 second'
          WHERE user_id = $1 AND device_id = $2
            AND client_type = $3 AND revoked = false`,
          [
            matrix.accounts.policyUser.userId,
            ttlLogin.client.serverDeviceId,
            ClientType.ADMIN_DESKTOP,
          ],
        )
        const expiredRefresh = await ttlLogin.client.root('POST', '/auth/refresh')
        expectCode(
          expiredRefresh,
          CODE.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
          'absolute TTL expiry',
        )
        expectCode(
          await ttlLogin.client.root('GET', '/auth/permissions'),
          CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
          'old AT after absolute expiry',
        )
        const revoked = await pg.query<{ revoked: boolean }>(
          `SELECT revoked FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2
            AND client_type = $3
          ORDER BY id DESC LIMIT 1`,
          [
            matrix.accounts.policyUser.userId,
            ttlLogin.client.serverDeviceId,
            ClientType.ADMIN_DESKTOP,
          ],
        )
        expect(revoked.rows[0]?.revoked).toBe(true)
        await matrix.resetPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)
      } finally {
        await matrix.resetPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)
        await matrix.resetPolicy(Realm.APP, ClientType.MINIAPP)
        await matrix.resetPolicy(Realm.APP, ClientType.MOBILE_APP)
      }
    })
  })

  // ═════════════════════════════════════════════════════════════════════════
  // 6. 授权矩阵：角色 / 菜单 / visitor / 多角色 / 禁用 / 数据权限
  // ═════════════════════════════════════════════════════════════════════════
  describe('角色、菜单与权限', () => {
    it('root 全通 + 可见/隐藏/停用菜单（root 全量可见）', async () => {
      const permissions = await webPermissions(matrix.rootClient)
      const strings = permissionStringsOf(permissions)
      expect(strings).toEqual(
        expect.arrayContaining([
          SCENARIO_PERMISSIONS.userList,
          SCENARIO_PERMISSIONS.userUpdateProfile,
          SCENARIO_PERMISSIONS.roleCreate,
        ]),
      )
      const names = collectMenuNames(permissions.permissionMenuTree)
      expect(names.has(SCENARIO_MENU_NAMES.visible)).toBe(true)
      expect(names.has(SCENARIO_MENU_NAMES.hidden)).toBe(true)
      expect(names.has(SCENARIO_MENU_NAMES.disabled)).toBe(true)

      const list = await listUsers(matrix.rootClient)
      expect(list.total).toBeGreaterThanOrEqual(4)
      const targetIds = new Set(Object.values(matrix.targets).map((target) => target.userId))
      expect(list.data.some((row) => targetIds.has(row.id))).toBe(true)
    })

    it('visitor-only：只读权限串 + 全可见菜单；读 20000、写 40105/40106，隐藏与停用菜单不可见', async () => {
      const login = await loginWeb(matrix.accounts.visitorOnly, { slot: 0 })
      const permissions = await webPermissions(login.client)
      const strings = permissionStringsOf(permissions)
      expect(strings).toContain(SCENARIO_PERMISSIONS.appSettingList)
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.userUpdateProfile)
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.userCreate)
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.roleCreate)

      const names = collectMenuNames(permissions.permissionMenuTree)
      expect(names.has(SCENARIO_MENU_NAMES.visible)).toBe(true)
      expect(names.has(SCENARIO_MENU_NAMES.hidden)).toBe(false)
      expect(names.has(SCENARIO_MENU_NAMES.disabled)).toBe(false)

      expectOk(
        await login.client.root('POST', '/app/setting/list', {}),
        'visitor read setting list',
      )
      expectCode(
        await login.client.root('POST', '/system/user', {
          userName: `${matrix.accounts.visitorOnly.userName}-should-not-create`,
          status: true,
          roles: [],
        }),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'visitor create user',
      )
      expectCode(
        await login.client.root('GET', '/system/auth/policy'),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'visitor policy list (VisitorDeny)',
      )
      expectCode(
        await login.client.root('POST', '/system/user/list', {}),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'visitor user list (VisitorDeny)',
      )
      expectCode(
        await login.client.root('PUT', '/system/user/me/profile', { nickName: 'visitor-write' }),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'visitor self profile write',
      )
      expectCode(
        await login.client.root('GET', '/auth/keys'),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'visitor no vendor-keys permission',
      )
    })

    it('visitor + business（COMBINE）：业务写权限保留，未授予的 user:create 仍 40105', async () => {
      const login = await loginWeb(matrix.accounts.visitorBusiness, { slot: 0 })
      const permissions = await webPermissions(login.client)
      const strings = permissionStringsOf(permissions)
      expect(strings).toContain(SCENARIO_PERMISSIONS.userUpdateProfile)
      expect(strings).toContain(SCENARIO_PERMISSIONS.appSettingList)
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.userCreate)

      const profile = await login.client.root('PUT', '/system/user/me/profile', {
        nickName: 'se2e-vbiz',
      })
      const data = expectOk<{ nickName?: string }>(profile, 'visitorBusiness update profile')
      expect(data.nickName).toBe('se2e-vbiz')
      expectCode(
        await login.client.root('POST', '/system/user', {
          userName: `${matrix.accounts.visitorBusiness.userName}-should-not-create`,
          status: true,
          roles: [],
        }),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'visitorBusiness create user',
      )
    })

    it('受限委派管理员（权限子集）：授权内允许，授权外精确 40105', async () => {
      const login = await loginWeb(matrix.accounts.delegated, { slot: 10, cache: true })
      const permissions = await webPermissions(login.client)
      const strings = permissionStringsOf(permissions)
      expect(strings).toEqual(
        expect.arrayContaining([
          SCENARIO_PERMISSIONS.policyRead,
          SCENARIO_PERMISSIONS.userList,
          SCENARIO_PERMISSIONS.userRead,
          SCENARIO_PERMISSIONS.appSettingList,
        ]),
      )
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.policyList)
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.policyUpdate)
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.userCreate)
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.userUpdateProfile)
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.roleCreate)

      expectOk(
        await login.client.root(
          'GET',
          `/system/auth/policy/${Realm.ADMIN}/${ClientType.ADMIN_WEB}`,
        ),
        'delegated policy read',
      )
      expectCode(
        await login.client.root('GET', '/system/auth/policy'),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'delegated policy list',
      )
      expectOk(
        await login.client.root('POST', '/system/user/list', {
          page: { page: 1, pageSize: 20 },
        }),
        'delegated user list',
      )
      expectOk(
        await login.client.root('GET', `/system/user/${matrix.targets.targetA.userId}`),
        'delegated user read',
      )
      expectCode(
        await login.client.root('POST', '/system/user', {
          userName: `${matrix.accounts.delegated.userName}-should-not-create`,
          status: true,
          roles: [],
        }),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'delegated create user',
      )
      expectCode(
        await login.client.root('POST', '/system/role/list', {}),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'delegated role list',
      )
      const current = await matrix.readPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)
      expectCode(
        await login.client.root(
          'PATCH',
          `/system/auth/policy/${Realm.ADMIN}/${ClientType.ADMIN_WEB}`,
          {
            maxSessions: 5,
            expectedVersion: current.version,
            reason: 'delegated cannot patch policy',
          },
        ),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'delegated patch policy',
      )
      expect((await matrix.readPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)).version).toBe(
        current.version,
      )

      // 菜单可见性：角色挂了 visible/hidden/disabled 三个菜单，停用菜单被 role populate 过滤
      const names = collectMenuNames(permissions.permissionMenuTree)
      expect(names.has(SCENARIO_MENU_NAMES.visible)).toBe(true)
      expect(names.has(SCENARIO_MENU_NAMES.hidden)).toBe(true)
      expect(names.has(SCENARIO_MENU_NAMES.disabled)).toBe(false)
    })

    it('多角色 COMBINE（delegated + business）：两个角色权限并集', async () => {
      const login = await loginWeb(matrix.accounts.multiCombine, { slot: 0 })
      const strings = permissionStringsOf(await webPermissions(login.client))
      expect(strings).toEqual(
        expect.arrayContaining([
          SCENARIO_PERMISSIONS.policyRead,
          SCENARIO_PERMISSIONS.userList,
          SCENARIO_PERMISSIONS.userUpdateProfile,
        ]),
      )
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.policyList)
      expect(strings).not.toContain(SCENARIO_PERMISSIONS.userCreate)

      expectOk(
        await login.client.root(
          'GET',
          `/system/auth/policy/${Realm.ADMIN}/${ClientType.ADMIN_WEB}`,
        ),
        'multiCombine policy read',
      )
      expectOk(
        await login.client.root('PUT', '/system/user/me/profile', {
          nickName: 'se2e-multicombine',
        }),
        'multiCombine update profile',
      )
      expectCode(
        await login.client.root('GET', '/system/auth/policy'),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'multiCombine policy list',
      )
    })

    it('多角色 SWITCH（junction [root, visitor]，current=visitor）：默认 GLOBAL COMBINE 合并，LOCAL 下 current low 不是 root', async () => {
      try {
        const login = await loginWeb(matrix.accounts.multiSwitch, { slot: 0 })
        const payload = decodeAt(login.tokens.accessToken)
        expect(payload.realm).toBe(Realm.ADMIN)
        expect(new Set(payload.roleNames as string[])).toEqual(new Set([Role.ROOT, Role.VISITOR]))
        const defaultPerms = await webPermissions(login.client)
        expect(permissionStringsOf(defaultPerms)).toEqual(
          expect.arrayContaining([
            SCENARIO_PERMISSIONS.userList,
            SCENARIO_PERMISSIONS.userUpdateProfile,
          ]),
        )
        expectOk(await login.client.root('POST', '/system/user/list', {}), 'default combine root')

        // 切到 LOCAL scope：effective roleMode 跟随用户行值 switchable + currentRole=visitor
        await matrix.setFunctionalRoleScope('scope', RoleMode.COMBINE)
        const localPerms = await webPermissions(login.client)
        const localStrings = permissionStringsOf(localPerms)
        expect(localStrings).not.toContain(SCENARIO_PERMISSIONS.userUpdateProfile)
        expect(localStrings).not.toContain(SCENARIO_PERMISSIONS.roleCreate)
        expectCode(
          await login.client.root('POST', '/system/user/list', {}),
          CODE.UNAUTHORIZED_NO_PERMISSION,
          'SWITCH current visitor user list (VisitorDeny)',
        )
        expectCode(
          await login.client.root('GET', '/auth/keys'),
          CODE.UNAUTHORIZED_NO_PERMISSION,
          'SWITCH current visitor no vendor-keys permission',
        )

        // SWITCH 模式下不在 junction 的角色拒绝 40000
        expectCode(
          await login.client.root('PATCH', `/system/user/me/role/switch/${matrix.roles.business}`),
          CODE.BAD_REQUEST,
          'switchRole to unbound role',
        )

        // 切到 root：bump av → 旧 AT 40120；重新登录后当前角色 root 生效
        const switched = await login.client.root(
          'PATCH',
          `/system/user/me/role/switch/${matrix.roles.root}`,
        )
        expect(expectOk<boolean>(switched, 'switchRole to root')).toBe(true)
        expectCode(
          await login.client.root('GET', '/auth/permissions'),
          CODE.UNAUTHORIZED_AUTHZ_VERSION_STALE,
          'old AT after switchRole',
        )

        // 用 RT cookie 轮换 AT（不重跑 OPAQUE）：新 AT 的当前角色应为 root
        await refreshWebWithCookie(login.client)
        const rootPayload = decodeAt(login.client.authTokens!.accessToken)
        expect(rootPayload.currentRoleName).toBe(Role.ROOT)
        const rootStrings = permissionStringsOf(await webPermissions(login.client))
        expect(rootStrings).toEqual(
          expect.arrayContaining([
            SCENARIO_PERMISSIONS.userList,
            SCENARIO_PERMISSIONS.userUpdateProfile,
          ]),
        )
        expectOk(await login.client.root('POST', '/system/user/list', {}), 'root after role switch')

        // roleMode → combinable（LOCAL）：bump av；刷新后按 COMBINE 合并；combinable 下 switchRole 40000
        const modeChanged = await login.client.root(
          'PATCH',
          `/system/user/me/roleMode/switch/${RoleMode.COMBINE}`,
        )
        expect(expectOk<boolean>(modeChanged, 'switchRoleMode combinable')).toBe(true)
        expectCode(
          await login.client.root('GET', '/auth/permissions'),
          CODE.UNAUTHORIZED_AUTHZ_VERSION_STALE,
          'old AT after roleMode switch',
        )
        await refreshWebWithCookie(login.client)
        const combinedStrings = permissionStringsOf(await webPermissions(login.client))
        expect(combinedStrings).toContain(SCENARIO_PERMISSIONS.userUpdateProfile)
        expectCode(
          await login.client.root('PATCH', `/system/user/me/role/switch/${matrix.roles.visitor}`),
          CODE.BAD_REQUEST,
          'switchRole rejected under combinable row mode',
        )
        expectCode(
          await login.client.root('PATCH', '/system/user/me/roleMode/switch/hybrid'),
          CODE.BAD_REQUEST_DATA_ERROR,
          'invalid roleMode enum',
        )

        await matrix.setFunctionalRoleScope('global', RoleMode.COMBINE)
      } finally {
        await matrix.restoreSettings()
      }
    })

    it('零权限 / 无角色 / 禁用用户 / 禁用角色：拒绝码与空权限面', async () => {
      const zero = await loginWeb(matrix.accounts.zeroPermission, { slot: 0 })
      const zeroPerms = await webPermissions(zero.client)
      expect(zeroPerms.permissionStrings).toEqual([])
      expect(zeroPerms.permissionMenuTree).toEqual([])
      expect(zeroPerms.permissionRouteTree).toEqual([])
      expectCode(
        await zero.client.root('POST', '/system/user/list', {}),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'zero user list',
      )
      expectCode(
        await zero.client.root('GET', '/system/auth/policy'),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'zero policy list',
      )
      expectCode(
        await zero.client.root('POST', '/app/setting/list', {}),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'zero setting list',
      )

      const failedLoginClient = await clearWebSlot(0)
      const noRoleAttempt = await failedLoginClient.attemptOpaqueLogin({
        userName: matrix.accounts.noRole.userName,
        password: matrix.accounts.noRole.password,
      })
      expect(noRoleAttempt.code).toBe(CODE.UNAUTHORIZED_INVALID_CREDENTIALS)
      expect(noRoleAttempt.tokens).toBeNull()
      expect(await activeRtCount(matrix.accounts.noRole.userId)).toBe(0)

      const disabledAttempt = await failedLoginClient.attemptOpaqueLogin({
        userName: matrix.accounts.disabled.userName,
        password: matrix.accounts.disabled.password,
      })
      expect(disabledAttempt.code).toBe(CODE.UNAUTHORIZED_INVALID_CREDENTIALS)
      expect(disabledAttempt.tokens).toBeNull()
      expect(await activeRtCount(matrix.accounts.disabled.userId)).toBe(0)

      // 活跃角色 + 停用角色混合：停用角色不得贡献权限
      const mixed = await loginWeb(matrix.accounts.disabledRoleUser, { slot: 0 })
      const mixedStrings = permissionStringsOf(await webPermissions(mixed.client))
      expect(mixedStrings).toContain(SCENARIO_PERMISSIONS.userUpdateProfile)
      expect(mixedStrings).not.toContain(SCENARIO_PERMISSIONS.roleCreate)
      expectCode(
        await mixed.client.root('POST', '/system/role', {
          roleName: `${matrix.accounts.disabledRoleUser.userName}-should-not-create`,
          status: true,
        }),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'disabled role permission must not grant role:create',
      )
    })

    it('数据权限 ALL / DEPT / SELF / CUSTOM：列表与详情可见面符合档位（多角色 SWITCH 按 currentRole 生效）', async () => {
      const delegatedAll = await loginWeb(matrix.accounts.delegated, { slot: 10, cache: true })
      const allList = await listUsers(delegatedAll.client)
      const allIds = new Set(allList.data.map((row) => row.id))
      for (const target of Object.values(matrix.targets)) {
        expect(allIds.has(target.userId), `ALL 应包含 ${target.userName}`).toBe(true)
      }

      // DATA_SCOPE 跟随 effective roleMode（LOCAL/SWITCH 只看 currentRole）
      await matrix.setFunctionalRoleScope('scope', RoleMode.COMBINE)
      try {
        const scope = await loginWeb(matrix.accounts.scopeSwitch, { slot: 0 })
        expect(decodeAt(scope.tokens.accessToken).currentRoleName).toBe(
          matrix.accounts.scopeSwitch.roleNames[0],
        )

        // currentRole = scopeDept → DEPT（精确本部门，不含子部门）
        const deptList = await listUsers(scope.client)
        const deptIds = new Set(deptList.data.map((row) => row.id))
        expect(deptIds.has(matrix.targets.targetA.userId)).toBe(true)
        expect(deptIds.has(matrix.targets.targetA1.userId)).toBe(false)
        expect(deptIds.has(matrix.targets.targetB.userId)).toBe(false)
        expect(deptIds.has(matrix.targets.targetNone.userId)).toBe(false)
        expectCode(
          await scope.client.root('GET', `/system/user/${matrix.targets.targetB.userId}`),
          CODE.NOT_FOUND_DATA_NOT_FOUND,
          'DEPT read out-of-scope user',
        )
        expectOk(
          await scope.client.root('GET', `/system/user/${matrix.targets.targetA.userId}`),
          'DEPT read in-scope user',
        )

        // 切到 SELF 角色（bump av → 轮换 AT）
        expectOk(
          await scope.client.root('PATCH', `/system/user/me/role/switch/${matrix.roles.scopeSelf}`),
          'switch to scope-self',
        )
        await refreshWebWithCookie(scope.client)
        const selfList = await listUsers(scope.client)
        expect(selfList.total).toBe(1)
        expect(selfList.data.map((row) => row.id)).toEqual([matrix.accounts.scopeSwitch.userId])

        // 切到 CUSTOM 角色（sys_role_dept=[deptB]）
        expectOk(
          await scope.client.root(
            'PATCH',
            `/system/user/me/role/switch/${matrix.roles.scopeCustom}`,
          ),
          'switch to scope-custom',
        )
        await refreshWebWithCookie(scope.client)
        const customList = await listUsers(scope.client)
        expect(customList.total).toBe(1)
        expect(customList.data.map((row) => row.id)).toEqual([matrix.targets.targetB.userId])
      } finally {
        await matrix.restoreSettings()
      }

      expectOk(
        await matrix.rootClient.root('GET', `/system/user/${matrix.targets.targetB.userId}`),
        'root read targetB',
      )
    })
  })

  // ═════════════════════════════════════════════════════════════════════════
  // 7. 会话管理
  // ═════════════════════════════════════════════════════════════════════════
  describe('会话管理（list / kick / revoke-all）', () => {
    it('列表 current 标记、按 sid 踢、revoke-all keepCurrent 两态', async () => {
      // 1e093606 起 admin-web 默认 onNewLogin=replace(same_client)：本用例需要同端两台设备并存，
      // 显式切到 allow（afterEach 的 restorePolicies 会还原）。
      expectOk(
        await matrix.patchPolicy(Realm.ADMIN, ClientType.ADMIN_WEB, { onNewLogin: 'allow' }),
        'patch admin-web onNewLogin=allow for concurrent sessions case',
      )

      const temp = await loginWeb(matrix.accounts.policyUser, { slot: 0 })
      await revokeAllSessions(temp.client)

      const clientA = await loginWeb(matrix.accounts.policyUser, { slot: 0 })
      const clientB = await loginWeb(matrix.accounts.policyUser, { slot: 1 })
      const sessionsA = expectOk<{ items: SessionItem[] }>(
        await clientA.client.root('GET', '/auth/sessions'),
        'list sessions A',
      )
      expect(sessionsA.items).toHaveLength(2)
      const currentItems = sessionsA.items.filter((item) => item.current)
      expect(currentItems).toHaveLength(1)
      expect(currentItems[0]).toMatchObject({
        deviceId: clientA.client.serverDeviceId,
        clientType: ClientType.ADMIN_WEB,
        realm: Realm.ADMIN,
        revokeReason: null,
      })
      const itemB = sessionsA.items.find((item) => item.deviceId === clientB.client.serverDeviceId)
      expect(itemB).toBeDefined()
      expect(itemB?.current).toBe(false)
      expect(typeof itemB?.sid).toBe('string')
      if (typeof itemB?.sid !== 'string' || itemB.sid === '') {
        throw new Error('session B sid missing')
      }

      expectCode(
        await clientA.client.root('GET', '/auth/sessions?clientType=smart-fridge'),
        CODE.BAD_REQUEST_DATA_ERROR,
        'invalid session clientType filter',
      )

      // 按 sid 踢掉 B：B 旧 AT 40101，A 仍可用
      const kicked = await clientA.client.root(
        'DELETE',
        `/auth/sessions/${encodeURIComponent(itemB.sid)}`,
      )
      expect(expectOk<boolean>(kicked, 'kick session B')).toBe(true)
      expectCode(
        await clientB.client.root('GET', '/auth/permissions'),
        CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
        'kicked session B old AT',
      )
      expectOk(await clientA.client.root('GET', '/auth/permissions'), 'session A alive after kick')
      const afterKick = expectOk<{ items: SessionItem[] }>(
        await clientA.client.root('GET', '/auth/sessions'),
        'list sessions after kick',
      )
      expect(afterKick.items).toHaveLength(1)

      // revoke-all keepCurrent=true：只撤其他会话（C 被踢，A 保活）
      const clientC = await loginWeb(matrix.accounts.policyUser, { slot: 2 })
      const keepCurrent = await clientA.client.root('POST', '/auth/sessions/revoke-all', {
        keepCurrent: true,
      })
      const keepData = expectOk<{ revoked: number }>(keepCurrent, 'revoke-all keepCurrent')
      expect(keepData.revoked).toBeGreaterThanOrEqual(1)
      expectOk(await clientA.client.root('GET', '/auth/permissions'), 'current session kept')
      expectCode(
        await clientC.client.root('GET', '/auth/permissions'),
        CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
        'revoke-all keepCurrent kicks other session',
      )
      const afterKeep = expectOk<{ items: SessionItem[] }>(
        await clientA.client.root('GET', '/auth/sessions'),
        'list sessions after keepCurrent',
      )
      expect(afterKeep.items).toHaveLength(1)

      // revoke-all keepCurrent=false：当前会话一并撤销
      const revokeAll = await clientA.client.root('POST', '/auth/sessions/revoke-all', {
        keepCurrent: false,
      })
      const revokeData = expectOk<{ revoked: number }>(revokeAll, 'revoke-all all')
      expect(revokeData.revoked).toBeGreaterThanOrEqual(1)
      expectCode(
        await clientA.client.root('GET', '/auth/permissions'),
        CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
        'revoke-all current session expired',
      )
      expect(await activeRtCount(matrix.accounts.policyUser.userId)).toBe(0)
    })
  })
})
