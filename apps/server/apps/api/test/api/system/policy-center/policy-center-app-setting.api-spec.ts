import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../../helpers/api-client'
import { randomUUID } from 'node:crypto'
import { AppSettingRepositoryService } from '@walnut-server/app-domain'
import { AppTechCacheAppSettingsService, AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import {
  WalnutAdminConstMigratedAppSettingKeys,
  WalnutAdminConstRetiredAppSettingKeys,
} from '@walnut-server/const/app/policy-setting'
import { WalnutAdminConstAppRealmDefaultRole } from '@walnut-server/const/role'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../../helpers/auth-login'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'
import { seedSensitiveEmailAnchor } from '../../helpers/sensitive-availability'

/**
 * app_setting ↔ Policy Center 迁移边界（真实 HTTP + PG/Redis）：
 * 通用设置拒绝 16 迁移键 + 2 退役键并允许 5 前端键；迁移键写经 Policy Center
 * （权威值/revision/审计/投影/legacy 删除）；role defaultRole 校验；仓储写通道委托。
 */

const CODE = WalnutAdminConstAppResponseCode
const FRONT_KEYS = [
  'app.functional.front',
  'app.functional.front.maskUrl',
  'app.functional.front.hijackRefresh',
  'app.functional.front.watermark',
  'app.functional.front.transition',
] as const
const MIGRATED_KEYS = [
  'app.auth.opaque',
  'app.auth.email',
  'app.auth.phone',
  'app.auth.wechat',
  'app.auth.qrcode',
  'app.auth.deviceLogin',
  'app.auth.mfa',
  'app.auth.github',
  'app.auth.gitee',
  'app.auth.google',
  'app.global.capjs.config',
  'app.global.forceQuit.config',
  'app.global.ipBlackList',
  'app.global.osWhiteList',
  'app.global.browserWhiteList',
  'app.functional.role',
] as const
const RETIRED_KEYS = ['app.crypto.hkdfInfo', 'app.default.role'] as const
const TOUCHED_POLICY_KEYS = [
  'app.auth.email',
  'app.auth.opaque',
  'app.auth.qrcode',
  'app.auth.mfa',
  'app.global.ipBlackList',
  'app.functional.role',
] as const

describe('app_setting ↔ Policy Center 迁移边界（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let seed8 = ''
  let rootFixture: Awaited<ReturnType<typeof registerRootUserFixture>> | null = null
  let tokens: WalnutAuthTokens | null = null
  let baselineCache: Record<string, string> | null = null
  let disabledRoleId = ''

  function pg() {
    return api.pgDataSource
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

  async function cleanupRows(): Promise<void> {
    for (const key of TOUCHED_POLICY_KEYS) {
      await pg().query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [key])
      await pg().query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [key])
      await pg().query('DELETE FROM sys_policy_value WHERE policy_key = $1', [key])
    }
    const allKeys = [...MIGRATED_KEYS, ...RETIRED_KEYS, ...FRONT_KEYS, 'api-spec-pc.temp']
    await pg().query('DELETE FROM app_setting WHERE setting_key = ANY($1::text[])', [allKeys])
    await pg().query("DELETE FROM app_setting WHERE setting_key LIKE 'api-spec-pc.%'")
    if (disabledRoleId !== '') {
      await pg().query('DELETE FROM sys_role WHERE id = $1', [disabledRoleId])
      disabledRoleId = ''
    }
    await restoreCache(baselineCache)
  }

  async function patchPolicy(body: Record<string, unknown>) {
    return api.root('PATCH', api.apiPath('/system/policy-center/app-settings'), body)
  }

  beforeAll(async () => {
    seed8 = randomUUID().slice(0, 8)
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    baselineCache = (await app.get(AppTechCacheAppSettingsService).getAppSettings()) ?? null
    await cleanupRows()

    rootFixture = await registerRootUserFixture(app, pg(), `pc-setting-${seed8}`)
    await clearThrottlerState(app)
    tokens = await performHttpOpaqueLogin(api, app, rootFixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(rootFixture.userId)
    // Round7：policy-center app-settings 写走 admin_critical step-up。
    await seedSensitiveEmailAnchor(app, rootFixture.userId, 'pc-setting')
  })

  afterEach(async () => {
    await clearThrottlerState(app)
    if (tokens !== null) api.setAuth(tokens)
    await cleanupRows()
  })

  afterAll(async () => {
    if (app !== undefined && rootFixture !== null) {
      await cleanupRows().catch(() => undefined)
      await pg().query('DELETE FROM sys_user_identity WHERE user_id = $1', [rootFixture.userId])
      await cleanupRootUserFixture(pg(), rootFixture)
      await pg().query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, rootFixture.userId)
      await app.close()
    }
  })

  it('常量与测试清单一致：16 迁移键 + 2 退役键 + 5 前端键', () => {
    expect(new Set(WalnutAdminConstMigratedAppSettingKeys)).toEqual(new Set(MIGRATED_KEYS))
    expect(new Set(WalnutAdminConstRetiredAppSettingKeys)).toEqual(new Set(RETIRED_KEYS))
    expect(FRONT_KEYS).toHaveLength(5)
  })

  it('通用 /app/setting create 拒绝全部迁移 / 退役键（40000）且不落库', async () => {
    for (const key of [...MIGRATED_KEYS, ...RETIRED_KEYS]) {
      const res = await api.root('POST', api.apiPath('/app/setting'), {
        settingKey: key,
        settingName: `rejected ${key}`,
        settingValue: '{}',
        settingType: 'functional',
      })
      expect(bodyOf(res).code, `create ${key}`).toBe(CODE.BAD_REQUEST)
      const rows = await pg().query('SELECT 1 FROM app_setting WHERE setting_key = $1', [key])
      expect(rows, `${key} must not persist`).toEqual([])
    }
  })

  it('通用 /app/setting update 拒绝 legacy 行改写 / 改名进入迁移键（40000）', async () => {
    for (const key of ['app.auth.email', 'app.crypto.hkdfInfo', 'app.default.role']) {
      const inserted = await pg().query<Array<{ id: string }>>(
        `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
         VALUES ('legacy', $1, '{"legacy":true}', 'auth') RETURNING id`,
        [key],
      )
      const id = inserted[0]!.id
      const updateValue = await api.root('PUT', api.apiPath(`/app/setting/${id}`), {
        settingName: 'legacy-renamed',
        settingValue: '{"legacy":false}',
      })
      expect(bodyOf(updateValue).code, `update legacy ${key}`).toBe(CODE.BAD_REQUEST)
      const updateKey = await api.root('PUT', api.apiPath(`/app/setting/${id}`), {
        settingKey: `${key}.renamed`,
      })
      expect(bodyOf(updateKey).code, `rename legacy ${key}`).toBe(CODE.BAD_REQUEST)
      const rows = await pg().query<
        Array<{ setting_name: string; setting_value: string; setting_key: string }>
      >('SELECT setting_name, setting_value, setting_key FROM app_setting WHERE id = $1', [id])
      expect(rows).toEqual([
        { setting_name: 'legacy', setting_value: '{"legacy":true}', setting_key: key },
      ])
      await pg().query('DELETE FROM app_setting WHERE id = $1', [id])
    }

    // 普通键改名进入迁移键同样拒绝
    const created = await api.root('POST', api.apiPath('/app/setting'), {
      settingKey: 'api-spec-pc.temp',
      settingName: 'temp normal',
      settingValue: '{"a":1}',
      settingType: 'functional',
    })
    expectOk(created, 'temp normal create')
    const normalizedId = bodyOf<{ id: string }>(created).data.id
    const renameIntoManaged = await api.root('PUT', api.apiPath(`/app/setting/${normalizedId}`), {
      settingKey: 'app.auth.email',
    })
    expect(bodyOf(renameIntoManaged).code).toBe(CODE.BAD_REQUEST)
    const stillNormal = await pg().query<Array<{ setting_key: string }>>(
      'SELECT setting_key FROM app_setting WHERE id = $1',
      [normalizedId],
    )
    expect(stillNormal).toEqual([{ setting_key: 'api-spec-pc.temp' }])
  })

  it('通用 /app/setting 允许 5 个前端键 CRUD，并经缓存投影驱动 public/private 读取', async () => {
    const values: Record<(typeof FRONT_KEYS)[number], string> = {
      'app.functional.front': JSON.stringify({
        fullScreen: '1',
        search: '1',
        dark: '1',
        locale: '1',
      }),
      'app.functional.front.maskUrl': JSON.stringify({
        status: true,
        scope: 'global',
        globalValue: true,
        localKey: 'maskUrl',
      }),
      'app.functional.front.hijackRefresh': JSON.stringify({
        status: true,
        scope: 'global',
        globalValue: true,
        localKey: 'hijackRefresh',
      }),
      'app.functional.front.watermark': JSON.stringify({
        status: true,
        scope: 'global',
        globalValue: { content: 'Walnut Admin' },
        localKey: 'watermark',
      }),
      'app.functional.front.transition': JSON.stringify({
        status: true,
        scope: 'global',
        globalValue: 'fade',
        localKey: 'transition',
      }),
    }
    const ids: Record<string, string> = {}

    for (const key of FRONT_KEYS) {
      const res = await api.root('POST', api.apiPath('/app/setting'), {
        settingKey: key,
        settingName: `front ${key}`,
        settingValue: values[key],
        settingType: 'functional',
      })
      expectOk(res, `create front ${key}`)
      const created = bodyOf<{ id: string; settingKey: string }>(res).data
      expect(created.settingKey).toBe(key)
      ids[key] = created.id

      // update 仍允许（改个 remark / name，值保持）
      const update = await api.root('PUT', api.apiPath(`/app/setting/${created.id}`), {
        settingName: `front ${key} updated`,
      })
      expectOk(update, `update front ${key}`)
    }

    const cached = await app.get(AppTechCacheAppSettingsService).getAppSettings()
    for (const key of FRONT_KEYS) {
      expect((cached as Record<string, string>)[key], key).toBe(values[key])
    }

    // public/private 端点读取真实缓存投影
    const publicRes = await api.unsigned('GET', api.apiPath('/app/setting/public'))
    expectOk(publicRes, 'setting public after front keys')
    const publicData = bodyOf<{
      frontend: { fullScreen: boolean; locale: boolean; dark: boolean; search: boolean }
    }>(publicRes).data
    expect(publicData.frontend).toEqual({
      fullScreen: true,
      locale: true,
      dark: true,
      search: true,
    })

    const privateRes = await api.root('GET', api.apiPath('/app/setting/private'))
    expectOk(privateRes, 'setting private after front keys')
    const privateData =
      bodyOf<Record<string, { status: boolean; mode: string; value: unknown }>>(privateRes).data
    expect(privateData.maskUrl).toMatchObject({ status: true, mode: 'global', value: true })
    expect(privateData.transition).toMatchObject({
      status: true,
      mode: 'global',
      value: 'fade',
    })

    // 普通键列表可见（无 Policy Center 投影键出现在 app_setting 表）
    const listRes = await api.root('POST', api.apiPath('/app/setting/list'), {
      filters: [{ field: 'settingKey', op: 'like', value: 'app.functional.front' }],
      page: { page: 1, pageSize: 20 },
    })
    expectOk(listRes, 'list front keys')
    const listData = bodyOf<{ data: Array<{ settingKey: string }>; total: number }>(listRes).data
    expect(new Set(listData.data.map((row) => row.settingKey))).toEqual(new Set(FRONT_KEYS))

    // 清理后 cache 回到基线（afterEach 也兜底）
    for (const key of FRONT_KEYS) {
      await pg().query('DELETE FROM app_setting WHERE id = $1', [ids[key]])
    }
    await app.get(AppSettingRepositoryService).extractAppSettingIntoCache()
  })

  it('迁移键经 Policy Center 写入：权威值 / revision / 审计 / legacy 行删除 / 缓存投影 / 委托读取', async () => {
    for (const key of [
      'app.auth.email',
      'app.auth.opaque',
      'app.auth.qrcode',
      'app.global.ipBlackList',
    ]) {
      await pg().query(
        `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
         VALUES ('legacy shadow', $1, '{}', 'auth')`,
        [key],
      )
    }

    const { AuthAuditService } = await import('@walnut-server/auth')
    const auditService = app.get(AuthAuditService)
    const countBefore = auditService.getMetricsSnapshot().byType.policy_update ?? 0

    const emailValue = {
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 1,
      dailyLimit: 0,
    }
    const updates: Array<{ key: string; value: unknown }> = [
      { key: 'app.auth.email', value: emailValue },
      { key: 'app.auth.opaque', value: { authEnable: 1, register: 1, forget: 1, change: 1 } },
      { key: 'app.auth.qrcode', value: 1 },
      { key: 'app.global.ipBlackList', value: ['203.0.113.0/24'] },
    ]
    for (const [index, item] of updates.entries()) {
      const res = await patchPolicy({
        key: item.key,
        value: item.value,
        expectedVersion: 0,
        reason: `migrated auth key ${index}`,
      })
      expectOk(res, `patch ${item.key}`)
      const data = bodyOf<{
        revision: { id: string; policyKey: string; actorId: string | null; version: number }
        effective: { key: string; value: unknown; source: string }
      }>(res).data
      expect(data.revision.policyKey).toBe(item.key)
      expect(data.revision.actorId).toBe(rootFixture!.userId)
      expect(data.effective).toMatchObject({
        key: item.key,
        value: item.value,
        source: 'policy-center',
      })

      const legacyRows = await pg().query('SELECT 1 FROM app_setting WHERE setting_key = $1', [
        item.key,
      ])
      expect(legacyRows, `${item.key} legacy shadow removed`).toEqual([])
      const valueRows = await pg().query<Array<{ value: unknown; version: number }>>(
        'SELECT value, version FROM sys_policy_value WHERE policy_key = $1',
        [item.key],
      )
      expect(valueRows[0]).toMatchObject({ value: item.value, version: 1 })
      const revisionRows = await pg().query<Array<{ reason: string }>>(
        'SELECT reason FROM sys_policy_revision WHERE policy_key = $1',
        [item.key],
      )
      expect(revisionRows).toEqual([{ reason: `migrated auth key ${index}` }])

      const cached = await app.get(AppTechCacheAppSettingsService).getAppSettings()
      expect(JSON.parse((cached as Record<string, string>)[item.key]!)).toEqual(item.value)
      const delegated = await app.get(AppSettingRepositoryService).findAppSettingByKey(item.key)
      expect(delegated).toEqual(item.value)
    }

    // 审计指标每次写 +1（共 4 次）
    expect((auditService.getMetricsSnapshot().byType.policy_update ?? 0) - countBefore).toBe(4)

    // public 端点即时反映迁移后的 auth 键值
    const publicRes = await api.unsigned('GET', api.apiPath('/app/setting/public'))
    expectOk(publicRes, 'public after migrated keys')
    const publicData = bodyOf<{
      auth: {
        email: boolean
        opaque: { enable: boolean; register: boolean; forget: boolean }
        qrcode: boolean
      }
    }>(publicRes).data
    expect(publicData.auth.email).toBe(true)
    expect(publicData.auth.qrcode).toBe(true)
    expect(publicData.auth.opaque).toMatchObject({ enable: true, register: true, forget: true })

    // 通用设置表里没有这些键（权威值只在 sys_policy_value）
    const genericRows = await pg().query<Array<{ c: number }>>(
      `SELECT count(*)::int AS c FROM app_setting WHERE setting_key = ANY($1::text[])`,
      [['app.auth.email', 'app.auth.opaque', 'app.auth.qrcode', 'app.global.ipBlackList']],
    )
    expect(genericRows).toEqual([{ c: 0 }])
  })

  it('app.functional.role：schema 40099 / safe 角色 40000 / 合法更新投影与委托读取', async () => {
    const validBase = {
      scope: 'global',
      globalValue: 'combinable',
      localKey: 'roleMode',
    }
    const roleId = async (name: string, realm = 'admin'): Promise<string> => {
      const rows = await pg().query<Array<{ id: string }>>(
        'SELECT id FROM sys_role WHERE role_name = $1 AND realm = $2 LIMIT 1',
        [name, realm],
      )
      expect(rows[0]?.id, `seed role ${realm}:${name}`).toBeDefined()
      return rows[0]!.id
    }
    const rootRoleId = await roleId('root')
    const developerRoleId = await roleId('developer')
    const adminRoleId = await roleId('admin')

    const schemaInvalid: Array<{ label: string; value: unknown }> = [
      { label: 'missing required fields', value: {} },
      { label: 'missing defaultRole', value: validBase },
      { label: 'empty defaultRole', value: { ...validBase, defaultRole: '' } },
      { label: 'non-uuid defaultRole', value: { ...validBase, defaultRole: 'not-a-uuid' } },
      {
        label: 'invalid scope enum',
        value: { ...validBase, scope: 'tenant', defaultRole: adminRoleId },
      },
      {
        label: 'invalid globalValue enum',
        value: { ...validBase, globalValue: 'hybrid', defaultRole: adminRoleId },
      },
      { label: 'null object', value: null },
      { label: 'malformed json string', value: '{bad json' },
    ]
    for (const item of schemaInvalid) {
      const res = await patchPolicy({
        key: 'app.functional.role',
        value: item.value,
        expectedVersion: 0,
        reason: `invalid role ${item.label}`,
      })
      expect(bodyOf(res).code, item.label).toBe(CODE.BAD_REQUEST_DATA_ERROR)
    }

    // safe 角色必须被拒绝（共享 assertDefaultRoleAssignable → 40000，而非 schema 的 40099）
    for (const [label, defaultRole] of [
      ['safe root role', rootRoleId],
      ['safe developer role', developerRoleId],
    ] as const) {
      const res = await patchPolicy({
        key: 'app.functional.role',
        value: { ...validBase, defaultRole },
        expectedVersion: 0,
        reason: `semantic invalid ${label}`,
      })
      expect(bodyOf(res).code, `${label} body=${JSON.stringify(bodyOf(res))}`).toBe(
        CODE.BAD_REQUEST,
      )
    }
    expect(
      await pg().query('SELECT 1 FROM sys_policy_value WHERE policy_key = $1', [
        'app.functional.role',
      ]),
    ).toEqual([])

    // 合法更新 + 投影 + legacy 行删除 + 委托读取
    await pg().query(
      `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
       VALUES ('legacy role', 'app.functional.role', '{}', 'functional')`,
    )
    const validValue = { ...validBase, defaultRole: adminRoleId }
    const res = await patchPolicy({
      key: 'app.functional.role',
      value: validValue,
      expectedVersion: 0,
      reason: 'assign admin default role',
    })
    expectOk(res, 'valid role update')
    const data = bodyOf<{
      revision: { policyKey: string; version: number; reason: string }
      effective: { value: unknown; source: string; version: number }
    }>(res).data
    expect(data.revision).toMatchObject({
      policyKey: 'app.functional.role',
      version: 1,
      reason: 'assign admin default role',
    })
    expect(data.effective).toMatchObject({
      value: validValue,
      source: 'policy-center',
      version: 1,
    })
    expect(
      await pg().query('SELECT 1 FROM app_setting WHERE setting_key = $1', ['app.functional.role']),
    ).toEqual([])
    const cached = await app.get(AppTechCacheAppSettingsService).getAppSettings()
    expect(JSON.parse((cached as Record<string, string>)['app.functional.role']!)).toEqual(
      validValue,
    )
    const delegated = await app
      .get(AppSettingRepositoryService)
      .findAppSettingByKey('app.functional.role')
    expect(delegated).toEqual(validValue)
  })

  it('非 safe defaultRole 的角色存在性 / 停用 / 跨 realm 校验应拒绝（40000）', async () => {
    const validBase = { scope: 'global', globalValue: 'combinable', localKey: 'roleMode' }
    const disabledInserted = await pg().query<Array<{ id: string }>>(
      `INSERT INTO sys_role (role_name, realm, status, description)
       VALUES ($1, 'admin', false, 'disabled default role test') RETURNING id`,
      [`pc-disabled-${seed8}`],
    )
    disabledRoleId = disabledInserted[0]!.id
    const roleId = async (name: string): Promise<string> => {
      const rows = await pg().query<Array<{ id: string }>>(
        `SELECT id FROM sys_role WHERE role_name = $1 AND realm = 'admin' LIMIT 1`,
        [name],
      )
      return rows[0]!.id
    }
    const cases: Array<{ label: string; defaultRole: string }> = [
      { label: 'safe root role', defaultRole: await roleId('root') },
      { label: 'safe developer role', defaultRole: await roleId('developer') },
      { label: 'unknown role uuid', defaultRole: randomUUID() },
      { label: 'app realm role', defaultRole: WalnutAdminConstAppRealmDefaultRole.ID },
      { label: 'disabled role', defaultRole: disabledRoleId },
    ]
    for (const item of cases) {
      const res = await patchPolicy({
        key: 'app.functional.role',
        value: { ...validBase, defaultRole: item.defaultRole },
        expectedVersion: 0,
        reason: `semantic invalid ${item.label}`,
      })
      expect(bodyOf(res).code, item.label).toBe(CODE.BAD_REQUEST)
    }
    expect(
      await pg().query('SELECT 1 FROM sys_policy_value WHERE policy_key = $1', [
        'app.functional.role',
      ]),
    ).toEqual([])
  })

  it('updateFamilyValueSystem / updateAppSettingByKey 复用同一 defaultRole 判据（40000）', async () => {
    const { PolicyCenterService } = await import('@walnut-server/auth')
    const policyCenter = app.get(PolicyCenterService)
    const repo = app.get(AppSettingRepositoryService)
    const validBase = { scope: 'global', globalValue: 'combinable', localKey: 'roleMode' }
    const roleRows = await pg().query<Array<{ id: string }>>(
      `SELECT id FROM sys_role WHERE role_name = 'root' AND realm = 'admin' LIMIT 1`,
    )
    const rootRoleId = roleRows[0]!.id
    const calls: Array<{ label: string; run: () => Promise<unknown> }> = [
      {
        label: 'system service unknown role',
        run: async () =>
          policyCenter.updateFamilyValueSystem({
            key: 'app.functional.role',
            value: { ...validBase, defaultRole: randomUUID() },
            reason: 'system defaultRole validation test',
          }),
      },
      {
        label: 'setting repo unknown role',
        run: async () =>
          repo.updateAppSettingByKey(
            'app.functional.role',
            JSON.stringify({ ...validBase, defaultRole: randomUUID() }),
          ),
      },
      {
        label: 'setting repo safe root role',
        run: async () =>
          repo.updateAppSettingByKey(
            'app.functional.role',
            JSON.stringify({ ...validBase, defaultRole: rootRoleId }),
          ),
      },
    ]
    for (const call of calls) {
      let caught: unknown = null
      try {
        await call.run()
      } catch (error) {
        caught = error
      }
      expect(caught, call.label).not.toBeNull()
      const response =
        caught !== null && typeof caught === 'object' && 'getResponse' in caught
          ? (caught as { getResponse: () => unknown }).getResponse()
          : null
      expect(response, call.label).toMatchObject({ errCode: CODE.BAD_REQUEST })
    }
  })

  it('AppSettingRepositoryService.updateAppSettingByKey：迁移键委托 Policy Center（system actor），退役键拒绝', async () => {
    await pg().query(
      `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
       VALUES ('legacy mfa', 'app.auth.mfa', '{"methodsRequiredCount":1}', 'auth')`,
    )
    const repo = app.get(AppSettingRepositoryService)
    await repo.updateAppSettingByKey('app.auth.mfa', JSON.stringify({ methodsRequiredCount: 2 }))

    const values = await pg().query<Array<{ value: unknown; version: number }>>(
      'SELECT value, version FROM sys_policy_value WHERE policy_key = $1',
      ['app.auth.mfa'],
    )
    expect(values).toEqual([{ value: { methodsRequiredCount: 2 }, version: 1 }])
    const revisions = await pg().query<
      Array<{ actor_id: string | null; actor_name: string | null; reason: string }>
    >('SELECT actor_id, actor_name, reason FROM sys_policy_revision WHERE policy_key = $1', [
      'app.auth.mfa',
    ])
    expect(revisions).toEqual([
      { actor_id: null, actor_name: 'system', reason: 'system:app-setting-write' },
    ])
    expect(
      await pg().query('SELECT 1 FROM app_setting WHERE setting_key = $1', ['app.auth.mfa']),
    ).toEqual([])
    const cached = await app.get(AppTechCacheAppSettingsService).getAppSettings()
    expect(JSON.parse((cached as Record<string, string>)['app.auth.mfa']!)).toEqual({
      methodsRequiredCount: 2,
    })

    // 退役键不得经写通道更新（受控 40000）
    let retiredError: unknown = null
    try {
      await repo.updateAppSettingByKey('app.crypto.hkdfInfo', 'x')
    } catch (error) {
      retiredError = error
    }
    expect(retiredError).not.toBeNull()
    const response =
      retiredError !== null && typeof retiredError === 'object' && 'getResponse' in retiredError
        ? (retiredError as { getResponse: () => unknown }).getResponse()
        : null
    expect(response).toMatchObject({ errCode: CODE.BAD_REQUEST })
  })

  it('functional guard：缓存缺失/损坏 app.auth.opaque（Policy Center 禁用）→ 50301 受控关闭，非 20000', async () => {
    const opaqueKey = 'app.auth.opaque'
    const disabled = { authEnable: 0, register: 0, forget: 0, change: 0 }
    // 先经 Policy Center 写入禁用权威值
    const patchRes = await patchPolicy({
      key: opaqueKey,
      value: disabled,
      expectedVersion: 0,
      reason: 'disable opaque for guard fail-closed regression',
    })
    expectOk(patchRes, 'disable opaque via policy center')

    const cacheSettings = app.get(AppTechCacheAppSettingsService)
    const current = ((await cacheSettings.getAppSettings()) ?? {}) as Record<string, string>
    const withWhitelists: Record<string, string> = {
      ...current,
      'app.global.osWhiteList': JSON.stringify(['Windows', 'Linux']),
      'app.global.browserWhiteList': JSON.stringify(['Chrome', 'Firefox']),
    }
    const body = { userName: `guard-probe-${seed8}`, start: {} }

    // 登录端点 JwtFree：挂登录态用 anon() 会签双因子被 SignGuard 40112 拦，先清 auth
    api.setAuth(null)
    try {
      // 仅删除 app.auth.opaque（其它键 / 白名单仍在场）
      const withoutOpaque: Record<string, string> = { ...withWhitelists }
      delete withoutOpaque[opaqueKey]
      await cacheSettings.setAppSettings(withoutOpaque, {
        t: WalnutAdminConstAppCacheType.BUILT_IN,
      })
      const missingRes = await api.anon('POST', api.apiPath('/auth/opaque/user/login/start'), body)
      expect(bodyOf(missingRes).code).toBe(CODE.SERVICE_UNAVAILABLE_ENDPOINT_DOWN)

      // 仅损坏 app.auth.opaque 的 JSON
      await cacheSettings.setAppSettings(
        { ...withWhitelists, [opaqueKey]: '{"authEnable":' },
        { t: WalnutAdminConstAppCacheType.BUILT_IN },
      )
      const corruptRes = await api.anon('POST', api.apiPath('/auth/opaque/user/login/start'), body)
      expect(bodyOf(corruptRes).code).toBe(CODE.SERVICE_UNAVAILABLE_ENDPOINT_DOWN)

      // 合法 JSON 但缺少 authEnable 明细（部分对象）也保持关闭
      await cacheSettings.setAppSettings(
        { ...withWhitelists, [opaqueKey]: JSON.stringify({ newUserSignup: 0 }) },
        { t: WalnutAdminConstAppCacheType.BUILT_IN },
      )
      const partialRes = await api.anon('POST', api.apiPath('/auth/opaque/user/login/start'), body)
      expect(bodyOf(partialRes).code).toBe(CODE.SERVICE_UNAVAILABLE_ENDPOINT_DOWN)

      // 残留反例：authEnable=1 但缺 register/forget/change 的部分对象 —— getter 已按
      // failClosed 全关，guard 不得只看 authEnable 放行
      await cacheSettings.setAppSettings(
        { ...withWhitelists, [opaqueKey]: JSON.stringify({ authEnable: 1 }) },
        { t: WalnutAdminConstAppCacheType.BUILT_IN },
      )
      const partialEnabledRes = await api.anon(
        'POST',
        api.apiPath('/auth/opaque/user/login/start'),
        body,
      )
      expect(bodyOf(partialEnabledRes).code).toBe(CODE.SERVICE_UNAVAILABLE_ENDPOINT_DOWN)
    } finally {
      if (tokens !== null) api.setAuth(tokens)
      await restoreCache(baselineCache)
    }
  })
})
