import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../../helpers/api-client'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { AppSettingRepositoryService } from '@walnut-server/app-domain'
import { AuthAuditService, AuthOpaqueCoreService } from '@walnut-server/auth'
import { AppTechCacheAppSettingsService, AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { SysUserSharedService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
  WALNUT_DEFAULT_VISITOR_ROLE_UUID,
} from '../../helpers/auth-login'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'
import { seedSensitiveEmailAnchor } from '../../helpers/sensitive-availability'

/**
 * Policy Center Admin API（真实 HTTP + PG/Redis）：只覆盖跨批次稳定的 wire 契约：
 * 权限矩阵、目录、effective 过滤、例外、app-settings 校验/CAS/revision/审计/投影、
 * observe/enforce 模式约束与到期投影、revision 分页/详情/不可变性、rollback、simulate 全 section。
 * 不断言 observe 运行时消费语义与 cleanup/observation 阈值接线（后续批次覆盖）。
 */

const KEY = 'app.auth.mfa'
/** 运行期预览类策略族（当前目录中 observeAllowed=true 的可调族），用于 modes / mode rollback 边界 */
const MODE_KEY = 'auth.observation.thresholds'
const TEST_KEYS = [KEY, MODE_KEY] as const
const REASON = 'policy center integration test reason'

const CODE = WalnutAdminConstAppResponseCode

interface RevisionView {
  id: string
  kind: string
  policyKey: string
  scope: Record<string, unknown>
  before: unknown
  after: unknown
  actorId: string | null
  actorName: string | null
  reason: string
  mode: string
  effectiveAt: string
  expiresAt: string | null
  version: number
  createdAt: string
  diff: { changedFields: string[]; addedFields: string[]; removedFields: string[] }
}

interface MutationView {
  revision: RevisionView
  effective?: {
    key: string
    scope: Record<string, unknown>
    value: unknown
    source: string
    version: number
    readFailed: boolean
    mode: string
    configuredMode: string
  }
  mode?: {
    policyKey: string
    scope: Record<string, unknown>
    configuredMode: string
    effectiveMode: string
    expiresAt: string | null
    expired: boolean
    version: number
    reason: string | null
    updatedAt: string | null
  }
}

interface EffectiveItem {
  key: string
  scope: Record<string, unknown>
  value: unknown
  source: string
  version: number
  readFailed: boolean
  updatedAt: string | null
  valueHash: string | null
  mode: string
  configuredMode: string
  modeExpiresAt: string | null
  modeExpired: boolean
  note: string | null
}

interface EffectiveResponse {
  catalogVersion: string
  catalogHash: string
  readFailed: boolean
  items: EffectiveItem[]
}

interface RevisionListResponse {
  data: RevisionView[]
  total: number
}

describe('Policy Center Admin API（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let seed8 = ''

  let rootTokens: WalnutAuthTokens | null = null
  let developerTokens: WalnutAuthTokens | null = null
  let adminTokens: WalnutAuthTokens | null = null
  let visitorTokens: WalnutAuthTokens | null = null

  let developerUserId = ''
  let developerUserName = ''
  let rootFixture: Awaited<ReturnType<typeof registerRootUserFixture>> | null = null

  const createdUserIds: string[] = []
  const deviceIds: string[] = []
  let baselineCache: Record<string, string> | null = null

  function pg() {
    return api.pgDataSource
  }

  function as(tokens: WalnutAuthTokens): WalnutApiClient {
    api.setAuth(tokens)
    return api
  }

  async function createSeedRoleUser(
    prefix: string,
    roleName: 'admin' | 'developer' | 'visitor',
  ): Promise<{ userId: string; userName: string; password: string }> {
    const configService = app.get(ConfigService)
    const opaqueCore = app.get(AuthOpaqueCoreService)
    const userShared = app.get(SysUserSharedService)
    const appName = configService.get<string>('app.name')!

    const suffix = randomUUID().slice(0, 8)
    const userName = `${prefix}-${seed8}-${suffix}`
    const password = `Pc-${randomUUID().slice(0, 12)}#91`

    await pg().query(
      'INSERT INTO sys_role (id, role_name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [WALNUT_DEFAULT_VISITOR_ROLE_UUID, `pc-fallback-${suffix}`],
    )

    const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
      password,
    })
    const registrationResponse = await opaqueCore.startRegister(userName, registrationRequest)
    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse,
      password,
      identifiers: { client: userName, server: appName },
    })

    const user = await userShared.createForAuthUser({ userName }, pg().manager, 'admin')
    createdUserIds.push(user.id)
    await opaqueCore.finishRegister(user.id, registrationRecord, pg().manager)

    const roleRows = await pg().query<Array<{ id: string }>>(
      `SELECT id FROM sys_role WHERE realm = 'admin' AND role_name = $1 LIMIT 1`,
      [roleName],
    )
    const roleId = roleRows[0]?.id
    if (roleId === undefined) {
      throw new Error(`[policy-center-api] seed role ${roleName} missing`)
    }
    await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [user.id])
    await pg().query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      user.id,
      roleId,
    ])
    await pg().query(
      `UPDATE sys_user
          SET role_mode = 'combinable',
              current_role_id = $2,
              mfa_setup = true,
              status = true,
              updated_at = now()
        WHERE id = $1`,
      [user.id, roleId],
    )

    return { userId: user.id, userName, password }
  }

  async function loginOnClient(fixture: {
    userId: string
    userName: string
    password: string
  }): Promise<WalnutAuthTokens> {
    await clearThrottlerState(app)
    api.setAuth(null)
    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
    // Round7：policy-center 写走 admin_critical step-up；给各角色一个可用验证方式锚点。
    await seedSensitiveEmailAnchor(app, fixture.userId, 'pc')
    return tokens
  }

  async function restoreCache(snapshot: Record<string, string> | null): Promise<void> {
    const cacheSettings = app.get(AppTechCacheAppSettingsService)
    if (snapshot === null) {
      await app.get(AppTechCacheService).del(WalnutAdminConstAppCacheKeys.APP_SETTING)
      cacheSettings.invalidateMemoForExternalCacheRemoval()
      return
    }
    await cacheSettings.setAppSettings(snapshot, { t: WalnutAdminConstAppCacheType.BUILT_IN })
  }

  async function cleanupPolicyState(): Promise<void> {
    for (const key of TEST_KEYS) {
      await pg().query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [key])
      await pg().query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [key])
      await pg().query('DELETE FROM sys_policy_value WHERE policy_key = $1', [key])
      await pg().query('DELETE FROM app_setting WHERE setting_key = $1', [key])
    }
    await restoreCache(baselineCache)
  }

  async function patchFamily(body: Record<string, unknown>) {
    return as(developerTokens!).root(
      'PATCH',
      api.apiPath('/system/policy-center/app-settings'),
      body,
    )
  }

  async function patchMode(body: Record<string, unknown>) {
    return as(developerTokens!).root('PATCH', api.apiPath('/system/policy-center/modes'), body)
  }

  async function updateValue(value: unknown, expectedVersion: number, reason = REASON) {
    return patchFamily({ key: KEY, value, expectedVersion, reason })
  }

  async function listRevisions(query: Record<string, string | number> = {}) {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) params.set(k, String(v))
    const qs = params.toString()
    return as(developerTokens!).root(
      'GET',
      api.apiPath(`/system/policy-center/revisions${qs === '' ? '' : `?${qs}`}`),
    )
  }

  async function simulate(body: unknown) {
    return as(developerTokens!).root('POST', api.apiPath('/system/policy-center/simulate'), body)
  }

  async function auditPolicyUpdates(): Promise<number> {
    return app.get(AuthAuditService).getMetricsSnapshot().byType.policy_update ?? 0
  }

  beforeAll(async () => {
    await opaque.ready
    seed8 = randomUUID().slice(0, 8)
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    deviceIds.push(api.deviceId)

    // 基线快照 + 清掉测试键的遗留（同轮其它 spec 理应为空，但保持自洽）
    baselineCache = (await app.get(AppTechCacheAppSettingsService).getAppSettings()) ?? null
    await cleanupPolicyState()

    rootFixture = await registerRootUserFixture(app, pg(), `pc-root-${seed8}`)
    const developer = await createSeedRoleUser('pc-developer', 'developer')
    const admin = await createSeedRoleUser('pc-admin', 'admin')
    const visitor = await createSeedRoleUser('pc-visitor', 'visitor')

    developerUserId = developer.userId
    developerUserName = developer.userName

    rootTokens = await loginOnClient({
      userId: rootFixture.userId,
      userName: rootFixture.userName,
      password: rootFixture.password,
    })
    developerTokens = await loginOnClient(developer)
    adminTokens = await loginOnClient(admin)
    visitorTokens = await loginOnClient(visitor)
    api.setAuth(null)
  })

  afterEach(async () => {
    await clearThrottlerState(app)
    await cleanupPolicyState()
  })

  afterAll(async () => {
    if (app !== undefined) {
      await cleanupPolicyState().catch(() => undefined)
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
      if (deviceIds.length > 0) {
        await pg().query('DELETE FROM sys_log_auth WHERE device_id = ANY($1::text[])', [deviceIds])
        await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      }
      await api.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...createdUserIds)
      await app.close()
    }
  })

  // ───────────────────────────────────────────────────────────────────────────
  // 权限矩阵
  // ───────────────────────────────────────────────────────────────────────────
  describe('权限矩阵（unauth / visitor / admin / developer / root）', () => {
    it('未登录 → 40101；visitor → 所有端点 40105（VisitorDeny）', async () => {
      api.setAuth(null)
      const unauth = await api.anon('GET', api.apiPath('/system/policy-center/catalog'))
      expect(bodyOf(unauth).code).toBe(CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)

      const visitor = visitorTokens!
      const checks: Array<{ method: 'GET' | 'PATCH' | 'POST'; path: string; body?: unknown }> = [
        { method: 'GET', path: '/system/policy-center/catalog' },
        { method: 'GET', path: '/system/policy-center/effective' },
        { method: 'GET', path: '/system/policy-center/exceptions' },
        { method: 'GET', path: '/system/policy-center/revisions' },
        {
          method: 'GET',
          path: `/system/policy-center/revisions/${randomUUID()}`,
        },
        { method: 'POST', path: '/system/policy-center/simulate', body: {} },
        {
          method: 'PATCH',
          path: '/system/policy-center/app-settings',
          body: {
            key: KEY,
            value: { methodsRequiredCount: 2 },
            expectedVersion: 0,
            reason: REASON,
          },
        },
        {
          method: 'PATCH',
          path: '/system/policy-center/modes',
          body: {
            policyKey: KEY,
            mode: 'enforce',
            expectedVersion: 0,
            reason: REASON,
          },
        },
        {
          method: 'POST',
          path: '/system/policy-center/rollback',
          body: {
            revisionId: randomUUID(),
            expectedVersion: 0,
            reason: REASON,
          },
        },
      ]
      for (const item of checks) {
        const res = await as(visitor).root(item.method, api.apiPath(item.path), item.body)
        expect(bodyOf(res).code, `visitor ${item.method} ${item.path}`).toBe(
          CODE.UNAUTHORIZED_NO_PERMISSION,
        )
      }
    })

    it('admin（seed 角色）：list/read/simulate 放行；update/rollback 40105', async () => {
      const admin = as(adminTokens!)
      expectOk(
        await admin.root('GET', api.apiPath('/system/policy-center/catalog')),
        'admin catalog',
      )
      expectOk(
        await admin.root('GET', api.apiPath('/system/policy-center/effective')),
        'admin effective',
      )
      expectOk(
        await admin.root('GET', api.apiPath('/system/policy-center/exceptions')),
        'admin exceptions',
      )
      expectOk(
        await admin.root('GET', api.apiPath('/system/policy-center/revisions')),
        'admin revisions',
      )
      const missingRevision = await admin.root(
        'GET',
        api.apiPath(`/system/policy-center/revisions/${randomUUID()}`),
      )
      expect(bodyOf(missingRevision).code).toBe(CODE.NOT_FOUND_DATA_NOT_FOUND)

      expectOk(
        await admin.root('POST', api.apiPath('/system/policy-center/simulate'), {
          matrix: false,
        }),
        'admin simulate',
      )

      for (const item of [
        {
          method: 'PATCH' as const,
          path: '/system/policy-center/app-settings',
          body: {
            key: KEY,
            value: { methodsRequiredCount: 2 },
            expectedVersion: 0,
            reason: REASON,
          },
        },
        {
          method: 'PATCH' as const,
          path: '/system/policy-center/modes',
          body: { policyKey: KEY, mode: 'enforce', expectedVersion: 0, reason: REASON },
        },
        {
          method: 'POST' as const,
          path: '/system/policy-center/rollback',
          body: { revisionId: randomUUID(), expectedVersion: 0, reason: REASON },
        },
      ]) {
        const res = await admin.root(item.method, api.apiPath(item.path), item.body)
        expect(bodyOf(res).code, `admin ${item.method} ${item.path}`).toBe(
          CODE.UNAUTHORIZED_NO_PERMISSION,
        )
      }
      const valueRows = await pg().query('SELECT 1 FROM sys_policy_value WHERE policy_key = $1', [
        KEY,
      ])
      expect(valueRows).toEqual([])
    })

    it('developer（seed 角色）：五个权限点全部放行；root 短路亦可读', async () => {
      const dev = as(developerTokens!)
      expectOk(
        await dev.root('GET', api.apiPath('/system/policy-center/catalog')),
        'developer catalog',
      )
      expectOk(
        await dev.root('GET', api.apiPath('/system/policy-center/effective')),
        'developer effective',
      )
      expectOk(
        await dev.root('GET', api.apiPath('/system/policy-center/exceptions')),
        'developer exceptions',
      )
      expectOk(
        await dev.root('GET', api.apiPath('/system/policy-center/revisions')),
        'developer revisions',
      )
      const missingRevision = await dev.root(
        'GET',
        api.apiPath(`/system/policy-center/revisions/${randomUUID()}`),
      )
      expect(bodyOf(missingRevision).code).toBe(CODE.NOT_FOUND_DATA_NOT_FOUND)
      expectOk(
        await dev.root('POST', api.apiPath('/system/policy-center/simulate'), { matrix: false }),
        'developer simulate',
      )
      // 写端点带无效请求体：权限已通过 → 进入服务层校验（40099），不是 40105
      const patchInvalid = await dev.root(
        'PATCH',
        api.apiPath('/system/policy-center/app-settings'),
        { key: 'nope', value: {}, expectedVersion: 0, reason: REASON },
      )
      expect(bodyOf(patchInvalid).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)
      const modeInvalid = await dev.root('PATCH', api.apiPath('/system/policy-center/modes'), {
        policyKey: 'nope',
        mode: 'enforce',
        expectedVersion: 0,
        reason: REASON,
      })
      expect(bodyOf(modeInvalid).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)
      const rollbackInvalid = await dev.root(
        'POST',
        api.apiPath('/system/policy-center/rollback'),
        { revisionId: randomUUID(), expectedVersion: 0, reason: REASON },
      )
      expect(bodyOf(rollbackInvalid).code).toBe(CODE.NOT_FOUND_DATA_NOT_FOUND)

      const root = as(rootTokens!)
      expectOk(await root.root('GET', api.apiPath('/system/policy-center/catalog')), 'root catalog')
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // 目录 / effective / 例外
  // ───────────────────────────────────────────────────────────────────────────
  describe('catalog / effective / exceptions', () => {
    it('catalog：稳定版本与 hash、descriptor 形状完整、只读/可调边界标记正确', async () => {
      const dev = as(developerTokens!)
      const first = await dev.root('GET', api.apiPath('/system/policy-center/catalog'))
      expectOk(first, 'catalog')
      const catalog = bodyOf<{
        version: string
        hash: string
        descriptors: Array<Record<string, unknown>>
      }>(first).data

      expect(typeof catalog.version).toBe('string')
      expect(catalog.version.length).toBeGreaterThan(0)
      expect(catalog.hash).toMatch(/^[0-9a-f]{64}$/)
      expect(Array.isArray(catalog.descriptors)).toBe(true)
      expect(catalog.descriptors.length).toBeGreaterThan(10)

      const keys = catalog.descriptors.map((item) => item.key)
      expect(new Set(keys).size).toBe(keys.length)
      for (const required of [
        'auth.client-policy',
        'app.auth.mfa',
        'app.auth.opaque',
        'app.functional.role',
        'auth.realm-policy',
        'auth.admission-overrides',
        'auth.bootstrap.admission-mode',
      ]) {
        expect(keys, required).toContain(required)
      }

      for (const descriptor of catalog.descriptors) {
        expect(typeof descriptor.key).toBe('string')
        expect(typeof descriptor.group).toBe('string')
        expect(typeof descriptor.boundaryClass).toBe('string')
        expect(Array.isArray(descriptor.scopeDimensions)).toBe(true)
        expect(typeof descriptor.valueType).toBe('string')
        expect(typeof descriptor.schema).toBe('object')
        expect(typeof descriptor.constraints).toBe('object')
        expect('defaultValue' in descriptor).toBe(true)
        expect(Array.isArray(descriptor.priority)).toBe(true)
        expect(typeof descriptor.owner).toBe('string')
        expect(Array.isArray(descriptor.consumers)).toBe(true)
        expect(typeof descriptor.editable).toBe('boolean')
        expect(typeof descriptor.source).toBe('string')
        expect(typeof descriptor.observeAllowed).toBe('boolean')
        expect(typeof descriptor.description).toBe('string')
      }

      const mfa = catalog.descriptors.find((item) => item.key === 'app.auth.mfa')
      expect(mfa).toMatchObject({
        editable: true,
        boundaryClass: 'bounded-tunable',
      })
      const modeFamily = catalog.descriptors.find((item) => item.key === MODE_KEY)
      expect(modeFamily).toMatchObject({
        editable: true,
        observeAllowed: true,
        boundaryClass: 'bounded-tunable',
      })
      const invariant = catalog.descriptors.find((item) => item.key === 'auth.realm-policy')
      expect(invariant).toMatchObject({
        editable: false,
        observeAllowed: false,
        boundaryClass: 'invariant',
      })
      const exception = catalog.descriptors.find((item) => item.key === 'auth.admission-overrides')
      expect(exception).toMatchObject({
        editable: false,
        observeAllowed: false,
        boundaryClass: 'time-bound-exception',
      })

      const second = await dev.root('GET', api.apiPath('/system/policy-center/catalog'))
      expectOk(second, 'catalog second read')
      const secondBody = bodyOf<{ version: string; hash: string; descriptors: unknown[] }>(
        second,
      ).data
      expect(secondBody.version).toBe(catalog.version)
      expect(secondBody.hash).toBe(catalog.hash)
      expect(secondBody.descriptors.length).toBe(catalog.descriptors.length)
    })

    it('effective：过滤器组合（key / realm / clientType / 空白 / 未知）与条目形状', async () => {
      const dev = as(developerTokens!)
      const all = await dev.root('GET', api.apiPath('/system/policy-center/effective'))
      expectOk(all, 'effective all')
      const data = bodyOf<EffectiveResponse>(all).data
      expect(data.readFailed).toBe(false)
      expect(typeof data.catalogVersion).toBe('string')
      expect(typeof data.catalogHash).toBe('string')
      expect(data.items.length).toBeGreaterThan(10)

      for (const item of data.items) {
        expect(typeof item.key).toBe('string')
        expect(typeof item.scope).toBe('object')
        expect(typeof item.readFailed).toBe('boolean')
        expect(typeof item.version).toBe('number')
        expect(typeof item.source).toBe('string')
        expect(item.mode === 'enforce' || item.mode === 'observe').toBe(true)
        expect(item.configuredMode === 'enforce' || item.configuredMode === 'observe').toBe(true)
        expect(typeof item.modeExpired).toBe('boolean')
        expect(item.valueHash === null || typeof item.valueHash === 'string').toBe(true)
      }

      const clientPolicies = data.items.filter((item) => item.key === 'auth.client-policy')
      expect(clientPolicies).toHaveLength(8)
      expect(
        new Set(
          clientPolicies.map(
            (item) => `${String(item.scope.realm)}:${String(item.scope.clientType)}`,
          ),
        ),
      ).toEqual(
        new Set([
          'admin:admin-web',
          'admin:admin-desktop',
          'admin:miniapp',
          'admin:mobile-app',
          'app:admin-web',
          'app:admin-desktop',
          'app:miniapp',
          'app:mobile-app',
        ]),
      )
      for (const item of clientPolicies) {
        expect(item.source).toBe('client-policy')
        expect(item.readFailed).toBe(false)
        expect(item.scope).toMatchObject({
          realm: expect.any(String),
          clientType: expect.any(String),
        })
      }

      const onlyMfa = await dev.root(
        'GET',
        api.apiPath(`/system/policy-center/effective?key=${KEY}`),
      )
      expectOk(onlyMfa, 'effective key filter')
      const mfaItems = bodyOf<EffectiveResponse>(onlyMfa).data.items
      expect(mfaItems).toHaveLength(1)
      expect(mfaItems[0]).toMatchObject({
        key: KEY,
        scope: {},
        readFailed: false,
        mode: 'enforce',
        configuredMode: 'enforce',
      })
      expect(mfaItems[0]?.value).toEqual({ methodsRequiredCount: 1 })

      const unknownKey = await dev.root(
        'GET',
        api.apiPath('/system/policy-center/effective?key=app.auth.unknown'),
      )
      expectOk(unknownKey, 'effective unknown key')
      expect(bodyOf<EffectiveResponse>(unknownKey).data.items).toEqual([])

      const oneClient = await dev.root(
        'GET',
        api.apiPath(
          '/system/policy-center/effective?key=auth.client-policy&realm=app&clientType=miniapp',
        ),
      )
      expectOk(oneClient, 'effective client policy filter')
      const oneItems = bodyOf<EffectiveResponse>(oneClient).data.items
      expect(oneItems).toHaveLength(1)
      expect(oneItems[0]).toMatchObject({
        key: 'auth.client-policy',
        scope: { realm: 'app', clientType: 'miniapp' },
        source: 'client-policy',
      })

      const invalidRealm = await dev.root(
        'GET',
        api.apiPath(
          '/system/policy-center/effective?key=auth.client-policy&realm=nope&clientType=miniapp',
        ),
      )
      expectOk(invalidRealm, 'effective invalid realm filter')
      expect(bodyOf<EffectiveResponse>(invalidRealm).data.items).toEqual([])

      const noKeyFiltered = await dev.root(
        'GET',
        api.apiPath('/system/policy-center/effective?realm=app&clientType=miniapp'),
      )
      expectOk(noKeyFiltered, 'effective partial filter without key')
      const noKeyItems = bodyOf<EffectiveResponse>(noKeyFiltered).data.items
      const filteredClientPolicies = noKeyItems.filter((item) => item.key === 'auth.client-policy')
      expect(filteredClientPolicies).toHaveLength(1)
      expect(filteredClientPolicies[0]?.scope).toEqual({ realm: 'app', clientType: 'miniapp' })
      // 非 client-policy 族仍全部出现（fitler 只作用于客户端策略矩阵）
      expect(noKeyItems.some((item) => item.key === KEY)).toBe(true)

      const blankFilters = await dev.root(
        'GET',
        api.apiPath('/system/policy-center/effective?key=&realm=&clientType='),
      )
      expectOk(blankFilters, 'effective blank filters')
      expect(bodyOf<EffectiveResponse>(blankFilters).data.items.length).toBe(data.items.length)
    })

    it('exceptions：只读登记形状与 active/expired 计数自洽', async () => {
      const res = await as(developerTokens!).root(
        'GET',
        api.apiPath('/system/policy-center/exceptions'),
      )
      expectOk(res, 'exceptions')
      const data = bodyOf<{
        items: Array<{
          kind: string
          id: string
          owner: string
          reason: string
          active: boolean
          expired: boolean
          expiresAt: string | null
          details: Record<string, unknown>
        }>
        activeCount: number
        expiredCount: number
      }>(res).data
      expect(Array.isArray(data.items)).toBe(true)
      expect(data.activeCount + data.expiredCount).toBe(data.items.length)
      for (const item of data.items) {
        expect(typeof item.kind).toBe('string')
        expect(typeof item.id).toBe('string')
        expect(typeof item.owner).toBe('string')
        expect(typeof item.reason).toBe('string')
        expect(typeof item.active).toBe('boolean')
        expect(typeof item.expired).toBe('boolean')
        expect(item.active).toBe(!item.expired)
        expect(typeof item.details).toBe('object')
        expect(item.expiresAt === null || typeof item.expiresAt === 'string').toBe(true)
      }
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // app-settings 写入 / 校验 / CAS / 审计 / 投影
  // ───────────────────────────────────────────────────────────────────────────
  describe('PATCH app-settings：校验 / CAS / revision / 审计 / 缓存投影', () => {
    it('无效 schema / 范围 / 枚举 / 畸形 JSON / extra field / reason / expectedVersion → 40099', async () => {
      const dev = as(developerTokens!)
      const validBody = {
        key: KEY,
        value: { methodsRequiredCount: 2 },
        expectedVersion: 0,
        reason: REASON,
      }

      const invalidBodies: Array<{ label: string; body: Record<string, unknown> }> = [
        { label: 'unknown key', body: { ...validBody, key: 'app.unknown.key' } },
        { label: 'read-only invariant', body: { ...validBody, key: 'auth.realm-policy' } },
        { label: 'dedicated client-policy', body: { ...validBody, key: 'auth.client-policy' } },
        { label: 'value below min', body: { ...validBody, value: { methodsRequiredCount: 0 } } },
        { label: 'value above max', body: { ...validBody, value: { methodsRequiredCount: 4 } } },
        { label: 'value float', body: { ...validBody, value: { methodsRequiredCount: 1.5 } } },
        { label: 'value string', body: { ...validBody, value: { methodsRequiredCount: '2' } } },
        { label: 'value null', body: { ...validBody, value: null } },
        { label: 'value array', body: { ...validBody, value: [] } },
        { label: 'value malformed json string', body: { ...validBody, value: '{bad json' } },
        { label: 'missing value', body: { key: KEY, expectedVersion: 0, reason: REASON } },
        {
          label: 'missing reason',
          body: { key: KEY, value: { methodsRequiredCount: 2 }, expectedVersion: 0 },
        },
        { label: 'short reason', body: { ...validBody, reason: 'x' } },
        { label: 'blank reason', body: { ...validBody, reason: '     ' } },
        { label: 'long reason', body: { ...validBody, reason: 'a'.repeat(501) } },
        { label: 'negative expectedVersion', body: { ...validBody, expectedVersion: -1 } },
        { label: 'float expectedVersion', body: { ...validBody, expectedVersion: 1.5 } },
        { label: 'extra top-level field', body: { ...validBody, extra: true } },
      ]

      for (const item of invalidBodies) {
        const res = await dev.root(
          'PATCH',
          api.apiPath('/system/policy-center/app-settings'),
          item.body,
        )
        expect(bodyOf(res).code, item.label).toBe(CODE.BAD_REQUEST_DATA_ERROR)
      }

      // 值内未知字段按 normalizeFamilyValue 口径被剔除（兼容旧字段如 adminSignup），不落库
      const stripped = await dev.root('PATCH', api.apiPath('/system/policy-center/app-settings'), {
        ...validBody,
        value: { methodsRequiredCount: 2, unknownLegacyField: 1 },
      })
      expectOk(stripped, 'unknown value field normalized')
      const strippedView = bodyOf<MutationView>(stripped).data
      expect(strippedView.effective?.value).toEqual({ methodsRequiredCount: 2 })
    })

    it('有效更新：revision / actor / reason trim / 审计指标 / legacy 行删除 / APP:SETTING 投影 / 读取委托', async () => {
      const dev = as(developerTokens!)
      const auditBefore = await auditPolicyUpdates()

      // 预置 legacy app_setting 影子行：更新成功后必须被删除
      await pg().query(
        `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
         VALUES ('legacy mfa', $1, '{"methodsRequiredCount":1}', 'auth')`,
        [KEY],
      )

      const res = await dev.root('PATCH', api.apiPath('/system/policy-center/app-settings'), {
        key: KEY,
        value: { methodsRequiredCount: 2 },
        expectedVersion: 0,
        reason: '  pc update one  ',
      })
      expectOk(res, 'family update')
      const data = bodyOf<MutationView>(res).data
      expect(data.revision).toMatchObject({
        kind: 'family-value',
        policyKey: KEY,
        scope: {},
        before: { value: { methodsRequiredCount: 1 } },
        after: { value: { methodsRequiredCount: 2 } },
        actorId: developerUserId,
        actorName: developerUserName,
        reason: 'pc update one',
        mode: 'enforce',
        version: 1,
        expiresAt: null,
      })
      expect(data.revision.id).toMatch(/^[0-9a-f-]{36}$/i)
      expect(data.revision.diff).toEqual({
        changedFields: ['value'],
        addedFields: [],
        removedFields: [],
      })
      expect(data.effective).toMatchObject({
        key: KEY,
        scope: {},
        value: { methodsRequiredCount: 2 },
        source: 'policy-center',
        version: 1,
        readFailed: false,
        mode: 'enforce',
        configuredMode: 'enforce',
      })

      const valueRows = await pg().query<
        Array<{ value: Record<string, unknown>; version: number; updated_by: string | null }>
      >('SELECT value, version, updated_by FROM sys_policy_value WHERE policy_key = $1', [KEY])
      expect(valueRows).toEqual([
        { value: { methodsRequiredCount: 2 }, version: 1, updated_by: developerUserId },
      ])
      const revisionRows = await pg().query<Array<{ id: string; reason: string }>>(
        'SELECT id, reason FROM sys_policy_revision WHERE policy_key = $1',
        [KEY],
      )
      expect(revisionRows).toEqual([{ id: data.revision.id, reason: 'pc update one' }])

      const legacyRows = await pg().query('SELECT 1 FROM app_setting WHERE setting_key = $1', [KEY])
      expect(legacyRows).toEqual([])

      const cached = await app.get(AppTechCacheAppSettingsService).getAppSettings()
      expect((cached as Record<string, string> | null)?.[KEY]).toBe(
        JSON.stringify({ methodsRequiredCount: 2 }),
      )

      // 审计走 AuthAudit 指标（同进程真实服务），每次写 +1
      expect(await auditPolicyUpdates()).toBe(auditBefore + 1)

      // 读取委托：AppSettingRepositoryService.findAppSettingByKey 对迁移键读 Policy Center 权威值
      const delegated = await app
        .get(AppSettingRepositoryService)
        .findAppSettingByKey<{ methodsRequiredCount: number }>(KEY)
      expect(delegated).toEqual({ methodsRequiredCount: 2 })
    })

    it('CAS：stale expectedVersion(0/99) → 40003 且不落 revision；并发同版本恰一成功', async () => {
      expectOk(await updateValue({ methodsRequiredCount: 2 }, 0), 'seed v1')

      const stale = await updateValue({ methodsRequiredCount: 3 }, 0)
      expect(bodyOf(stale).code).toBe(CODE.BAD_REQUEST_DATA_STALE)
      const stale2 = await updateValue({ methodsRequiredCount: 3 }, 99)
      expect(bodyOf(stale2).code).toBe(CODE.BAD_REQUEST_DATA_STALE)
      expect(
        await pg().query<Array<{ version: number }>>(
          'SELECT version FROM sys_policy_value WHERE policy_key = $1',
          [KEY],
        ),
      ).toEqual([{ version: 1 }])
      expect(
        await pg().query<Array<{ c: number }>>(
          'SELECT count(*)::int AS c FROM sys_policy_revision WHERE policy_key = $1',
          [KEY],
        ),
      ).toEqual([{ c: 1 }])

      const [resA, resB] = await Promise.all([
        updateValue({ methodsRequiredCount: 3 }, 1, 'concurrent A reason'),
        updateValue({ methodsRequiredCount: 1 }, 1, 'concurrent B reason'),
      ])
      const codes = [bodyOf(resA).code, bodyOf(resB).code].sort((a, b) => a - b)
      expect(codes).toEqual([20000, CODE.BAD_REQUEST_DATA_STALE])
      const winnerValue = bodyOf(resA).code === 20000 ? 3 : 1
      const rows = await pg().query<Array<{ value: Record<string, unknown>; version: number }>>(
        'SELECT value, version FROM sys_policy_value WHERE policy_key = $1',
        [KEY],
      )
      expect(rows).toEqual([{ value: { methodsRequiredCount: winnerValue }, version: 2 }])
      expect(
        await pg().query<Array<{ c: number }>>(
          'SELECT count(*)::int AS c FROM sys_policy_revision WHERE policy_key = $1',
          [KEY],
        ),
      ).toEqual([{ c: 2 }])
      expect(winnerValue).toBe(
        bodyOf(resA).code === 20000
          ? (bodyOf<MutationView>(resA).data.effective?.value as { methodsRequiredCount: number })
              .methodsRequiredCount
          : (bodyOf<MutationView>(resB).data.effective?.value as { methodsRequiredCount: number })
              .methodsRequiredCount,
      )
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // modes
  // ───────────────────────────────────────────────────────────────────────────
  describe('PATCH modes：observe/enforce 约束、到期清理与到期投影', () => {
    it('observe 必须提供未来 expiresAt；enforce 清空到期；非法/越权族拒绝', async () => {
      const dev = as(developerTokens!)
      const invalidModes: Array<{ label: string; body: Record<string, unknown> }> = [
        {
          label: 'observe missing expiresAt',
          body: { policyKey: MODE_KEY, mode: 'observe', expectedVersion: 0, reason: REASON },
        },
        {
          label: 'observe blank expiresAt',
          body: {
            policyKey: MODE_KEY,
            mode: 'observe',
            expiresAt: '   ',
            expectedVersion: 0,
            reason: REASON,
          },
        },
        {
          label: 'observe invalid ISO',
          body: {
            policyKey: MODE_KEY,
            mode: 'observe',
            expiresAt: 'not-a-date',
            expectedVersion: 0,
            reason: REASON,
          },
        },
        {
          label: 'observe past',
          body: {
            policyKey: MODE_KEY,
            mode: 'observe',
            expiresAt: new Date(Date.now() - 60_000).toISOString(),
            expectedVersion: 0,
            reason: REASON,
          },
        },
        {
          label: 'invalid mode enum',
          body: { policyKey: MODE_KEY, mode: 'audit', expectedVersion: 0, reason: REASON },
        },
        {
          label: 'unknown policy key',
          body: { policyKey: 'auth.unknown', mode: 'enforce', expectedVersion: 0, reason: REASON },
        },
        {
          label: 'observe not allowed family',
          body: {
            policyKey: 'auth.realm-policy',
            mode: 'observe',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            expectedVersion: 0,
            reason: REASON,
          },
        },
        {
          label: 'global family non-empty scope',
          body: {
            policyKey: MODE_KEY,
            scope: { realm: 'admin' },
            mode: 'enforce',
            expectedVersion: 0,
            reason: REASON,
          },
        },
        {
          label: 'client-policy missing scope',
          body: {
            policyKey: 'auth.client-policy',
            mode: 'enforce',
            expectedVersion: 0,
            reason: REASON,
          },
        },
        {
          label: 'client-policy partial scope',
          body: {
            policyKey: 'auth.client-policy',
            scope: { realm: 'admin' },
            mode: 'observe',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            expectedVersion: 0,
            reason: REASON,
          },
        },
        {
          label: 'stale expectedVersion',
          body: {
            policyKey: MODE_KEY,
            mode: 'enforce',
            expectedVersion: 7,
            reason: REASON,
          },
        },
        {
          label: 'short reason',
          body: { policyKey: MODE_KEY, mode: 'enforce', expectedVersion: 0, reason: 'x' },
        },
      ]
      for (const item of invalidModes) {
        const res = await patchMode(item.body)
        expect(bodyOf(res).code, item.label).toBe(
          item.body.expectedVersion === 7
            ? CODE.BAD_REQUEST_DATA_STALE
            : CODE.BAD_REQUEST_DATA_ERROR,
        )
      }

      const future = new Date(Date.now() + 3_600_000).toISOString()
      const observe = await patchMode({
        policyKey: MODE_KEY,
        mode: 'observe',
        expiresAt: future,
        expectedVersion: 0,
        reason: 'observe temporary',
      })
      expectOk(observe, 'set observe')
      const observeData = bodyOf<MutationView>(observe).data
      expect(observeData.revision).toMatchObject({
        kind: 'mode',
        policyKey: MODE_KEY,
        scope: {},
        before: { mode: 'enforce', expiresAt: null },
        after: { mode: 'observe', expiresAt: future },
        mode: 'observe',
        version: 1,
      })
      expect(observeData.mode).toMatchObject({
        policyKey: MODE_KEY,
        scope: {},
        configuredMode: 'observe',
        effectiveMode: 'observe',
        expiresAt: future,
        expired: false,
        version: 1,
      })

      const effective = await dev.root(
        'GET',
        api.apiPath(`/system/policy-center/effective?key=${MODE_KEY}`),
      )
      expectOk(effective, 'effective after observe')
      expect(bodyOf<EffectiveResponse>(effective).data.items[0]).toMatchObject({
        key: MODE_KEY,
        configuredMode: 'observe',
        mode: 'observe',
        modeExpiresAt: future,
        modeExpired: false,
      })

      // enforce 清空 expiresAt（即使客户端传了 expiresAt）
      const enforce = await patchMode({
        policyKey: MODE_KEY,
        mode: 'enforce',
        expiresAt: future,
        expectedVersion: 1,
        reason: 'back to enforce',
      })
      expectOk(enforce, 'set enforce')
      const enforceData = bodyOf<MutationView>(enforce).data
      expect(enforceData.mode).toMatchObject({
        configuredMode: 'enforce',
        effectiveMode: 'enforce',
        expiresAt: null,
        expired: false,
        version: 2,
      })
      expect(enforceData.revision.version).toBe(2)

      // 过期 observe：API 投影 configured=observe / effective=enforce / expired=true
      const observeAgain = await patchMode({
        policyKey: MODE_KEY,
        mode: 'observe',
        expiresAt: future,
        expectedVersion: 2,
        reason: 'observe expired boundary',
      })
      expectOk(observeAgain, 'set observe again')
      await pg().query(
        `UPDATE sys_policy_mode
            SET expires_at = now() - interval '1 second'
          WHERE policy_key = $1 AND scope_key = '{}'`,
        [MODE_KEY],
      )
      const expiredEffective = await dev.root(
        'GET',
        api.apiPath(`/system/policy-center/effective?key=${MODE_KEY}`),
      )
      expectOk(expiredEffective, 'effective expired observe')
      expect(bodyOf<EffectiveResponse>(expiredEffective).data.items[0]).toMatchObject({
        key: MODE_KEY,
        configuredMode: 'observe',
        mode: 'enforce',
        modeExpired: true,
      })
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // revisions / detail / immutability
  // ───────────────────────────────────────────────────────────────────────────
  describe('revisions / detail：过滤、分页、diff、不可变性', () => {
    it('两条更新后：列表过滤/分页边界、详情 diff、旧 revision 不可变', async () => {
      const dev = as(developerTokens!)
      const first = await updateValue({ methodsRequiredCount: 2 }, 0, 'first change reason')
      expectOk(first, 'v1')
      const second = await updateValue({ methodsRequiredCount: 3 }, 1, 'second change reason')
      expectOk(second, 'v2')
      const rev1 = bodyOf<MutationView>(first).data.revision
      const rev2 = bodyOf<MutationView>(second).data.revision

      const list = await listRevisions({ policyKey: KEY })
      expectOk(list, 'list revisions')
      const listData = bodyOf<RevisionListResponse>(list).data
      expect(listData.total).toBe(2)
      expect(listData.data.map((item) => item.id)).toEqual([rev2.id, rev1.id])
      expect(listData.data[0]?.reason).toBe('second change reason')
      expect(listData.data[1]?.reason).toBe('first change reason')

      const paged1 = await listRevisions({ policyKey: KEY, page: 1, pageSize: 1 })
      expectOk(paged1, 'page 1')
      expect(bodyOf<RevisionListResponse>(paged1).data).toMatchObject({
        total: 2,
        data: [{ id: rev2.id }],
      })
      const paged2 = await listRevisions({ policyKey: KEY, page: 2, pageSize: 1 })
      expectOk(paged2, 'page 2')
      expect(bodyOf<RevisionListResponse>(paged2).data).toMatchObject({
        total: 2,
        data: [{ id: rev1.id }],
      })

      const pageZero = await listRevisions({ policyKey: KEY, page: 0, pageSize: 0 })
      expectOk(pageZero, 'page 0 size 0 clamped')
      const pageZeroData = bodyOf<RevisionListResponse>(pageZero).data
      expect(pageZeroData.total).toBe(2)
      expect(pageZeroData.data).toHaveLength(1)

      const beyond = await listRevisions({ policyKey: KEY, page: 99, pageSize: 50 })
      expectOk(beyond, 'page beyond')
      expect(bodyOf<RevisionListResponse>(beyond).data).toEqual({ data: [], total: 2 })

      const capped = await listRevisions({ policyKey: KEY, pageSize: 10000 })
      expectOk(capped, 'pageSize capped')

      expectOk(await listRevisions({ policyKey: KEY, kind: 'family-value' }), 'kind filter')
      expect(
        bodyOf<RevisionListResponse>(await listRevisions({ policyKey: KEY, kind: 'mode' })).data
          .total,
      ).toBe(0)
      expect(
        bodyOf<RevisionListResponse>(await listRevisions({ policyKey: KEY, scopeKey: '{}' })).data
          .total,
      ).toBe(2)
      expectOk(await listRevisions({ policyKey: KEY, actorId: developerUserId }), 'actor filter')
      expect(
        bodyOf<RevisionListResponse>(await listRevisions({ policyKey: KEY, actorId: randomUUID() }))
          .data.total,
      ).toBe(0)
      expect(
        bodyOf<RevisionListResponse>(
          await listRevisions({
            policyKey: KEY,
            from: new Date(Date.now() + 86_400_000).toISOString(),
          }),
        ).data.total,
      ).toBe(0)
      expect(
        bodyOf<RevisionListResponse>(
          await listRevisions({ policyKey: KEY, to: new Date(Date.now() + 60_000).toISOString() }),
        ).data.total,
      ).toBe(2)
      const badDate = await listRevisions({ policyKey: KEY, from: 'not-a-date' })
      expect(bodyOf(badDate).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)

      const detail = await dev.root(
        'GET',
        api.apiPath(`/system/policy-center/revisions/${rev1.id}`),
      )
      expectOk(detail, 'revision detail')
      const detailData = bodyOf<RevisionView>(detail).data
      expect(detailData).toEqual(rev1)
      expect(detailData.diff).toEqual({
        changedFields: ['value'],
        addedFields: [],
        removedFields: [],
      })

      const notFound = await dev.root(
        'GET',
        api.apiPath(`/system/policy-center/revisions/${randomUUID()}`),
      )
      expect(bodyOf(notFound).code).toBe(CODE.NOT_FOUND_DATA_NOT_FOUND)

      // 追加新 revision 后旧 revision 逐字段不变（append-only）
      const third = await updateValue({ methodsRequiredCount: 2 }, 2, 'third change reason')
      expectOk(third, 'v3')
      const rev1Again = await dev.root(
        'GET',
        api.apiPath(`/system/policy-center/revisions/${rev1.id}`),
      )
      expect(bodyOf<RevisionView>(rev1Again).data).toEqual(rev1)
      expect(
        await pg().query<Array<{ c: number }>>(
          'SELECT count(*)::int AS c FROM sys_policy_revision WHERE policy_key = $1',
          [KEY],
        ),
      ).toEqual([{ c: 3 }])
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // rollback
  // ───────────────────────────────────────────────────────────────────────────
  describe('POST rollback：before / after / stale / not-found / mode', () => {
    it('family-value：默认 before 与显式 after 均追加新 revision；旧 revision 保持；错误边界受控', async () => {
      const dev = as(developerTokens!)
      const v1 = await updateValue({ methodsRequiredCount: 2 }, 0, 'rollback setup v1')
      expectOk(v1, 'v1')
      const v2 = await updateValue({ methodsRequiredCount: 3 }, 1, 'rollback setup v2')
      expectOk(v2, 'v2')
      const rev1 = bodyOf<MutationView>(v1).data.revision
      const rev2 = bodyOf<MutationView>(v2).data.revision

      const rollback = async (body: Record<string, unknown>) =>
        dev.root('POST', api.apiPath('/system/policy-center/rollback'), body)

      // 无效边界：不存在的 revision / 非法 target / stale / 缺 reason
      const missing = await rollback({
        revisionId: randomUUID(),
        expectedVersion: 2,
        reason: 'missing revision',
      })
      expect(bodyOf(missing).code).toBe(CODE.NOT_FOUND_DATA_NOT_FOUND)

      const badTarget = await rollback({
        revisionId: rev1.id,
        target: 'sideways',
        expectedVersion: 2,
        reason: 'bad target',
      })
      expect(bodyOf(badTarget).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)

      const stale = await rollback({
        revisionId: rev1.id,
        expectedVersion: 1,
        reason: 'stale rollback',
      })
      expect(bodyOf(stale).code).toBe(CODE.BAD_REQUEST_DATA_STALE)

      const noReason = await rollback({
        revisionId: rev1.id,
        expectedVersion: 2,
      })
      expect(bodyOf(noReason).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)

      // 默认 target=before：rev1.before = value 1 → 当前 3 回到 1
      const back = await rollback({
        revisionId: rev1.id,
        expectedVersion: 2,
        reason: 'rollback rev1 before',
      })
      expectOk(back, 'rollback before')
      const backData = bodyOf<MutationView>(back).data
      expect(backData.revision).toMatchObject({
        kind: 'family-value',
        policyKey: KEY,
        before: { value: { methodsRequiredCount: 3 } },
        after: { value: { methodsRequiredCount: 1 } },
        reason: 'rollback rev1 before',
        version: 3,
      })
      expect(backData.effective).toMatchObject({
        value: { methodsRequiredCount: 1 },
        source: 'policy-center',
        version: 3,
      })
      // rev1 原行不变
      const rev1After = await dev.root(
        'GET',
        api.apiPath(`/system/policy-center/revisions/${rev1.id}`),
      )
      expect(bodyOf<RevisionView>(rev1After).data).toEqual(rev1)

      // 显式 target=after：rev2.after = value 3 → 当前 1 回到 3
      const forward = await rollback({
        revisionId: rev2.id,
        target: 'after',
        expectedVersion: 3,
        reason: 'rollback rev2 after',
      })
      expectOk(forward, 'rollback after')
      const forwardData = bodyOf<MutationView>(forward).data
      expect(forwardData.revision).toMatchObject({
        version: 4,
        before: { value: { methodsRequiredCount: 1 } },
        after: { value: { methodsRequiredCount: 3 } },
      })
      expect(forwardData.effective?.value).toEqual({ methodsRequiredCount: 3 })
      const list = await listRevisions({ policyKey: KEY })
      expect(bodyOf<RevisionListResponse>(list).data.total).toBe(4)
    })

    it('mode revision rollback：回到 before（enforce）并追加 mode revision', async () => {
      const dev = as(developerTokens!)
      const future = new Date(Date.now() + 3_600_000).toISOString()
      const observe = await patchMode({
        policyKey: MODE_KEY,
        mode: 'observe',
        expiresAt: future,
        expectedVersion: 0,
        reason: 'mode observe setup',
      })
      expectOk(observe, 'observe setup')
      const modeRevision = bodyOf<MutationView>(observe).data.revision

      const rollback = await dev.root('POST', api.apiPath('/system/policy-center/rollback'), {
        revisionId: modeRevision.id,
        expectedVersion: 1,
        reason: 'rollback mode to enforce',
      })
      expectOk(rollback, 'mode rollback')
      const data = bodyOf<MutationView>(rollback).data
      expect(data.revision).toMatchObject({
        kind: 'mode',
        policyKey: MODE_KEY,
        mode: 'enforce',
        version: 2,
      })
      expect(data.mode).toMatchObject({
        configuredMode: 'enforce',
        effectiveMode: 'enforce',
        expiresAt: null,
        expired: false,
        version: 2,
      })
      const effective = await dev.root(
        'GET',
        api.apiPath(`/system/policy-center/effective?key=${MODE_KEY}`),
      )
      expect(bodyOf<EffectiveResponse>(effective).data.items[0]).toMatchObject({
        configuredMode: 'enforce',
        mode: 'enforce',
        modeExpired: false,
      })
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // simulate
  // ───────────────────────────────────────────────────────────────────────────
  describe('POST simulate：全 section / 无效草稿 / 空与大输入 / 零写入', () => {
    async function stateSnapshot() {
      const counts = await pg().query<Array<{ values: number; revisions: number; modes: number }>>(
        `SELECT
           (SELECT count(*)::int FROM sys_policy_value) AS values,
           (SELECT count(*)::int FROM sys_policy_revision) AS revisions,
           (SELECT count(*)::int FROM sys_policy_mode) AS modes`,
      )
      const cache = await app.get(AppTechCacheAppSettingsService).getAppSettings()
      return { counts, cache: JSON.stringify(cache ?? null) }
    }

    it('matrix 默认枚举全量；matrix=false 空输入零样本；所有 section 可组合输出', async () => {
      const before = await stateSnapshot()

      const defaultRes = await simulate({})
      expectOk(defaultRes, 'simulate default')
      const defaultData = bodyOf<{
        summary: {
          total: number
          changed: number
          allowedBefore: number
          allowedAfter: number
          deniedDelta: number
        }
        samples: Array<{ id: string; kind: string; changed: boolean }>
        validationErrors: string[]
      }>(defaultRes).data
      expect(defaultData.validationErrors).toEqual([])
      expect(defaultData.summary.total).toBe(defaultData.samples.length)
      expect(defaultData.summary.total).toBeGreaterThan(0)
      expect(defaultData.summary.changed).toBe(0)
      const kinds = new Set(defaultData.samples.map((sample) => sample.kind))
      expect(kinds.has('login-entry')).toBe(true)
      expect(kinds.has('registration')).toBe(true)
      expect(kinds.has('obligation-cap')).toBe(true)
      expect(kinds.has('obligation-sign')).toBe(true)
      expect(kinds.has('obligation-device')).toBe(true)
      expect(kinds.has('mfa')).toBe(true)
      expect(kinds.has('qr-confirmation')).toBe(true)

      const empty = await simulate({ matrix: false })
      expectOk(empty, 'simulate empty')
      expect(bodyOf<{ samples: unknown[]; summary: { total: number } }>(empty).data).toMatchObject({
        samples: [],
        summary: { total: 0, changed: 0, allowedBefore: 0, allowedAfter: 0, deniedDelta: 0 },
        validationErrors: [],
      })

      const full = await simulate({
        matrix: false,
        clientPolicies: [
          { realm: 'admin', clientType: 'admin-web', patch: { maxSessions: 7, requireMfa: true } },
        ],
        appSettings: [{ key: KEY, value: { methodsRequiredCount: 2 } }],
        loginEntries: [{ realm: 'admin', clientType: 'admin-web', channel: 'opaque' }],
        registrations: [{ channel: 'otp', clientType: 'miniapp', newUserSignup: true }],
        obligations: [
          { realm: 'app', clientType: 'miniapp', occurrence: 'cap' },
          { realm: 'admin', clientType: 'admin-web', occurrence: 'sign' },
          { realm: 'admin', clientType: 'admin-web', occurrence: 'device' },
        ],
        mfa: [{ realm: 'admin', clientType: 'admin-web', effectiveRoleNames: ['admin'] }],
        qrConfirmations: [
          {
            targetRealm: 'admin',
            allowedRealms: ['admin'],
            confirmerRealm: 'admin',
            confirmerClientType: 'admin-web',
          },
        ],
        capabilities: true,
      })
      expectOk(full, 'simulate full sections')
      const fullData = bodyOf<{
        summary: { total: number; changed: number }
        samples: Array<{
          id: string
          kind: string
          changed: boolean
          before: unknown
          after: unknown
        }>
        validationErrors: string[]
      }>(full).data
      expect(fullData.validationErrors).toEqual([])
      expect(fullData.summary.total).toBe(fullData.samples.length)
      expect(fullData.samples.map((sample) => sample.kind)).toEqual(
        expect.arrayContaining([
          'app-setting',
          'login-entry',
          'registration',
          'obligation-cap',
          'obligation-sign',
          'obligation-device',
          'mfa',
          'qr-confirmation',
          'capabilities',
        ]),
      )
      const mfaDraft = fullData.samples.find((sample) => sample.id === `app-setting:${KEY}`)
      expect(mfaDraft).toMatchObject({
        changed: true,
        after: { methodsRequiredCount: 2 },
      })
      expect(fullData.samples.filter((sample) => sample.kind === 'capabilities')).toHaveLength(4)
      expect(fullData.summary.changed).toBeGreaterThanOrEqual(1)

      // 大输入 & 非法样本：边界有界，不写库
      const largeEntries = Array.from({ length: 50 }, () => ({
        realm: 'app',
        clientType: 'miniapp',
        channel: 'otp',
      }))
      const large = await simulate({ matrix: false, loginEntries: largeEntries })
      expectOk(large, 'simulate large login entries')
      const largeData = bodyOf<{ summary: { total: number }; samples: unknown[] }>(large).data
      expect(largeData.summary.total).toBe(50)
      expect(largeData.samples).toHaveLength(50)

      const invalidSample = await simulate({
        matrix: false,
        loginEntries: [{ realm: 'bad', clientType: 'miniapp', channel: 'otp' }],
      })
      expectOk(invalidSample, 'simulate invalid login sample')
      expect(
        bodyOf<{ samples: Array<{ before: unknown; after: unknown; changed: boolean }> }>(
          invalidSample,
        ).data.samples[0],
      ).toMatchObject({
        before: { allow: false, reason: 'invalid_input' },
        after: { allow: false, reason: 'invalid_input' },
        changed: false,
      })

      const after = await stateSnapshot()
      expect(after).toEqual(before)
    })

    it('无效草稿（未知族 / 只读族 / 非法值 / 非法 clientPolicy / extra field）→ 40099 且零写入', async () => {
      const before = await stateSnapshot()
      const invalidDrafts: Array<{ label: string; body: Record<string, unknown> }> = [
        {
          label: 'unknown appSettings key',
          body: { matrix: false, appSettings: [{ key: 'app.unknown', value: {} }] },
        },
        {
          label: 'read-only appSettings key',
          body: { matrix: false, appSettings: [{ key: 'auth.realm-policy', value: {} }] },
        },
        {
          label: 'invalid appSettings value',
          body: { matrix: false, appSettings: [{ key: KEY, value: { methodsRequiredCount: 9 } }] },
        },
        {
          label: 'invalid clientPolicies scope',
          body: {
            matrix: false,
            clientPolicies: [{ realm: 'nope', clientType: 'admin-web', patch: { maxSessions: 7 } }],
          },
        },
        {
          label: 'unknown clientPolicy patch field',
          body: {
            matrix: false,
            clientPolicies: [
              { realm: 'admin', clientType: 'admin-web', patch: { unknownField: true } },
            ],
          },
        },
        {
          label: 'invalid clientPolicy patch value',
          body: {
            matrix: false,
            clientPolicies: [
              { realm: 'admin', clientType: 'admin-web', patch: { maxSessions: 0 } },
            ],
          },
        },
        {
          label: 'cross-field allow + maxSessions=1',
          body: {
            matrix: false,
            clientPolicies: [
              {
                realm: 'admin',
                clientType: 'admin-web',
                patch: { onNewLogin: 'allow', maxSessions: 1 },
              },
            ],
          },
        },
        {
          label: 'extra top-level field',
          body: { matrix: false, unexpected: true },
        },
        {
          label: 'matrix wrong type',
          body: { matrix: 'yes' },
        },
      ]

      for (const item of invalidDrafts) {
        const res = await simulate(item.body)
        expect(bodyOf(res).code, item.label).toBe(CODE.BAD_REQUEST_DATA_ERROR)
      }
      expect(await stateSnapshot()).toEqual(before)
    })

    it('非数组顶层 section / 嵌套畸形字段 → 受控 40099（不静默丢弃、不 50000）', async () => {
      const before = await stateSnapshot()
      const sections = [
        'clientPolicies',
        'appSettings',
        'loginEntries',
        'registrations',
        'obligations',
        'mfa',
        'qrConfirmations',
      ] as const
      for (const section of sections) {
        for (const bad of [null, 'not-array', 123, { a: 1 }]) {
          const res = await simulate({ matrix: false, [section]: bad })
          expect(bodyOf(res).code, `${section}=${JSON.stringify(bad)}`).toBe(
            CODE.BAD_REQUEST_DATA_ERROR,
          )
        }
      }

      const nestedMalformed: Array<{ label: string; body: Record<string, unknown> }> = [
        {
          label: 'mfa effectiveRoleNames string',
          body: {
            matrix: false,
            mfa: [{ realm: 'admin', clientType: 'admin-web', effectiveRoleNames: 'admin' }],
          },
        },
        {
          label: 'mfa effectiveRoleNames object',
          body: {
            matrix: false,
            mfa: [
              { realm: 'admin', clientType: 'admin-web', effectiveRoleNames: { role: 'admin' } },
            ],
          },
        },
        {
          label: 'mfa effectiveRoleNames number',
          body: {
            matrix: false,
            mfa: [{ realm: 'admin', clientType: 'admin-web', effectiveRoleNames: 42 }],
          },
        },
        {
          label: 'mfa effectiveRoleNames non-string item',
          body: {
            matrix: false,
            mfa: [{ realm: 'admin', clientType: 'admin-web', effectiveRoleNames: [1, 'admin'] }],
          },
        },
        {
          label: 'registrations newUserSignup string',
          body: {
            matrix: false,
            registrations: [{ channel: 'otp', clientType: 'miniapp', newUserSignup: 'true' }],
          },
        },
        {
          label: 'qrConfirmations allowedRealms string',
          body: {
            matrix: false,
            qrConfirmations: [
              {
                targetRealm: null,
                allowedRealms: 'admin',
                confirmerRealm: 'admin',
                confirmerClientType: 'admin-web',
              },
            ],
          },
        },
        {
          label: 'obligations occurrence invalid enum',
          body: {
            matrix: false,
            obligations: [{ realm: 'admin', clientType: 'admin-web', occurrence: 'nope' }],
          },
        },
        {
          label: 'loginEntries realm number',
          body: {
            matrix: false,
            loginEntries: [{ realm: 123, clientType: 'admin-web', channel: 'opaque' }],
          },
        },
      ]
      for (const item of nestedMalformed) {
        const res = await simulate(item.body)
        expect(bodyOf(res).code, item.label).toBe(CODE.BAD_REQUEST_DATA_ERROR)
      }
      expect(await stateSnapshot()).toEqual(before)
    })

    it('合法相似输入：mfa effectiveRoleNames 字符串数组正常返回样本', async () => {
      const res = await simulate({
        matrix: false,
        mfa: [
          { realm: 'admin', clientType: 'admin-web', effectiveRoleNames: ['admin', 'visitor'] },
        ],
      })
      expectOk(res, 'simulate valid mfa role names')
      const data = bodyOf<{
        samples: Array<{ kind: string; id: string; before: unknown; after: unknown }>
      }>(res).data
      expect(data.samples).toHaveLength(1)
      expect(data.samples[0]).toMatchObject({
        kind: 'mfa',
        id: 'mfa:admin:admin-web:admin,visitor',
      })
    })
  })
  it('revisions 非数字 / 非法分页参数返回受控 40099；非法 actorId 返回 40002', async () => {
    const invalidQueries: Array<Record<string, string>> = [
      { policyKey: KEY, page: 'abc' },
      { policyKey: KEY, pageSize: 'xyz' },
      { policyKey: KEY, page: '1.5' },
      { policyKey: KEY, pageSize: '1e3' },
    ]
    for (const query of invalidQueries) {
      const res = await listRevisions(query)
      expect(bodyOf(res).code, JSON.stringify(query)).toBe(CODE.BAD_REQUEST_DATA_ERROR)
    }
    const badActor = await listRevisions({ policyKey: KEY, actorId: 'not-a-uuid' })
    expect(bodyOf(badActor).code).toBe(CODE.BAD_REQUEST_INVALID_ID)
  })

  it('revisions/:id 非 UUID 返回 40002；rollback 非 UUID revisionId 返回 40099', async () => {
    const res = await as(developerTokens!).root(
      'GET',
      api.apiPath('/system/policy-center/revisions/not-a-uuid'),
    )
    expect(bodyOf(res).code).toBe(CODE.BAD_REQUEST_INVALID_ID)

    const rollback = await as(developerTokens!).root(
      'POST',
      api.apiPath('/system/policy-center/rollback'),
      {
        revisionId: 'not-a-uuid',
        expectedVersion: 0,
        reason: REASON,
      },
    )
    expect(bodyOf(rollback).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)
  })
})
