import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../../helpers/api-client'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { AuthOpaqueCoreService, PolicyCenterRuntimeCache } from '@walnut-server/auth'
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
 * Policy Center 运行期预览 API（真实 HTTP + PG/Redis）：
 * - catalog/effective/exceptions 纳入五个 preview 族与 observeStrategy 字段；
 * - 安全族拒绝 observe，遗留 observe 行在 effective 恒投影为 enforce；
 * - preview 族 observe 到期投影 / enforce 恢复 / CAS / schema 边界；
 * - simulate observation 窗口样本（精确到期 / 到期提醒边界 / 非法输入 / 非对象忽略）且零写入；
 * - admin / developer 权限边界与 mode rollback。
 */

const PREVIEW_KEYS = [
  'auth.cleanup.retention',
  'auth.observation.thresholds',
  'auth.risk.thresholds',
  'auth.session.runtime',
  'auth.event-bus.tunables',
] as const
const SECURITY_KEYS = [
  'app.auth.mfa',
  'app.auth.email',
  'auth.client-policy',
  'auth.realm-policy',
  'auth.admission-overrides',
] as const
const ALL_KEYS = [...PREVIEW_KEYS, ...SECURITY_KEYS]
const REASON = 'policy runtime api integration test'
const DEFAULT_CLEANUP_VALUE = {
  rtRetentionDays: 7,
  logRetentionDays: 180,
  orphanMinAgeMs: 3_600_000,
  dryRun: false,
} as const

const CODE = WalnutAdminConstAppResponseCode

interface EffectiveItem {
  key: string
  scope: Record<string, unknown>
  value: unknown
  source: string
  version: number
  readFailed: boolean
  mode: string
  configuredMode: string
  modeExpiresAt: string | null
  modeExpired: boolean
  note: string | null
}

interface SimulationSample {
  id: string
  kind: string
  input: unknown
  before: unknown
  after: unknown
  changed: boolean
  policyKey: string | null
  policyVersion: string | null
  mode: string | null
}

interface SimulationResponse {
  summary: { total: number; changed: number }
  samples: SimulationSample[]
  validationErrors: string[]
}

