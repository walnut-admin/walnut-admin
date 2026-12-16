import type { IWalnutAdminClientPolicy, IWalnutAdminPolicyCenterMode } from '@walnut/contract'
import type { PolicyModeEntity } from '../entity/policy-mode.entity'
import type { PolicyRevisionEntity } from '../entity/policy-revision.entity'
import { randomUUID } from 'node:crypto'
import {
  WalnutAdminExceptionDataStale,
  WalnutAdminExceptionRequestDataError,
} from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import {
  ClientType,
  ClientTypeList,
  LoginChannel,
  PolicyCenterBoundaryClass,
  Realm,
  RealmList,
  SystemPermissions,
} from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthClientPolicyService } from '../../client/client-policy.service'
import { canonicalScopeKey } from '../policy-center.registry'
import { computeRevisionDiff, PolicyCenterService } from '../policy-center.service'

interface IHarnessOptions {
  legacySettings?: Record<string, string> | null
  legacyReadThrows?: boolean
  policyValuesReadThrows?: boolean
  config?: Record<string, unknown>
  policyRows?: Record<string, Record<string, unknown>>
  seedPolicyValues?: Record<string, unknown>
}

function createHarness(options: IHarnessOptions = {}) {
  const values = new Map<string, { value: unknown; version: number; updatedAt: Date }>()
  for (const [key, value] of Object.entries(options.seedPolicyValues ?? {})) {
    values.set(key, { value, version: 1, updatedAt: new Date('2026-12-16T00:00:00.000Z') })
  }
  const modes = new Map<string, PolicyModeEntity>()
  const revisions: PolicyRevisionEntity[] = []
  const legacy = new Map<string, string>(Object.entries(options.legacySettings ?? {}))

  const repo = {
    findPolicyValue: async (key: string) => values.get(key) ?? null,
    listPolicyValues: async () => {
      if (options.policyValuesReadThrows === true) throw new Error('policy value db down')
      return [...values.entries()].map(([policyKey, row]) => ({
        id: randomUUID(),
        policyKey,
        value: row.value,
        version: row.version,
        updatedAt: row.updatedAt,
        createdAt: row.updatedAt,
        updatedBy: null,
      }))
    },
    upsertPolicyValue: async (input: {
      policyKey: string
      value: unknown
      expectedVersion: number
      updatedBy: string | null
    }) => {
      const current = values.get(input.policyKey)
      if ((current?.version ?? 0) !== input.expectedVersion) return null
      const next = {
        value: input.value,
        version: input.expectedVersion + 1,
        updatedAt: new Date(),
      }
      values.set(input.policyKey, next)
      return {
        id: randomUUID(),
        policyKey: input.policyKey,
        value: next.value,
        version: next.version,
        updatedAt: next.updatedAt,
        createdAt: next.updatedAt,
        updatedBy: input.updatedBy,
      }
    },
    deleteLegacyAppSetting: async (key: string) => {
      legacy.delete(key)
    },
    listLegacyAppSettings: async () =>
      [...legacy.entries()].map(([settingKey, settingValue]) => ({ settingKey, settingValue })),
    findLegacyAppSettingRaw: async (key: string) => legacy.get(key) ?? null,
    appendRevision: async (
      input: Omit<PolicyRevisionEntity, 'id' | 'createdAt'> & { id?: string },
    ) => {
      const row = {
        ...input,
        id: input.id ?? randomUUID(),
        createdAt: new Date(),
      }
      revisions.push(row)
      return row
    },
    findRevisionById: async (id: string) => revisions.find((row) => row.id === id) ?? null,
    listRevisions: async (query: {
      policyKey?: string
      scopeKey?: string
      kind?: string
      actorId?: string
      limit: number
      offset: number
    }) => {
      const filtered = revisions
        .filter(
          (row) =>
            (query.policyKey === undefined || row.policyKey === query.policyKey) &&
            (query.scopeKey === undefined || row.scopeKey === query.scopeKey) &&
            (query.kind === undefined || row.kind === query.kind) &&
            (query.actorId === undefined || row.actorId === query.actorId),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.version - a.version)
      return {
        rows: filtered.slice(query.offset, query.offset + query.limit),
        total: filtered.length,
      }
    },
    findPolicyMode: async (policyKey: string, scopeKey: string) =>
      modes.get(`${policyKey}:${scopeKey}`) ?? null,
    listPolicyModes: async (policyKey?: string) =>
      [...modes.values()].filter((row) => policyKey === undefined || row.policyKey === policyKey),
    upsertPolicyMode: async (input: {
      policyKey: string
      scopeKey: string
      scope: Record<string, unknown>
      mode: 'enforce' | 'observe'
      reason: string
      expiresAt: Date | null
      expectedVersion: number
      updatedBy: string | null
    }) => {
      const key = `${input.policyKey}:${input.scopeKey}`
      const current = modes.get(key)
      if ((current?.version ?? 0) !== input.expectedVersion) return null
      const next = {
        policyKey: input.policyKey,
        scopeKey: input.scopeKey,
        scope: input.scope,
        mode: input.mode,
        reason: input.reason,
        expiresAt: input.expiresAt,
        version: input.expectedVersion + 1,
        updatedBy: input.updatedBy,
        createdAt: current?.createdAt ?? new Date(),
        updatedAt: new Date(),
      } as PolicyModeEntity
      modes.set(key, next)
      return next
    },
  } as never

  const clientRows: Record<string, Record<string, unknown>> = {
    ...Object.fromEntries(
      RealmList.flatMap((realm) =>
        ClientTypeList.map((clientType) => {
          const key = `${realm}:${clientType}`
          return [
            key,
            options.policyRows?.[key] ?? {
              realm,
              clientType,
              version: 1,
              status: true,
              updatedAt: new Date('2026-12-16T00:00:00.000Z'),
            },
          ]
        }),
      ),
    ),
  }
  const makeRealmClientRow = (row: Record<string, unknown>) => ({
    id: randomUUID(),
    allowConcurrent: null,
    shareToken: null,
    maxSessions: null,
    onNewLogin: null,
    replaceScope: null,
    absoluteTtlSeconds: null,
    requireDevice: null,
    requireSign: null,
    requireCap: null,
    requireMfa: null,
    allowedLoginChannels: null,
    requireMfaSetup: null,
    status: true,
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...row,
  })
  const clientRepo = {
    findByRealmAndClientType: async (realm: string, clientType: string) => {
      const row = clientRows[`${realm}:${clientType}`] ?? null
      if (row === null) return null
      return {
        id: randomUUID(),
        realm,
        clientType,
        allowConcurrent: null,
        shareToken: null,
        maxSessions: null,
        onNewLogin: null,
        replaceScope: null,
        absoluteTtlSeconds: null,
        requireDevice: null,
        requireSign: null,
        requireCap: null,
        requireMfa: null,
        allowedLoginChannels: null,
        requireMfaSetup: null,
        status: true,
        version: 1,
        createdAt: new Date('2026-12-16T00:00:00.000Z'),
        updatedAt: new Date('2026-12-16T00:00:00.000Z'),
        ...row,
      }
    },
    findByRealm: async (realm: string) =>
      Object.entries(clientRows)
        .filter(([key]) => key.startsWith(`${realm}:`))
        .map(([, row]) => makeRealmClientRow(row)),
    findAllRows: async () => [],
  }
  const clientPolicyService = new AuthClientPolicyService(
    { get: () => undefined } as never,
    clientRepo as never,
  )
  const adminService = {
    read: async () => {
      throw new Error('not used in these tests')
    },
    update: async () => {
      throw new Error('not used in these tests')
    },
    updateStatus: async () => {
      throw new Error('not used in these tests')
    },
  }
  const cache = {
    getAppSettings: async () => {
      if (options.legacyReadThrows === true) throw new Error('redis down')
      return options.legacySettings === null ? null : Object.fromEntries(legacy)
    },
    setAppSettings: vi.fn(async () => undefined),
  }
  const audit = { emit: vi.fn() }
  const configService = {
    get: (key: string) => options.config?.[key],
  }
  const cacheAuthz = { invalidateAllAuthzSnapshots: vi.fn(async () => 0) }
  const dataScope = { bumpEpoch: vi.fn(async () => undefined) }

  const service = new PolicyCenterService(
    repo,
    clientPolicyService,
    adminService as never,
    cache as never,
    audit as never,
    configService as never,
    cacheAuthz as never,
    dataScope as never,
  )

  return { service, repo, values, modes, revisions, legacy, cache, audit, cacheAuthz, dataScope }
}

