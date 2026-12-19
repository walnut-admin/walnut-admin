import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import type { SeedPermissionChainFixture } from '../helpers/seed-permissions'
import { randomUUID } from 'node:crypto'
import { AuthAuditService, AuthClientPolicyService } from '@walnut-server/auth'
import {
  ClientType,
  SystemPermissions,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { performHttpOpaqueLoginWithClient } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'
import { cleanupPermissionChainSeed, seedPermissionChainUser } from '../helpers/seed-permissions'
import { seedSensitiveEmailAnchor } from '../helpers/sensitive-availability'

/**
 * 策略管理面 API（真实 HTTP + PG + Redis）。
 *
 * 覆盖：root/developer 可写、admin 只读、零权限 / visitor 拒绝、40099 边界、
 * 乐观锁并发（恰一成功）、NULL 继承、启停自锁、sys_log_operate / AuthAudit、
 * 停用端旧 AT 40122 与重新启用后恢复。
 *
 * 注意：策略表是全局配置，每个用例后恢复「四端、配置全 NULL、status=true」，
 * 避免污染后续 integration/api spec。
 */

interface PolicyView {
  clientType: string
  realm: string
  allowConcurrent: boolean
  shareToken: boolean
  maxSessions: number
  onNewLogin: string
  replaceScope: string
  absoluteTtlSeconds: number
  requireDevice: boolean
  requireSign: boolean
  requireCap: boolean
  requireMfa: boolean
  requireMfaSetup: boolean
  allowedLoginChannels: string[]
  status: boolean
  version: number
  updatedAt: string | null
  sources: Record<string, string>
}

const POLICY_PERMISSIONS = [
  SystemPermissions.AUTH.POLICY.LIST,
  SystemPermissions.AUTH.POLICY.READ,
  SystemPermissions.AUTH.POLICY.UPDATE,
] as const

describe('system/auth/policy（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let rootFixture: WalnutRootUserFixture | null = null
  const fixtures: SeedPermissionChainFixture[] = []
  const deviceIds: string[] = []
  const seed8 = randomUUID().slice(0, 8)

  /**
   * 同一台设备 + 多账号切换 AT：`/system/device/initial` 有节流，API spec 不应为了
   * 多账号再开多台设备（5 次握手会 42900）。sign / CAP / device cookie 是设备级，
   * AT / sessionKey 是账号级 —— 每个请求前 `as(tokens)` 切登录态即可。
   */
  let rootAuth: WalnutAuthTokens
  let developerAuth: WalnutAuthTokens
  let adminAuth: WalnutAuthTokens
  let zeroAuth: WalnutAuthTokens
  let visitorAuth: WalnutAuthTokens
  let developerUserId = ''

  function as(tokens: WalnutAuthTokens): WalnutApiClient {
    api.setAuth(tokens)
    return api
  }

  function policyUrl(realm: string, clientType: string): string {
    return api.apiPath(`/system/auth/policy/${realm}/${clientType}`)
  }

  async function readPolicy(
    client: WalnutApiClient,
    realm: string,
    clientType: string,
    headers: Record<string, string> = {},
  ): Promise<PolicyView> {
    const res = await client.root('GET', policyUrl(realm, clientType), undefined, headers)
    expectOk(res, `read policy ${realm}:${clientType}`)
    return bodyOf<PolicyView>(res).data
  }

  async function patchPolicy(
    client: WalnutApiClient,
    realm: string,
    clientType: string,
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) {
    return client.root('PATCH', policyUrl(realm, clientType), body, headers)
  }

  async function resetPolicies(): Promise<void> {
    // 策略表是全局配置：按当前基线重种 8 行（app×admin-web/desktop 与其余行均启用）
    await api.pgDataSource.query('DELETE FROM auth_client_policy')
    // 行版本会被重置回 1；Policy Center revision 的 (kind, key, scope, version) 唯一键
    // 会与上一轮测试写下的同版本 revision 冲突，必须一并清掉。
    await api.pgDataSource.query(
      "DELETE FROM sys_policy_revision WHERE policy_key = 'auth.client-policy'",
    )
    await api.pgDataSource.query(
      `INSERT INTO auth_client_policy
         (realm, client_type, allow_concurrent, share_token, max_sessions, on_new_login,
          replace_scope, absolute_ttl_seconds, require_device, require_sign,
          require_cap, require_mfa, allowed_login_channels, require_mfa_setup, status, version)
       VALUES
         ('admin', 'admin-web', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('admin', 'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('admin', 'miniapp', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('admin', 'mobile-app', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('app', 'admin-web', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('app', 'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('app', 'miniapp', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1),
         ('app', 'mobile-app', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1)`,
    )
    // 179349（小程序微信）的显式档位：本批不拥有、但要恢复成集成库基线
    await api.pgDataSource.query(
      `UPDATE auth_client_policy
          SET on_new_login = 'replace'
        WHERE realm = 'app' AND client_type = 'miniapp'`,
    )
    app.get(AuthClientPolicyService).invalidate()
  }

  /** 种一个非 root 用户并在**同一台设备**上登录，返回 AT（不新建 client） */
  async function loginUser(
    prefix: string,
    grantedPermissions: string[],
  ): Promise<{ fixture: SeedPermissionChainFixture; tokens: WalnutAuthTokens }> {
    const fixture = await seedPermissionChainUser(app, api.pgDataSource, {
      userNamePrefix: `${prefix}-${seed8}`,
      grantedPermissions,
    })
    fixtures.push(fixture)

    // 同一 client 换账号登录：先清登录态，否则 anon() 会按上一个账号发双因子签名
    api.setAuth(null)
    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
    // Round7：auth-policy 写走 admin_critical step-up；给登录用户一个可用验证方式锚点。
    await seedSensitiveEmailAnchor(app, fixture.userId, prefix)

    return { fixture, tokens }
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    deviceIds.push(api.deviceId)

    rootFixture = await registerRootUserFixture(app, api.pgDataSource, `policy-root-${seed8}`)
    api.setAuth(null)
    rootAuth = await performHttpOpaqueLogin(api, app, rootFixture)
    api.setAuth(rootAuth)
    await api.seedMfaVerifiedCache(rootFixture.userId)
    await seedSensitiveEmailAnchor(app, rootFixture.userId, 'policy-root')

    const developer = await loginUser('policy-dev', [...POLICY_PERMISSIONS])
    developerAuth = developer.tokens
    developerUserId = developer.fixture.userId

    adminAuth = (
      await loginUser('policy-admin', [
        SystemPermissions.AUTH.POLICY.LIST,
        SystemPermissions.AUTH.POLICY.READ,
      ])
    ).tokens

    zeroAuth = (await loginUser('policy-zero', [])).tokens

    // visitor 判定按 role_name === 'visitor'：先种用户、把有效角色换成 visitor，再登录
    // （同设备同账号二次登录会命中 40109 duplicate auth，所以只登录一次）
    const visitorFixture = await seedPermissionChainUser(app, api.pgDataSource, {
      userNamePrefix: `policy-visitor-${seed8}`,
      grantedPermissions: [],
      roleMode: 'switchable',
    })
    fixtures.push(visitorFixture)
    const visitorRoleRows: Array<{ id: string }> = await api.pgDataSource.query(
      `SELECT id FROM sys_role WHERE role_name = 'visitor' AND realm = 'admin' LIMIT 1`,
    )
    const visitorRoleId = visitorRoleRows[0]?.id
    if (visitorRoleId === undefined) throw new Error('seed visitor role missing')
    await api.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [
      visitorFixture.userId,
    ])
    await api.pgDataSource.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      visitorFixture.userId,
      visitorRoleId,
    ])
    await api.pgDataSource.query(
      `UPDATE sys_user SET role_mode = 'switchable', current_role_id = $2 WHERE id = $1`,
      [visitorFixture.userId, visitorRoleId],
    )

    api.setAuth(null)
    visitorAuth = await performHttpOpaqueLogin(api, app, visitorFixture)
    api.setAuth(visitorAuth)
    await api.seedMfaVerifiedCache(visitorFixture.userId)

    await resetPolicies()
    api.setAuth(rootAuth)
  })

  afterEach(async () => {
    await resetPolicies()
    api.setAuth(rootAuth)
  })

  afterAll(async () => {
    if (api !== undefined && rootFixture !== null) {
      await api.pgDataSource.query(
        'DELETE FROM sys_log_operate WHERE device_id = ANY($1::text[])',
        [deviceIds],
      )
      await cleanupPermissionChainSeed(api, fixtures, deviceIds)
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [rootFixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, rootFixture)
      await api.cleanupWalnutCacheKeys(seed8, rootFixture.userId)
    }
    vi.restoreAllMocks()
    await app?.close()
  })

  it('root GET 列表 / 详情：四端全量、字段与 sources 齐全', async () => {
    const listRes = await api.root('GET', api.apiPath('/system/auth/policy'))
    expectOk(listRes, 'root list policies')
    const list = bodyOf<{ data: PolicyView[]; total: number }>(listRes).data

    // K7c：(realm, clientType) 矩阵 = 2 realm × 四端（admin-mobile 已移除）
    const expectedKeys = ['admin', 'app'].flatMap((realm) =>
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
      expect(item.sources.maxSessions).toBe('default')
      expect(item.absoluteTtlSeconds).toBe(item.realm === 'admin' ? 604800 : 2592000)

      if (seededRows.has(key)) {
        expect(item.version, key).toBeGreaterThanOrEqual(1)
        expect(item.updatedAt, key).not.toBeNull()
        expect(item.sources.status, key).toBe('row')
      } else {
        expect(item.version, key).toBe(0)
        expect(item.updatedAt, key).toBeNull()
        expect(item.sources.status, key).toBe('default')
      }
    }

    // K7c：admin native 已启用，realm floor 仍要求 MFA / device / sign；app native 保持基线
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      expect(
        list.data.find((item) => `${item.realm}:${item.clientType}` === `admin:${clientType}`),
        `admin:${clientType}`,
      ).toMatchObject({
        status: true,
        requireMfa: true,
        requireDevice: true,
        requireSign: true,
      })
      expect(
        list.data.find((item) => `${item.realm}:${item.clientType}` === `app:${clientType}`),
        `app:${clientType}`,
      ).toMatchObject({ status: true, requireMfa: false })
    }

    // app × Web 已启用；新字段生效值与 sources 齐全
    for (const clientType of [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const) {
      const placeholder = await readPolicy(as(rootAuth), 'app', clientType)
      expect(placeholder.status).toBe(true)
      expect(placeholder.sources.status).toBe('row')
      expect(placeholder.sources.allowedLoginChannels).toBe('default')
      expect(placeholder.sources.requireMfaSetup).toBe('default')
      expect(placeholder.allowedLoginChannels).toEqual(['otp', 'opaque', 'qr'])
      expect(placeholder.requireMfaSetup).toBe(false)
    }

    const read = await readPolicy(as(rootAuth), 'admin', 'admin-web')
    expect(read).toMatchObject({
      clientType: 'admin-web',
      realm: 'admin',
      maxSessions: 5,
      status: true,
      requireMfaSetup: true,
    })
    expect(read.allowedLoginChannels).toEqual(['otp', 'opaque', 'oauth', 'qr'])
  })

  it('developer 可写：version+1、source=row、同实例 resolve 立即生效、审计可见', async () => {
    const policyService = app.get(AuthClientPolicyService)
    // 先把默认 5 放进 60s 进程内缓存 —— 写后必须由 after-commit invalidate 清掉
    expect((await policyService.resolveByClientType('admin-desktop')).maxSessions).toBe(5)

    const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')
    const reason = `dev raise sessions ${seed8}`

    const res = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
      maxSessions: 8,
      expectedVersion: before.version,
      reason,
    })
    expectOk(res, 'developer patch maxSessions')
    const updated = bodyOf<PolicyView>(res).data

    expect(updated).toMatchObject({
      clientType: 'admin-desktop',
      maxSessions: 8,
      version: before.version + 1,
      status: true,
    })
    expect(updated.sources.maxSessions).toBe('row')
    expect(updated.updatedAt).not.toBeNull()

    // 同实例（同一进程内缓存）写后立即生效：证明 after-commit 的 invalidate 真跑了
    const resolved = await policyService.resolveByClientType('admin-desktop')
    expect(resolved.maxSessions).toBe(8)

    // 领域审计事件：AuthAuditService 的进程内计数器（字段级断言在
    // client-policy.admin.service.spec 的 emit 入参用例里）。vitest 模块图里
    // 同一服务可能有多份类副本，实例 / 原型 spy 会漏，计数器是稳定的观测面。
    const audit = app.get(AuthAuditService)
    expect(audit.getMetricsSnapshot().byType.policy_update ?? 0).toBeGreaterThanOrEqual(1)
  })

  it('k7c：同一 clientType 的 (admin,miniapp) / (app,miniapp) 可分别配置', async () => {
    const adminBefore = await readPolicy(as(developerAuth), 'admin', 'miniapp')
    const appBefore = await readPolicy(as(developerAuth), 'app', 'miniapp')
    expect(adminBefore.status).toBe(true)
    expect(appBefore.status).toBe(true)

    const res = await patchPolicy(as(developerAuth), 'app', 'miniapp', {
      maxSessions: 7,
      expectedVersion: appBefore.version,
      reason: `app miniapp only ${seed8}`,
    })
    expectOk(res, 'patch (app, miniapp)')

    const appAfter = await readPolicy(as(developerAuth), 'app', 'miniapp')
    const adminAfter = await readPolicy(as(developerAuth), 'admin', 'miniapp')
    expect(appAfter.maxSessions).toBe(7)
    expect(appAfter.version).toBe(appBefore.version + 1)
    // admin 行完全不受影响：realm 是策略键的一部分
    expect(adminAfter.maxSessions).toBe(5)
    expect(adminAfter.version).toBe(adminBefore.version)
    expect(adminAfter.status).toBe(true)
  })

  it('k7c：启用 (admin,miniapp) 后仍要求 admin floor（MFA/device/sign=true）', async () => {
    const before = await readPolicy(as(developerAuth), 'admin', 'miniapp')
    expect(before).toMatchObject({
      status: true,
      requireMfa: true,
      requireDevice: true,
      requireSign: true,
    })

    const res = await patchPolicy(as(developerAuth), 'admin', 'miniapp/status', {
      status: true,
      expectedVersion: before.version,
      reason: `keep admin miniapp enabled ${seed8}`,
    })
    expectOk(res, 'enable (admin, miniapp)')
    const after = bodyOf<PolicyView>(res).data
    expect(after).toMatchObject({
      realm: 'admin',
      clientType: 'miniapp',
      status: true,
      requireMfa: true,
      requireDevice: true,
      requireSign: true,
    })
  })

  it('admin 只读：GET 20000，PATCH 40105', async () => {
    const listRes = await as(adminAuth).root('GET', api.apiPath('/system/auth/policy'))
    expectOk(listRes, 'admin list policies')

    const before = await readPolicy(as(adminAuth), 'admin', 'admin-desktop')
    const res = await patchPolicy(as(adminAuth), 'admin', 'admin-desktop', {
      maxSessions: 7,
      expectedVersion: before.version,
      reason: 'admin should not write',
    })
    expect(bodyOf<Record<string, unknown>>(res).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )
  })

  it('零权限 actor：list/read 均 40105', async () => {
    const listRes = await as(zeroAuth).root('GET', api.apiPath('/system/auth/policy'))
    expect(bodyOf<Record<string, unknown>>(listRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )

    const readRes = await as(zeroAuth).root('GET', policyUrl('admin', 'admin-web'))
    expect(bodyOf<Record<string, unknown>>(readRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )
  })

  it('visitor 即使命中 :list / :read 后缀也被 VisitorDeny 拒绝', async () => {
    const listRes = await as(visitorAuth).root('GET', api.apiPath('/system/auth/policy'))
    expect(bodyOf<Record<string, unknown>>(listRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )

    const readRes = await as(visitorAuth).root('GET', policyUrl('admin', 'admin-web'))
    expect(bodyOf<Record<string, unknown>>(readRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )
  })

  it('未知 clientType / realm → 40099（enum pipe）', async () => {
    const res = await api.root('GET', policyUrl('admin', 'smart-fridge'))
    expect(bodyOf<Record<string, unknown>>(res).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )

    const realmRes = await api.root('GET', policyUrl('root', 'admin-web'))
    expect(bodyOf<Record<string, unknown>>(realmRes).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
  })

  it('body 出现 realm / 未知字段 → 40099（whitelist）', async () => {
    const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')

    const realmRes = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
      realm: 'admin',
      maxSessions: 6,
      expectedVersion: before.version,
      reason: 'realm must not be writable',
    })
    expect(bodyOf<Record<string, unknown>>(realmRes).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )

    const unknownRes = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
      maxSessions: 6,
      expectedVersion: before.version,
      reason: 'unknown field must be rejected',
      clientType: 'miniapp',
    })
    expect(bodyOf<Record<string, unknown>>(unknownRes).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
  })

  it('maxSessions 边界：0 / -1 / 101 → 40099；100 → 20000', async () => {
    for (const value of [0, -1, 101]) {
      const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')
      const res = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
        maxSessions: value,
        expectedVersion: before.version,
        reason: `invalid max sessions ${value}`,
      })
      expect(bodyOf<Record<string, unknown>>(res).code, String(value)).toBe(
        WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
      )
    }

    const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')
    const okRes = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
      maxSessions: 100,
      expectedVersion: before.version,
      reason: 'max sessions boundary 100',
    })
    expectOk(okRes, 'maxSessions=100')
  })

  it('absoluteTtlSeconds 边界：0 / -1 / 59 / 31536001 → 40099；null → 20000', async () => {
    for (const value of [0, -1, 59, 31_536_001]) {
      const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')
      const res = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
        absoluteTtlSeconds: value,
        expectedVersion: before.version,
        reason: `invalid ttl ${value}`,
      })
      expect(bodyOf<Record<string, unknown>>(res).code, String(value)).toBe(
        WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
      )
    }

    const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')
    const nullRes = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
      absoluteTtlSeconds: null,
      expectedVersion: before.version,
      reason: 'inherit ttl',
    })
    expectOk(nullRes, 'absoluteTtlSeconds=null')
  })

  it('非法枚举 / 缺 reason / reason 过短 / 缺 expectedVersion → 40099', async () => {
    const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')

    for (const [label, body] of [
      [
        'onNewLogin',
        {
          onNewLogin: 'sometimes',
          expectedVersion: before.version,
          reason: 'bad login enum',
        },
      ],
      [
        'replaceScope',
        {
          replaceScope: 'galaxy',
          expectedVersion: before.version,
          reason: 'bad scope enum',
        },
      ],
      ['missing expectedVersion', { maxSessions: 6, reason: 'no expected version' }],
      ['missing reason', { maxSessions: 6, expectedVersion: before.version }],
      ['short reason', { maxSessions: 6, expectedVersion: before.version, reason: 'abc' }],
      ['whitespace reason', { maxSessions: 6, expectedVersion: before.version, reason: '     ' }],
    ] as const) {
      const res = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', body)
      expect(bodyOf<Record<string, unknown>>(res).code, label).toBe(
        WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
      )
    }
  })

  it('只有 reason / 空 PATCH → 40099 且不落版本（HTTP）', async () => {
    const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')
    const cases = [
      ['only reason', { expectedVersion: before.version, reason: 'reason only body' }],
      ['empty patch', { expectedVersion: before.version, reason: 'empty patch body' }],
    ] as const

    for (const [label, body] of cases) {
      const res = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', body)
      expect(bodyOf<Record<string, unknown>>(res).code, label).toBe(
        WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
      )
    }

    const after = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')
    expect(after.version).toBe(before.version)
  })

  it('admin-desktop AT 夹具：停用其它 admin 端后停用最后端 → 40099', async () => {
    if (rootFixture === null) throw new Error('rootFixture missing')
    const previousAuth = api.getAuth()
    const desktopHeaders = {
      [WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]: ClientType.ADMIN_DESKTOP,
    }

    api.setAuth(null)
    const desktopAuth = await performHttpOpaqueLoginWithClient(
      api,
      app,
      rootFixture,
      desktopHeaders,
    )
    api.setAuth(desktopAuth)
    await api.seedMfaVerifiedCache(rootFixture.userId)

    try {
      for (const clientType of [ClientType.ADMIN_WEB, ClientType.MINIAPP, ClientType.MOBILE_APP]) {
        const before = await readPolicy(api, 'admin', clientType, desktopHeaders)
        const res = await patchPolicy(
          api,
          'admin',
          `${clientType}/status`,
          {
            status: false,
            expectedVersion: before.version,
            reason: `disable ${clientType} leaving desktop`,
          },
          desktopHeaders,
        )
        expectOk(res, `disable ${clientType}`)
      }

      const beforeLast = await readPolicy(api, 'admin', ClientType.ADMIN_DESKTOP, desktopHeaders)
      const lastRes = await patchPolicy(
        api,
        'admin',
        `${ClientType.ADMIN_DESKTOP}/status`,
        {
          status: false,
          expectedVersion: beforeLast.version,
          reason: 'disable last admin endpoint',
        },
        desktopHeaders,
      )
      expect(bodyOf<Record<string, unknown>>(lastRes).code).toBe(
        WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
      )

      const after = await readPolicy(api, 'admin', ClientType.ADMIN_DESKTOP, desktopHeaders)
      expect(after.status).toBe(true)
    } finally {
      api.setAuth(previousAuth)
    }
  })

  it('两个请求同 expectedVersion 并发：恰一个 20000、一个 40003', async () => {
    const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')

    const [first, second] = await Promise.all([
      patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
        maxSessions: 6,
        expectedVersion: before.version,
        reason: `concurrent a ${seed8}`,
      }),
      patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
        maxSessions: 7,
        expectedVersion: before.version,
        reason: `concurrent b ${seed8}`,
      }),
    ])

    const codes = [
      bodyOf<Record<string, unknown>>(first).code,
      bodyOf<Record<string, unknown>>(second).code,
    ].sort((left, right) => left - right)

    expect(codes).toEqual([
      WalnutAdminConstAppResponseCode.SUCCESS,
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_STALE,
    ])
  })

  it('启停：停用端允许降档；重新启用必须先恢复 device/sign；当前端自锁 40099', async () => {
    const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')

    // 停用 admin-desktop（非当前请求端，admin-web 仍启用）
    const disabledRes = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop/status', {
      status: false,
      expectedVersion: before.version,
      reason: 'disable desktop endpoint',
    })
    expectOk(disabledRes, 'disable admin-desktop')
    expect(bodyOf<PolicyView>(disabledRes).data.status).toBe(false)

    // 停用端允许降档
    const downgradedRes = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
      requireDevice: false,
      requireSign: false,
      expectedVersion: before.version + 1,
      reason: 'no traffic while disabled',
    })
    expectOk(downgradedRes, 'downgrade disabled endpoint')

    // 直接重新启用 → 40099（device/sign 地板）
    const reEnableTooEarly = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop/status', {
      status: true,
      expectedVersion: before.version + 2,
      reason: 're-enable too early',
    })
    expect(bodyOf<Record<string, unknown>>(reEnableTooEarly).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )

    // 先恢复地板，再启用
    const restoreRes = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
      requireDevice: true,
      requireSign: true,
      expectedVersion: before.version + 2,
      reason: 'restore floors before enabling',
    })
    expectOk(restoreRes, 'restore floors')

    const enabledRes = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop/status', {
      status: true,
      expectedVersion: before.version + 3,
      reason: 're-enable desktop endpoint',
    })
    expectOk(enabledRes, 're-enable admin-desktop')
    expect(bodyOf<PolicyView>(enabledRes).data.status).toBe(true)

    // 当前端自锁：developer 的 AT 是 admin-web
    const currentBefore = await readPolicy(as(developerAuth), 'admin', 'admin-web')
    const selfLock = await patchPolicy(as(developerAuth), 'admin', 'admin-web/status', {
      status: false,
      expectedVersion: currentBefore.version,
      reason: 'disable current endpoint',
    })
    expect(bodyOf<Record<string, unknown>>(selfLock).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
  })

  it('写后 sys_log_operate 有 who / what / why', async () => {
    const before = await readPolicy(as(developerAuth), 'admin', 'admin-desktop')
    const reason = `operate log reason ${seed8}`

    const res = await patchPolicy(as(developerAuth), 'admin', 'admin-desktop', {
      maxSessions: 7,
      expectedVersion: before.version,
      reason,
    })
    expectOk(res, 'patch for operate log')

    interface IPolicyOperateLogRow {
      title: string
      action_type: string
      user_id: string | null
      request_data: { reason?: string } | null
    }

    const deadline = Date.now() + 8_000
    let row: IPolicyOperateLogRow | undefined

    while (Date.now() < deadline) {
      const rows: IPolicyOperateLogRow[] = await api.pgDataSource.query(
        `SELECT title, action_type, user_id, request_data
           FROM sys_log_operate
          WHERE invoking_method = 'AuthClientPolicyController.update'
            AND request_data ->> 'reason' = $1
          ORDER BY operated_at DESC
          LIMIT 1`,
        [reason],
      )
      row = rows[0]
      if (row !== undefined) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }

    expect(row).toBeDefined()
    expect(row).toMatchObject({
      title: '认证端策略',
      action_type: 'UPDATE',
      request_data: { reason },
    })
    expect(row?.user_id).toBe(developerUserId)
  })

  it('停用端后旧 AT 40122；重新启用后同一 AT 恢复 20000', async () => {
    const rootBefore = await readPolicy(as(rootAuth), 'admin', 'admin-web')

    // 运维通道停用 admin-web（模拟 API 已停用后的效果）
    await api.pgDataSource.query(
      `UPDATE auth_client_policy
          SET status = false, version = version + 1, updated_at = now()
        WHERE realm = 'admin' AND client_type = 'admin-web'`,
    )
    app.get(AuthClientPolicyService).invalidate(undefined, 'admin-web')

    const blocked = await api.root('GET', api.apiPath('/system/auth/policy'))
    expect(bodyOf<Record<string, unknown>>(blocked).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    )

    // 重新启用（状态恢复为 true；version 继续递增）
    await api.pgDataSource.query(
      `UPDATE auth_client_policy
          SET status = true, version = version + 1, updated_at = now()
        WHERE client_type = 'admin-web'`,
    )
    app.get(AuthClientPolicyService).invalidate(undefined, 'admin-web')

    const recovered = await api.root('GET', api.apiPath('/system/auth/policy'))
    expectOk(recovered, 'same AT after re-enable')
    expect(rootBefore.version).toBeGreaterThanOrEqual(1)
  })
})