describe('Policy Center runtime preview API（真实 HTTP）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let seed8 = ''

  let rootTokens: WalnutAuthTokens | null = null
  let developerTokens: WalnutAuthTokens | null = null
  let adminTokens: WalnutAuthTokens | null = null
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
    roleName: 'admin' | 'developer',
  ): Promise<{ userId: string; userName: string; password: string }> {
    const configService = app.get(ConfigService)
    const opaqueCore = app.get(AuthOpaqueCoreService)
    const userShared = app.get(SysUserSharedService)
    const appName = configService.get<string>('app.name')!

    const suffix = randomUUID().slice(0, 8)
    const userName = `${prefix}-${seed8}-${suffix}`
    const password = `Pr-${randomUUID().slice(0, 12)}#91`

    await pg().query(
      'INSERT INTO sys_role (id, role_name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [WALNUT_DEFAULT_VISITOR_ROLE_UUID, `pr-fallback-${suffix}`],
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
      throw new Error(`[policy-runtime-api] seed role ${roleName} missing`)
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
    await seedSensitiveEmailAnchor(app, fixture.userId, 'pr')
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
    for (const key of ALL_KEYS) {
      await pg().query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [key])
      await pg().query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [key])
      await pg().query('DELETE FROM sys_policy_value WHERE policy_key = $1', [key])
      await pg().query('DELETE FROM app_setting WHERE setting_key = $1', [key])
    }
    app.get(PolicyCenterRuntimeCache).clear()
    await restoreCache(baselineCache)
  }

  async function stateSnapshot() {
    const counts = await pg().query<
      Array<{ values: number; revisions: number; modes: number; settings: number }>
    >(
      `SELECT
         (SELECT count(*)::int FROM sys_policy_value) AS values,
         (SELECT count(*)::int FROM sys_policy_revision) AS revisions,
         (SELECT count(*)::int FROM sys_policy_mode) AS modes,
         (SELECT count(*)::int FROM app_setting) AS settings`,
    )
    const cache = await app.get(AppTechCacheAppSettingsService).getAppSettings()
    return {
      counts: counts[0],
      cache: JSON.stringify(cache ?? null),
    }
  }

  async function simulate(body: Record<string, unknown>) {
    return as(developerTokens!).root('POST', api.apiPath('/system/policy-center/simulate'), body)
  }

  async function patchMode(body: Record<string, unknown>, tokens = developerTokens!) {
    return as(tokens).root('PATCH', api.apiPath('/system/policy-center/modes'), body)
  }

  beforeAll(async () => {
    await opaque.ready
    seed8 = randomUUID().slice(0, 8)
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    deviceIds.push(api.deviceId)

    baselineCache = (await app.get(AppTechCacheAppSettingsService).getAppSettings()) ?? null
    await cleanupPolicyState()

    rootFixture = await registerRootUserFixture(app, pg(), `pr-root-${seed8}`)
    const developer = await createSeedRoleUser('pr-developer', 'developer')
    const admin = await createSeedRoleUser('pr-admin', 'admin')

    rootTokens = await loginOnClient({
      userId: rootFixture.userId,
      userName: rootFixture.userName,
      password: rootFixture.password,
    })
    developerTokens = await loginOnClient(developer)
    adminTokens = await loginOnClient(admin)
    api.setAuth(null)
  })

  afterEach(async () => {
    await clearThrottlerState(app)
    await cleanupPolicyState()
  })

  afterAll(async () => {
    if (app === undefined) return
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
  })

  it('catalog / effective / exceptions：预览族 observeStrategy 与默认值完整，只读调用零写入', async () => {
    expect(rootTokens).not.toBeNull()
    const dev = as(developerTokens!)
    const before = await stateSnapshot()

    const catalogRes = await dev.root('GET', api.apiPath('/system/policy-center/catalog'))
    expectOk(catalogRes, 'catalog')
    const catalog = bodyOf<{
      descriptors: Array<{
        key: string
        editable: boolean
        observeAllowed: boolean
        observeStrategy: string
        boundaryClass: string
        defaultValue: unknown
      }>
    }>(catalogRes).data

    for (const descriptor of catalog.descriptors) {
      expect(['preview', 'enforce-only']).toContain(descriptor.observeStrategy)
      expect(descriptor.observeAllowed, descriptor.key).toBe(
        descriptor.observeStrategy === 'preview',
      )
    }

    for (const key of PREVIEW_KEYS) {
      const descriptor = catalog.descriptors.find((item) => item.key === key)
      expect(descriptor, key).toMatchObject({
        editable: true,
        observeAllowed: true,
        observeStrategy: 'preview',
        boundaryClass: 'bounded-tunable',
      })
    }
    for (const key of SECURITY_KEYS) {
      const descriptor = catalog.descriptors.find((item) => item.key === key)
      expect(descriptor, key).toMatchObject({
        observeAllowed: false,
        observeStrategy: 'enforce-only',
      })
    }

    const effectiveRes = await dev.root('GET', api.apiPath('/system/policy-center/effective'))
    expectOk(effectiveRes, 'effective all')
    const effective = bodyOf<{ readFailed: boolean; items: EffectiveItem[] }>(effectiveRes).data
    expect(effective.readFailed).toBe(false)
    for (const key of PREVIEW_KEYS) {
      const item = effective.items.find((entry) => entry.key === key)
      const descriptor = catalog.descriptors.find((entry) => entry.key === key)
      expect(item, key).toMatchObject({
        key,
        scope: {},
        source: 'default',
        version: 0,
        readFailed: false,
        mode: 'enforce',
        configuredMode: 'enforce',
        modeExpiresAt: null,
        modeExpired: false,
      })
      expect(item?.value, `${key} default`).toEqual(descriptor?.defaultValue)
    }

    const exceptionsRes = await dev.root('GET', api.apiPath('/system/policy-center/exceptions'))
    expectOk(exceptionsRes, 'exceptions')
    const exceptions = bodyOf<{
      items: Array<{ kind: string; active: boolean; expired: boolean }>
      activeCount: number
      expiredCount: number
    }>(exceptionsRes).data
    expect(exceptions.activeCount + exceptions.expiredCount).toBe(exceptions.items.length)
    for (const item of exceptions.items) {
      expect(item.kind).toBe('auth-admission-override')
      expect(item.active).toBe(!item.expired)
    }

    expect(await stateSnapshot()).toEqual(before)
  })

  it('安全族拒绝 observe；库中遗留 observe 行在 effective 恒投影为 enforce', async () => {
    for (const key of SECURITY_KEYS) {
      const res = await patchMode({
        policyKey: key,
        mode: 'observe',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        expectedVersion: 0,
        reason: REASON,
      })
      expect(bodyOf(res).code, key).toBe(CODE.BAD_REQUEST_DATA_ERROR)
    }

    // 模拟历史遗留行（API 已拒绝写入，但仍可能有迁移前残留）：安全族 effective 必须忽略
    await pg().query(
      `INSERT INTO sys_policy_mode
         (policy_key, scope_key, scope, mode, reason, expires_at, version)
       VALUES ($1, '{}', '{}'::jsonb, 'observe', 'legacy observe row', $2, 1)`,
      ['app.auth.mfa', new Date(Date.now() + 3_600_000).toISOString()],
    )
    const effectiveRes = await as(developerTokens!).root(
      'GET',
      api.apiPath('/system/policy-center/effective?key=app.auth.mfa'),
    )
    expectOk(effectiveRes, 'effective security legacy observe')
    const item = bodyOf<{ items: EffectiveItem[] }>(effectiveRes).data.items[0]
    expect(item).toMatchObject({
      key: 'app.auth.mfa',
      source: 'default',
      mode: 'enforce',
      configuredMode: 'enforce',
      modeExpiresAt: null,
      modeExpired: false,
    })
  })

  it('preview 族 observe 过期投影 / enforce 恢复 / 值更新 CAS 与 schema 边界', async () => {
    const dev = as(developerTokens!)
    const future = new Date(Date.now() + 3_600_000).toISOString()
    for (const body of [
      { policyKey: 'auth.session.runtime', mode: 'observe', expectedVersion: 0, reason: REASON },
      {
        policyKey: 'auth.session.runtime',
        mode: 'observe',
        expiresAt: 'not-a-date',
        expectedVersion: 0,
        reason: REASON,
      },
      {
        policyKey: 'auth.session.runtime',
        mode: 'observe',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        expectedVersion: 0,
        reason: REASON,
      },
      {
        policyKey: 'auth.session.runtime',
        mode: 'audit',
        expectedVersion: 0,
        reason: REASON,
      },
    ]) {
      const res = await patchMode(body)
      expect(bodyOf(res).code, JSON.stringify(body)).toBe(CODE.BAD_REQUEST_DATA_ERROR)
    }

    const observeRes = await patchMode({
      policyKey: 'auth.session.runtime',
      mode: 'observe',
      expiresAt: future,
      expectedVersion: 0,
      reason: REASON,
    })
    expectOk(observeRes, 'preview observe')
    const observeData = bodyOf<{
      revision: { id: string; kind: string; mode: string }
      mode: { configuredMode: string; effectiveMode: string; expiresAt: string; version: number }
    }>(observeRes).data
    expect(observeData.revision).toMatchObject({ kind: 'mode', mode: 'observe' })
    expect(observeData.mode).toMatchObject({
      configuredMode: 'observe',
      effectiveMode: 'observe',
      expiresAt: future,
      version: 1,
    })

    // 预览族值更新边界：越界拒绝；合法候选写入并投影；CAS stale 拒绝
    const invalidValue = await dev.root(
      'PATCH',
      api.apiPath('/system/policy-center/app-settings'),
      {
        key: 'auth.session.runtime',
        value: { reuseGraceSeconds: 301, deviceTrustDays: 90 },
        expectedVersion: 0,
        reason: REASON,
      },
    )
    expect(bodyOf(invalidValue).code).toBe(CODE.BAD_REQUEST_DATA_ERROR)

    const updateRes = await dev.root('PATCH', api.apiPath('/system/policy-center/app-settings'), {
      key: 'auth.session.runtime',
      value: { reuseGraceSeconds: 45, deviceTrustDays: 90 },
      expectedVersion: 0,
      reason: REASON,
    })
    expectOk(updateRes, 'preview value update')
    const updateData = bodyOf<{
      revision: { kind: string; before: unknown; after: unknown; version: number; mode: string }
      effective: EffectiveItem
    }>(updateRes).data
    expect(updateData.revision).toMatchObject({
      kind: 'family-value',
      mode: 'observe',
      version: 1,
      after: { value: { reuseGraceSeconds: 45, deviceTrustDays: 90 } },
    })
    expect(updateData.effective).toMatchObject({
      key: 'auth.session.runtime',
      source: 'policy-center',
      value: { reuseGraceSeconds: 45, deviceTrustDays: 90 },
      version: 1,
      configuredMode: 'observe',
      mode: 'observe',
      modeExpired: false,
      modeExpiresAt: future,
    })

    const stale = await dev.root('PATCH', api.apiPath('/system/policy-center/app-settings'), {
      key: 'auth.session.runtime',
      value: { reuseGraceSeconds: 10, deviceTrustDays: 30 },
      expectedVersion: 0,
      reason: REASON,
    })
    expect(bodyOf(stale).code).toBe(CODE.BAD_REQUEST_DATA_STALE)

    // 过期 observe：effective 投影 effective=enforce + expired=true，候选值仍在
    await pg().query(
      `UPDATE sys_policy_mode SET expires_at = now() - interval '1 second'
        WHERE policy_key = $1 AND scope_key = '{}'`,
      ['auth.session.runtime'],
    )
    const expiredRes = await dev.root(
      'GET',
      api.apiPath('/system/policy-center/effective?key=auth.session.runtime'),
    )
    expectOk(expiredRes, 'effective expired observe')
    expect(bodyOf<{ items: EffectiveItem[] }>(expiredRes).data.items[0]).toMatchObject({
      key: 'auth.session.runtime',
      source: 'policy-center',
      value: { reuseGraceSeconds: 45, deviceTrustDays: 90 },
      configuredMode: 'observe',
      mode: 'enforce',
      modeExpired: true,
    })

    const enforceRes = await patchMode({
      policyKey: 'auth.session.runtime',
      mode: 'enforce',
      expectedVersion: 1,
      reason: REASON,
    })
    expectOk(enforceRes, 'preview enforce restore')
    expect(
      bodyOf<{
        mode: { configuredMode: string; effectiveMode: string; expiresAt: null; expired: boolean }
      }>(enforceRes).data.mode,
    ).toMatchObject({
      configuredMode: 'enforce',
      effectiveMode: 'enforce',
      expiresAt: null,
      expired: false,
    })
  })

  it('simulate observation：精确到期 / 提醒边界 / 非法输入不抛错 / 非对象忽略且零写入', async () => {
    const before = await stateSnapshot()

    // 精确到期（now == expiresAt）且样本/拒绝率恰在阈值边界：默认阈值 eligible；草稿收紧 minSamples → 不通过
    const boundaryRes = await simulate({
      matrix: false,
      appSettings: [
        {
          key: 'auth.observation.thresholds',
          value: { windowDays: 30, expiryWarningDays: 7, minSamples: 150, allowDenyRate: 0 },
        },
      ],
      observation: {
        startedAt: '2026-11-01T00:00:00.000Z',
        expiresAt: '2026-12-01T00:00:00.000Z',
        now: '2026-12-01T00:00:00.000Z',
        samples: 100,
        denyRate: 0,
      },
    })
    expectOk(boundaryRes, 'simulate observation boundary')
    const boundary = bodyOf<SimulationResponse>(boundaryRes).data
    expect(boundary.validationErrors).toEqual([])
    const boundarySample = boundary.samples.find((sample) => sample.id === 'observation-window')
    expect(boundarySample).toMatchObject({
      kind: 'observation-window',
      changed: true,
      policyKey: 'auth.observation.thresholds',
      policyVersion: 'policy-center:0',
      mode: 'enforce',
      before: {
        windowElapsed: true,
        expired: true,
        expiresSoon: false,
        promotionEligible: true,
        reasons: ['eligible'],
      },
      after: {
        windowElapsed: true,
        promotionEligible: false,
        reasons: ['insufficient_samples'],
      },
    })

    // 到期提醒边界：距到期恰好 7 天 → expiresSoon=true；草稿 warning=6 天 → false
    const warningRes = await simulate({
      matrix: false,
      appSettings: [
        {
          key: 'auth.observation.thresholds',
          value: { windowDays: 30, expiryWarningDays: 6, minSamples: 100, allowDenyRate: 0 },
        },
      ],
      observation: {
        startedAt: '2026-11-01T00:00:00.000Z',
        expiresAt: '2026-12-01T00:00:00.000Z',
        now: '2026-11-24T00:00:00.000Z',
        samples: 100,
        denyRate: 0,
      },
    })
    expectOk(warningRes, 'simulate observation warning boundary')
    const warningSample = bodyOf<SimulationResponse>(warningRes).data.samples.find(
      (sample) => sample.kind === 'observation-window',
    )
    expect(warningSample).toMatchObject({
      changed: true,
      before: { windowElapsed: false, expiresSoon: true, expired: false, promotionEligible: false },
      after: { windowElapsed: false, expiresSoon: false, expired: false, promotionEligible: false },
    })

    // 非法观察输入：返回受控 invalid_input，不抛错
    const invalidRes = await simulate({
      matrix: false,
      observation: { startedAt: 'bad-date', samples: -1, denyRate: 2 },
    })
    expectOk(invalidRes, 'simulate observation invalid input')
    const invalidSample = bodyOf<SimulationResponse>(invalidRes).data.samples.find(
      (sample) => sample.id === 'observation-window',
    )
    expect(invalidSample).toMatchObject({
      kind: 'observation-window',
      changed: false,
      before: { promotionEligible: false, reasons: ['invalid_input'], samples: 0, denyRate: 0 },
      after: { promotionEligible: false, reasons: ['invalid_input'] },
    })

    // 非对象 observation 被 controller 忽略：无 observation-window 样本
    const nonObjectRes = await simulate({ matrix: false, observation: 'not-an-object' })
    expectOk(nonObjectRes, 'simulate observation non-object')
    const nonObject = bodyOf<SimulationResponse>(nonObjectRes).data
    expect(nonObject.samples.some((sample) => sample.kind === 'observation-window')).toBe(false)

    expect(await stateSnapshot()).toEqual(before)
  })

  it('权限边界：未登录 40101；admin 只读/simulate 放行而写入/回滚 40105；developer 可切换并回滚 mode', async () => {
    const guest = await as(developerTokens!).anon(
      'GET',
      api.apiPath('/system/policy-center/catalog'),
    )
    expect(bodyOf(guest).code).toBe(CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)

    const admin = as(adminTokens!)
    expectOk(await admin.root('GET', api.apiPath('/system/policy-center/catalog')), 'admin catalog')
    expectOk(
      await admin.root('GET', api.apiPath('/system/policy-center/effective')),
      'admin effective',
    )
    expectOk(
      await admin.root('GET', api.apiPath('/system/policy-center/exceptions')),
      'admin exceptions',
    )
    expectOk(
      await admin.root('POST', api.apiPath('/system/policy-center/simulate'), {
        matrix: false,
        observation: {
          startedAt: '2026-11-01T00:00:00.000Z',
          now: '2026-12-01T00:00:00.000Z',
          samples: 100,
          denyRate: 0,
        },
      }),
      'admin simulate observation',
    )
    expect(
      bodyOf(
        await admin.root('PATCH', api.apiPath('/system/policy-center/app-settings'), {
          key: 'auth.cleanup.retention',
          value: { ...DEFAULT_CLEANUP_VALUE },
          expectedVersion: 0,
          reason: REASON,
        }),
      ).code,
    ).toBe(CODE.UNAUTHORIZED_NO_PERMISSION)
    expect(
      bodyOf(
        await admin.root('PATCH', api.apiPath('/system/policy-center/modes'), {
          policyKey: 'auth.observation.thresholds',
          mode: 'observe',
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          expectedVersion: 0,
          reason: REASON,
        }),
      ).code,
    ).toBe(CODE.UNAUTHORIZED_NO_PERMISSION)
    expect(
      bodyOf(
        await admin.root('POST', api.apiPath('/system/policy-center/rollback'), {
          revisionId: randomUUID(),
          expectedVersion: 0,
          reason: REASON,
        }),
      ).code,
    ).toBe(CODE.UNAUTHORIZED_NO_PERMISSION)

    // developer：observe → enforce → rollback 回 observe 之前的 enforce 状态
    const observeRes = await patchMode({
      policyKey: 'auth.observation.thresholds',
      mode: 'observe',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      expectedVersion: 0,
      reason: REASON,
    })
    expectOk(observeRes, 'developer observe')
    const observeRevisionId = bodyOf<{ revision: { id: string } }>(observeRes).data.revision.id

    const enforceRes = await patchMode({
      policyKey: 'auth.observation.thresholds',
      mode: 'enforce',
      expectedVersion: 1,
      reason: REASON,
    })
    expectOk(enforceRes, 'developer enforce')

    const rollbackRes = await as(developerTokens!).root(
      'POST',
      api.apiPath('/system/policy-center/rollback'),
      {
        revisionId: observeRevisionId,
        expectedVersion: 2,
        reason: REASON,
      },
    )
    expectOk(rollbackRes, 'developer rollback mode')
    const rolled = bodyOf<{
      revision: { kind: string; version: number; after: { mode: string } }
      mode: { configuredMode: string; effectiveMode: string; version: number }
    }>(rollbackRes).data
    expect(rolled.revision).toMatchObject({
      kind: 'mode',
      version: 3,
      after: { mode: 'enforce' },
    })
    expect(rolled.mode).toMatchObject({
      configuredMode: 'enforce',
      effectiveMode: 'enforce',
      version: 3,
    })

    // developer 的 preview 族值写入也应放行（清理跑一次真实值更新）
    const cleanupValue = {
      rtRetentionDays: 14,
      logRetentionDays: 90,
      orphanMinAgeMs: 120_000,
      dryRun: true,
    }
    const valueRes = await as(developerTokens!).root(
      'PATCH',
      api.apiPath('/system/policy-center/app-settings'),
      {
        key: 'auth.cleanup.retention',
        value: cleanupValue,
        expectedVersion: 0,
        reason: REASON,
      },
    )
    expectOk(valueRes, 'developer preview value')
    expect(bodyOf<{ effective: EffectiveItem }>(valueRes).data.effective).toMatchObject({
      key: 'auth.cleanup.retention',
      source: 'policy-center',
      version: 1,
      value: cleanupValue,
    })
  })
})