const actor = { userId: '00000000-0000-4000-8000-000000000001', userName: 'dev', realm: 'admin' }
const reason = 'apply approved policy change'

function effectiveItem(
  result: Awaited<ReturnType<PolicyCenterService['getEffective']>>,
  key: string,
  predicate?: (scope: Record<string, unknown>) => boolean,
) {
  const item = result.items.find(
    (entry) => entry.key === key && (predicate === undefined || predicate(entry.scope)),
  )
  if (item === undefined) throw new Error(`missing effective item ${key}`)
  return item
}

describe('policy center service · catalog / effective / exceptions', () => {
  it('catalog 返回稳定版本/哈希与描述符', () => {
    const h = createHarness()
    const catalog = h.service.getCatalog()
    expect(catalog.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(catalog.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(catalog.descriptors.length).toBeGreaterThan(20)
  })

  it('effective：客户端策略来自 auth_client_policy，静态矩阵只读，迁移键按 policy-center > default 解析（legacy 缓存不再回读）', async () => {
    const h = createHarness({
      policyRows: {
        'admin:admin-web': { realm: 'admin', clientType: 'admin-web', maxSessions: 8, version: 3 },
      },
      legacySettings: {
        'app.auth.email': JSON.stringify({
          authEnable: 1,
          sendEnable: 1,
          newUserSignup: 0,
          verifyFigure: 6,
          verifyTtl: 300,
          sendLimit: 5,
          sendTtl: 600,
          dailyLimit: 0,
          adminSignup: 1,
        }),
      },
      config: {
        'auth.admission.mode': 'entry',
        'auth.admission.explicit': true,
        AUTH_ALLOW_OBSERVE_IN_PROD: '1',
        'jwt.opaque.secret': 'super-secret-should-not-leak',
        'crypto.mfaKey': 'mfa-secret',
      },
    })
    await h.service.updateFamilyValue({
      key: 'app.auth.wechat',
      value: { authEnable: 1, newUserSignup: 1, loginLimit: 20, loginTtl: 60 },
      expectedVersion: 0,
      reason,
      actor,
    })
    const result = await h.service.getEffective()
    expect(result.catalogVersion).toBe(h.service.getCatalog().version)
    expect(result.readFailed).toBe(false)

    const adminWeb = effectiveItem(
      result,
      'auth.client-policy',
      (scope) => scope.realm === 'admin' && scope.clientType === 'admin-web',
    )
    expect(adminWeb.source).toBe('client-policy')
    expect(adminWeb.version).toBe(3)
    expect((adminWeb.value as IWalnutAdminClientPolicy).maxSessions).toBe(8)
    expect(adminWeb.mode).toBe('enforce')

    const realmPolicy = effectiveItem(result, 'auth.realm-policy')
    expect(realmPolicy.source).toBe('contract')
    expect((realmPolicy.value as Record<string, unknown>).admin).toBeDefined()

    // Policy Center 唯一权威：旧 APP:SETTING 缓存行不再回读；未写入策略行时回落 descriptor 默认
    const email = effectiveItem(result, 'app.auth.email')
    expect(email.source).toBe('default')
    expect(email.value).toMatchObject({
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    })
    expect(email.value).not.toHaveProperty('adminSignup')

    const wechat = effectiveItem(result, 'app.auth.wechat')
    expect(wechat.source).toBe('policy-center')
    expect(wechat.version).toBe(1)
    expect(wechat.value).toMatchObject({ authEnable: 1 })

    const cap = effectiveItem(result, 'app.global.capjs.config')
    expect(cap.source).toBe('default')
    expect(cap.value).toMatchObject({ ttl: 3600 })

    const hkdf = effectiveItem(result, 'app.crypto.hkdfInfo')
    expect(hkdf.source).toBe('contract')
    expect(hkdf.value).toEqual({ API_SIGN: 'walnut-admin-api-sign-v1' })

    const mode = effectiveItem(result, 'auth.bootstrap.admission-mode')
    expect(mode.source).toBe('env')
    expect(mode.value).toBe('entry')
    expect(effectiveItem(result, 'auth.bootstrap.allow-observe-in-prod').value).toBe(true)

    const presence = effectiveItem(result, 'auth.bootstrap.env-presence')
    expect(presence.source).toBe('env')
    const presenceValue = presence.value as {
      secrets: Record<string, boolean>
      providers: Record<string, boolean>
    }
    expect(presenceValue.secrets.opaqueSecret).toBe(true)
    expect(presenceValue.secrets.mfaEncryptionKey).toBe(true)
    expect(presenceValue.secrets.rtEncryptionKey).toBe(false)
    expect(JSON.stringify(presenceValue)).not.toContain('super-secret')
    expect(JSON.stringify(presenceValue)).not.toContain('mfa-secret')
  })

  it('effective：读失败 fail-closed 且标记 readFailed（不回落宽松默认）', async () => {
    const dbDown = createHarness({ policyValuesReadThrows: true })
    const dbResult = await dbDown.service.getEffective({ key: 'app.auth.wechat' })
    expect(dbResult.readFailed).toBe(true)
    expect(dbResult.items[0]).toMatchObject({
      readFailed: true,
      source: 'read-failed',
      value: { authEnable: 0, newUserSignup: 0 },
    })

    // 默认开启的通道在读失败时仍必须落 failClosedValue（不得回落宽松默认）
    const opaqueResult = await dbDown.service.getEffective({ key: 'app.auth.opaque' })
    expect(opaqueResult.readFailed).toBe(true)
    expect(opaqueResult.items[0]).toMatchObject({
      readFailed: true,
      source: 'read-failed',
      value: { authEnable: 0, register: 0, forget: 0, change: 0 },
    })
  })

  it('effective：非法存储值标记 invalid 并使用失败关闭值；legacy APP:SETTING 缓存不再回读', async () => {
    const h = createHarness({
      seedPolicyValues: { 'app.auth.email': { authEnable: 2 } },
      legacySettings: { 'app.auth.wechat': '{"authEnable":1,"newUserSignup":1}' },
    })
    const result = await h.service.getEffective({ key: 'app.auth.email' })
    expect(result.items[0]).toMatchObject({ source: 'invalid', readFailed: false })
    expect(result.items[0]?.value).toMatchObject({ authEnable: 0, sendEnable: 0 })

    const legacy = createHarness({
      legacySettings: { 'app.auth.wechat': '{"authEnable":1,"newUserSignup":1}' },
    })
    const wechat = await legacy.service.getEffective({ key: 'app.auth.wechat' })
    expect(wechat.items[0]).toMatchObject({ source: 'default', version: 0 })
  })

  it('exceptions 视图包含 active/expired 统计与 owner/reason/expiresAt', () => {
    const h = createHarness()
    const future = h.service.listExceptions(new Date('2026-01-01T00:00:00.000Z'))
    const past = h.service.listExceptions(new Date('2030-01-01T00:00:00.000Z'))
    expect(future.items.length).toBeGreaterThanOrEqual(0)
    for (const item of [...future.items, ...past.items]) {
      expect(item.owner).toBeTruthy()
      expect(item.reason).toBeTruthy()
      expect(typeof item.expiresAt).toBe('string')
    }
    expect(future.activeCount).toBeGreaterThanOrEqual(past.activeCount)
    expect(past.expiredCount).toBeGreaterThanOrEqual(future.expiredCount)
  })
})

describe('policy center service · update / revision / rollback', () => {
  it('更新后 APP:SETTING 投影包含全部迁移键默认值 + 策略覆盖值 + 通用键，不回灌 legacy 迁移行', async () => {
    const h = createHarness({
      legacySettings: {
        'app.functional.front': JSON.stringify({ fullScreen: '1' }),
        'app.auth.email': JSON.stringify({ legacyShadow: true }),
      },
    })
    await h.service.updateFamilyValue({
      key: 'app.auth.qrcode',
      value: 1,
      expectedVersion: 0,
      reason,
      actor,
    })
    const setAppSettingsMock = h.cache.setAppSettings as unknown as {
      mock: { calls: Array<[Record<string, string>]> }
    }
    const projected = setAppSettingsMock.mock.calls.at(-1)?.[0] ?? {}
    expect(projected['app.functional.front']).toBe(JSON.stringify({ fullScreen: '1' }))
    expect(JSON.parse(projected['app.auth.qrcode']!)).toBe(1)
    expect(JSON.parse(projected['app.auth.opaque']!)).toEqual({
      authEnable: 1,
      register: 1,
      forget: 1,
      change: 1,
    })
    expect(JSON.parse(projected['app.auth.email']!)).toEqual({
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    })
    expect(JSON.parse(projected['app.auth.wechat']!)).toEqual({
      authEnable: 0,
      newUserSignup: 1,
      loginLimit: 20,
      loginTtl: 60,
    })
    expect(JSON.parse(projected['app.functional.role']!)).toEqual({
      scope: 'global',
      globalValue: 'combinable',
      localKey: 'roleMode',
      defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
    })
    expect(JSON.parse(projected['app.global.osWhiteList']!)).toContain('Ubuntu')
    const forceQuit = JSON.parse(projected['app.global.forceQuit.config']!) as {
      updatePass: string
    }
    expect(forceQuit.updatePass).toBe('FORCE_IMMEDIATE_SIGNOUT')
    // 16 个迁移键全部投影
    expect(
      Object.keys(projected).filter(
        (key) =>
          key.startsWith('app.auth.') ||
          key.startsWith('app.global.') ||
          key === 'app.functional.role',
      ),
    ).toHaveLength(16)
  })

  it('update 家族值：schema 校验 + CAS + 写库删旧行 + revision(before/after/actor/reason/mode) + 审计 + 缓存投影', async () => {
    const h = createHarness()
    const result = await h.service.updateFamilyValue({
      key: 'app.auth.wechat',
      value: { authEnable: 1, newUserSignup: 1, loginLimit: 10, loginTtl: 60 },
      expectedVersion: 0,
      reason,
      actor,
    })
    expect(result.revision).toMatchObject({
      kind: 'family-value',
      policyKey: 'app.auth.wechat',
      actorId: actor.userId,
      reason,
      mode: 'enforce',
      version: 1,
      before: { value: { authEnable: 0, newUserSignup: 1, loginLimit: 20, loginTtl: 60 } },
      after: { value: { authEnable: 1, newUserSignup: 1, loginLimit: 10, loginTtl: 60 } },
    })
    expect(result.revision.diff.changedFields).toContain('value')
    expect(result.effective).toMatchObject({
      key: 'app.auth.wechat',
      source: 'policy-center',
      version: 1,
      value: { authEnable: 1, newUserSignup: 1, loginLimit: 10, loginTtl: 60 },
    })
    expect(h.cache.setAppSettings).toHaveBeenCalled()
    expect(h.audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'policy_update',
        actorId: actor.userId,
        reason,
        meta: expect.objectContaining({
          source: 'policy-center',
          policyKey: 'app.auth.wechat',
          version: 1,
          revisionId: result.revision.id,
        }),
      }),
    )

    // 版本冲突 → 40003
    await expect(
      h.service.updateFamilyValue({
        key: 'app.auth.wechat',
        value: { authEnable: 0, newUserSignup: 0, loginLimit: 20, loginTtl: 60 },
        expectedVersion: 0,
        reason,
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
  })

  it('update 拒绝未知/只读族、非法 schema、非 admin actor、非法 reason', async () => {
    const h = createHarness()
    await expect(
      h.service.updateFamilyValue({ key: 'nope', value: {}, expectedVersion: 0, reason, actor }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    await expect(
      h.service.updateFamilyValue({
        key: 'app.crypto.hkdfInfo',
        value: { API_SIGN: 'changed' },
        expectedVersion: 0,
        reason,
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    await expect(
      h.service.updateFamilyValue({
        key: 'app.auth.qrcode',
        value: 2,
        expectedVersion: 0,
        reason,
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    await expect(
      h.service.updateFamilyValue({
        key: 'app.auth.qrcode',
        value: 1,
        expectedVersion: 0,
        reason,
        actor: { ...actor, realm: 'app' },
      }),
    ).rejects.toMatchObject({ status: 401 })
    await expect(
      h.service.updateFamilyValue({
        key: 'app.auth.qrcode',
        value: 1,
        expectedVersion: 0,
        reason: ' ',
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('update app.functional.role 会 bump 数据权限 epoch 并清理授权快照', async () => {
    const h = createHarness()
    await h.service.updateFamilyValue({
      key: 'app.functional.role',
      value: {
        scope: 'global',
        globalValue: 'combinable',
        localKey: 'roleMode',
        defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
      },
      expectedVersion: 0,
      reason,
      actor,
    })
    expect(h.dataScope.bumpEpoch).toHaveBeenCalledTimes(1)
    expect(h.cacheAuthz.invalidateAllAuthzSnapshots).toHaveBeenCalledTimes(1)

    await expect(
      h.service.updateFamilyValue({
        key: 'app.functional.role',
        value: {
          scope: 'global',
          globalValue: 'combinable',
          localKey: 'roleMode',
          defaultRole: 'eeb5619e-48ef-52a9-860a-c3d90dc5b97c',
        },
        expectedVersion: 1,
        reason,
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('revision 列表 / 详情 / diff', async () => {
    const h = createHarness()
    const first = await h.service.updateFamilyValue({
      key: 'app.auth.qrcode',
      value: 1,
      expectedVersion: 0,
      reason,
      actor,
    })
    const second = await h.service.updateFamilyValue({
      key: 'app.auth.qrcode',
      value: 0,
      expectedVersion: 1,
      reason: 'turn qr login off',
      actor,
    })
    const list = await h.service.listRevisions({ policyKey: 'app.auth.qrcode' })
    expect(list.total).toBe(2)
    expect(list.data[0]?.id).toBe(second.revision.id)
    expect(list.data[1]?.id).toBe(first.revision.id)
    expect(list.data[0]?.scope).toEqual({})

    const one = await h.service.getRevision(first.revision.id)
    expect(one.diff.changedFields).toEqual(['value'])
    await expect(h.service.getRevision('missing-id')).rejects.toBeInstanceOf(
      WalnutAdminExceptionDataNotFound,
    )
  })

  it('rollback 家族值：回到 before 并记录一条 NEW revision（before=current, after=rolled-back），CAS 校验', async () => {
    const h = createHarness()
    const first = await h.service.updateFamilyValue({
      key: 'app.auth.wechat',
      value: { authEnable: 1, newUserSignup: 1, loginLimit: 5, loginTtl: 60 },
      expectedVersion: 0,
      reason,
      actor,
    })
    expect(first.effective?.version).toBe(1)

    // 先再改一次，制造 current version=2
    await h.service.updateFamilyValue({
      key: 'app.auth.wechat',
      value: { authEnable: 1, newUserSignup: 0, loginLimit: 7, loginTtl: 30 },
      expectedVersion: 1,
      reason: 'second change',
      actor,
    })

    const rolled = await h.service.rollback({
      revisionId: first.revision.id,
      expectedVersion: 2,
      reason: 'rollback first change',
      actor,
    })
    expect(rolled.revision).toMatchObject({
      policyKey: 'app.auth.wechat',
      reason: 'rollback first change',
      version: 3,
      before: { value: { authEnable: 1, newUserSignup: 0, loginLimit: 7, loginTtl: 30 } },
      after: { value: { authEnable: 0, newUserSignup: 1, loginLimit: 20, loginTtl: 60 } },
    })
    expect(rolled.effective).toMatchObject({
      version: 3,
      value: { authEnable: 0, newUserSignup: 1, loginLimit: 20, loginTtl: 60 },
    })
    expect(h.revisions).toHaveLength(3)

    await expect(
      h.service.rollback({
        revisionId: first.revision.id,
        expectedVersion: 1,
        reason: 'stale rollback',
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
    await expect(
      h.service.rollback({
        revisionId: 'missing',
        expectedVersion: 0,
        reason: 'not found',
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataNotFound)
  })

  it('rollback target=after 可重放某次变更；mode revision 回滚走 updateMode 校验', async () => {
    const h = createHarness()
    const first = await h.service.updateFamilyValue({
      key: 'app.auth.qrcode',
      value: 1,
      expectedVersion: 0,
      reason,
      actor,
    })
    const replayed = await h.service.rollback({
      revisionId: first.revision.id,
      target: 'after',
      expectedVersion: 1,
      reason: 'replay',
      actor,
    })
    expect(replayed.effective?.value).toBe(1)

    const mode = await h.service.updateMode({
      policyKey: 'auth.cleanup.retention',
      mode: 'observe',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      expectedVersion: 0,
      reason: 'observe window',
      actor,
    })
    expect(mode.revision.kind).toBe('mode')
    const modeRollback = await h.service.rollback({
      revisionId: mode.revision.id,
      expectedVersion: 1,
      reason: 'end observe',
      actor,
    })
    expect(modeRollback.mode).toMatchObject({ configuredMode: 'enforce', effectiveMode: 'enforce' })
  })
})

describe('policy center service · modes (observe/enforce)', () => {
  it('安全族 / 不变量拒绝 observe；仅 preview 运行期调参族允许 observe 与过期回落', async () => {
    const h = createHarness()
    for (const policyKey of ['auth.realm-policy', 'app.auth.qrcode', 'auth.client-policy']) {
      await expect(
        h.service.updateMode({
          policyKey,
          ...(policyKey === 'auth.client-policy'
            ? { scope: { realm: Realm.ADMIN, clientType: ClientType.ADMIN_WEB } }
            : {}),
          mode: 'observe',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          expectedVersion: 0,
          reason,
          actor,
        }),
        policyKey,
      ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    }

    await expect(
      h.service.updateMode({
        policyKey: 'auth.cleanup.retention',
        mode: 'observe',
        expectedVersion: 0,
        reason,
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)

    await expect(
      h.service.updateMode({
        policyKey: 'auth.cleanup.retention',
        mode: 'observe',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        expectedVersion: 0,
        reason,
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)

    const observe = await h.service.updateMode({
      policyKey: 'auth.cleanup.retention',
      mode: 'observe',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      expectedVersion: 0,
      reason,
      actor,
    })
    expect(observe.mode).toMatchObject({
      configuredMode: 'observe',
      effectiveMode: 'observe',
      expired: false,
    })
    const eff = await h.service.getEffective({ key: 'auth.cleanup.retention' })
    expect(eff.items[0]).toMatchObject({
      configuredMode: 'observe',
      mode: 'observe',
      modeExpired: false,
    })

    // 种一条已过期的观察模式：effective 自动落回 enforce
    h.modes.set(`auth.cleanup.retention:{}`, {
      policyKey: 'auth.cleanup.retention',
      scopeKey: '{}',
      scope: {},
      mode: 'observe',
      reason: 'expired window',
      expiresAt: new Date(Date.now() - 1000),
      version: 2,
      updatedBy: actor.userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const expiredEff = await h.service.getEffective({ key: 'auth.cleanup.retention' })
    expect(expiredEff.items[0]).toMatchObject({
      configuredMode: 'observe',
      mode: 'enforce',
      modeExpired: true,
    })

    // 即使库里残留安全族的 observe 行，effective 也始终 enforce（不显示为 observe-active）
    h.modes.set(`app.auth.qrcode:{}`, {
      policyKey: 'app.auth.qrcode',
      scopeKey: '{}',
      scope: {},
      mode: 'observe',
      reason: 'legacy observe row',
      expiresAt: new Date(Date.now() + 60_000),
      version: 1,
      updatedBy: actor.userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const securityEff = await h.service.getEffective({ key: 'app.auth.qrcode' })
    expect(securityEff.items[0]).toMatchObject({
      configuredMode: 'enforce',
      mode: 'enforce',
      modeExpired: false,
    })
  })

  it('client-policy mode 需要合法 realm/clientType scope；安全族恒 enforce；版本冲突 40003', async () => {
    const h = createHarness()
    await expect(
      h.service.updateMode({
        policyKey: 'auth.client-policy',
        mode: 'enforce',
        expectedVersion: 0,
        reason,
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    const result = await h.service.updateMode({
      policyKey: 'auth.client-policy',
      scope: { realm: Realm.ADMIN, clientType: ClientType.ADMIN_WEB },
      mode: 'enforce',
      expectedVersion: 0,
      reason,
      actor,
    })
    expect(result.mode?.scope).toEqual({ realm: 'admin', clientType: 'admin-web' })
    expect(result.mode?.version).toBe(1)
    await expect(
      h.service.updateMode({
        policyKey: 'auth.client-policy',
        scope: { realm: Realm.ADMIN, clientType: ClientType.ADMIN_WEB },
        mode: 'enforce',
        expectedVersion: 0,
        reason,
        actor,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
  })
})

describe('policy center service · simulate / dry-run', () => {
  it('草稿覆盖驱动同一 resolver 输出前后差异；不写库/不改缓存/不改 revision', async () => {
    const h = createHarness({
      policyRows: {
        'app:miniapp': {
          realm: 'app',
          clientType: 'miniapp',
          version: 1,
          allowedLoginChannels: ['otp'],
        },
      },
    })
    const result = await h.service.simulate({
      matrix: false,
      clientPolicies: [
        {
          realm: 'app',
          clientType: 'miniapp',
          patch: { allowedLoginChannels: ['otp', 'qr'] },
        },
      ],
      loginEntries: [{ realm: 'app', clientType: 'miniapp', channel: LoginChannel.QR }],
      appSettings: [{ key: 'app.auth.qrcode', value: 1 }],
    })
    const loginSample = result.samples.find((sample) => sample.kind === 'login-entry')
    expect(loginSample?.before).toMatchObject({ allow: false, reason: 'policy_disabled' })
    expect(loginSample?.after).toMatchObject({ allow: true, reason: 'allowed' })
    expect(loginSample?.changed).toBe(true)
    expect(result.summary.total).toBeGreaterThan(0)
    expect(result.summary.changed).toBeGreaterThan(0)
    expect(result.summary.allowedBefore).toBeLessThan(result.summary.allowedAfter)

    const appSettingSample = result.samples.find((sample) => sample.kind === 'app-setting')
    expect(appSettingSample).toMatchObject({ changed: true, before: 0, after: 1 })

    expect(h.values.size).toBe(0)
    expect(h.revisions).toHaveLength(0)
    expect(h.cache.setAppSettings).not.toHaveBeenCalled()
  })

  it('matrix 默认枚举登录/注册/义务/MFA/QR 样本；capabilities 可对比', async () => {
    const h = createHarness()
    const result = await h.service.simulate({
      capabilities: true,
      appSettings: [
        {
          key: 'app.auth.email',
          value: {
            authEnable: 1,
            sendEnable: 1,
            verifyFigure: 6,
            verifyTtl: 300,
            sendLimit: 5,
            sendTtl: 600,
            newUserSignup: 0,
            dailyLimit: 0,
          },
        },
      ],
    })
    const kinds = new Set(result.samples.map((sample) => sample.kind))
    expect(kinds.has('login-entry')).toBe(true)
    expect(kinds.has('registration')).toBe(true)
    expect(kinds.has('obligation-cap')).toBe(true)
    expect(kinds.has('mfa')).toBe(true)
    expect(kinds.has('qr-confirmation')).toBe(true)
    expect(kinds.has('capabilities')).toBe(true)
    expect(result.samples.length).toBeGreaterThan(40)
  })

  it('非法草稿 patch / 不可编辑策略族 / 未知 key → 40000；不产生写操作', async () => {
    const h = createHarness()
    await expect(
      h.service.simulate({
        matrix: false,
        clientPolicies: [{ realm: 'admin', clientType: 'admin-web', patch: { maxSessions: 0 } }],
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    await expect(
      h.service.simulate({
        matrix: false,
        appSettings: [{ key: 'auth.realm-policy', value: {} }],
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    await expect(
      h.service.simulate({
        matrix: false,
        appSettings: [{ key: 'unknown.key', value: {} }],
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    expect(h.values.size).toBe(0)
    expect(h.cache.setAppSettings).not.toHaveBeenCalled()
  })
})

describe('policy center · contract/permission sanity', () => {
  it('新权限码与边界类常量存在', () => {
    expect(SystemPermissions.POLICY_CENTER).toMatchObject({
      LIST: 'system:policy-center:list',
      READ: 'system:policy-center:read',
      UPDATE: 'system:policy-center:update',
      SIMULATE: 'system:policy-center:simulate',
      ROLLBACK: 'system:policy-center:rollback',
    })
    expect(Object.values(PolicyCenterBoundaryClass)).toEqual([
      'invariant',
      'bounded-tunable',
      'time-bound-exception',
      'bootstrap-kill-switch',
    ])
  })

  it('computeRevisionDiff 对对象/标量给出字段级 diff', () => {
    expect(computeRevisionDiff({ a: 1, b: 2 }, { b: 3, c: 4 })).toEqual({
      changedFields: ['b'],
      addedFields: ['c'],
      removedFields: ['a'],
    })
    expect(computeRevisionDiff(1, 1).changedFields).toEqual([])
    expect(computeRevisionDiff(1, 2).changedFields).toEqual(['$'])
  })
})

describe('policy center · 读端点 service 层 admin realm 纵深', () => {
  it('app realm actor 调用读 / simulate 服务方法 → 40105（controller 已有 RequireRealm）', async () => {
    const h = createHarness()
    const appActor = { userId: 'app-user', userName: 'app-user', realm: 'app' }
    const adminActor = { userId: 'admin-user', userName: 'admin-user', realm: 'admin' }

    await expect(h.service.getEffective({}, undefined, appActor)).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
    await expect(h.service.listRevisions({}, appActor)).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
    await expect(h.service.getRevision(randomUUID(), appActor)).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
    await expect(h.service.simulate({ matrix: false }, appActor)).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )

    await expect(h.service.getEffective({}, undefined, adminActor)).resolves.toBeDefined()
    await expect(h.service.listRevisions({}, adminActor)).resolves.toBeDefined()
    await expect(h.service.simulate({ matrix: false }, adminActor)).resolves.toBeDefined()
  })
})

// 避免 noUnusedLocals：类型仅用于断言上下文
export interface _PolicyCenterTestTypes {
  mode: IWalnutAdminPolicyCenterMode
  policy: IWalnutAdminClientPolicy
  scopeKey: typeof canonicalScopeKey
}
