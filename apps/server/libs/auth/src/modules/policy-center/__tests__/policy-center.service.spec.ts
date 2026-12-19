import type { IWalnutAdminClientPolicy, IWalnutAdminPolicyCenterMode } from '@walnut/contract'
import type { PolicyModeEntity } from '../entity/policy-mode.entity'
import type { PolicyRevisionEntity } from '../entity/policy-revision.entity'
import { randomUUID } from 'node:crypto'
import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionDataStale,
  WalnutAdminExceptionRequestDataError,
} from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionServiceUnavailableDependencyDown } from '@walnut-server/exceptions/base/503'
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
import { PolicyCenterRuntimeService } from '../policy-center-runtime.service'
import { canonicalScopeKey } from '../policy-center.registry'
import { computeRevisionDiff, PolicyCenterService } from '../policy-center.service'

interface IHarnessOptions {
  legacySettings?: Record<string, string> | null
  legacyReadThrows?: boolean
  policyValuesReadThrows?: boolean
  modesReadThrows?: boolean
  projectionFailures?: number
  config?: Record<string, unknown>
  policyRows?: Record<string, Record<string, unknown>>
  seedPolicyValues?: Record<string, unknown>
  /** F-01：模拟 auth_client_policy 表读取失败（resolveWithSourcesMeta.readFailed=true） */
  clientPolicyReadThrows?: boolean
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
    listPolicyModes: async (policyKey?: string) => {
      if (options.modesReadThrows === true) throw new Error('policy mode db down')
      return [...modes.values()].filter(
        (row) => policyKey === undefined || row.policyKey === policyKey,
      )
    },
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
      if (options.clientPolicyReadThrows === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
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
    findByRealm: async (realm: string) => {
      if (options.clientPolicyReadThrows === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
      return Object.entries(clientRows)
        .filter(([key]) => key.startsWith(`${realm}:`))
        .map(([, row]) => makeRealmClientRow(row))
    },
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
  const cacheData = new Map<string, string>(Object.entries(options.legacySettings ?? {}))
  const failClosedProjections = new Map<string, unknown>()
  let remainingProjectionFailures = options.projectionFailures ?? 0
  const cache = {
    getAppSettings: async () => {
      if (options.legacyReadThrows === true) throw new Error('redis down')
      const snapshot = Object.fromEntries(cacheData)
      for (const [key, value] of failClosedProjections) {
        snapshot[key] = JSON.stringify(value)
      }
      return options.legacySettings === null &&
        cacheData.size === 0 &&
        failClosedProjections.size === 0
        ? null
        : snapshot
    },
    setAppSettings: vi.fn(async (value: Record<string, string>) => {
      if (remainingProjectionFailures > 0) {
        remainingProjectionFailures -= 1
        throw new Error('projection write failed')
      }
      cacheData.clear()
      failClosedProjections.clear()
      for (const [key, entry] of Object.entries(value)) cacheData.set(key, entry)
    }),
    applyFailClosedProjection: vi.fn(async (key: string, value: unknown) => {
      failClosedProjections.set(key, value)
      return false
    }),
    invalidateMemoForExternalCacheRemoval: vi.fn(),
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

  return {
    service,
    repo,
    values,
    modes,
    revisions,
    legacy,
    cache,
    cacheData,
    failClosedProjections,
    applyFailClosed: cache.applyFailClosedProjection,
    audit,
    cacheAuthz,
    dataScope,
  }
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

  it('effective 在 auth_client_policy 读失败 → client-policy item fail-closed + 顶层 readFailed（不把默认当有效策略）', async () => {
    const h = createHarness({ clientPolicyReadThrows: true })
    const result = await h.service.getEffective()

    expect(result.readFailed).toBe(true)
    const clientItems = result.items.filter((item) => item.key === 'auth.client-policy')
    expect(clientItems).toHaveLength(8)
    for (const item of clientItems) {
      expect(item).toMatchObject({
        source: 'read-failed',
        readFailed: true,
        version: 0,
        value: { status: false },
        mode: 'enforce',
      })
    }
    // 非 client-policy 项自身读取成功仍保持正常，不被误标
    expect(effectiveItem(result, 'app.auth.email')).toMatchObject({
      source: 'default',
      readFailed: false,
    })

    // 按 key 过滤时同样返回 read-failed（单项查询不会丢元数据）
    const scoped = await h.service.getEffective({ key: 'auth.client-policy' })
    expect(scoped.readFailed).toBe(true)
    expect(scoped.items).toHaveLength(8)
    expect(scoped.items.every((item) => item.source === 'read-failed' && item.readFailed)).toBe(
      true,
    )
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

  it('effective：mode 表读取失败时 preview 族 fail-closed（readFailed），运行期回落 baseline', async () => {
    const h = createHarness({
      modesReadThrows: true,
      seedPolicyValues: {
        'auth.observation.thresholds': {
          windowDays: 1,
          expiryWarningDays: 1,
          minSamples: 0,
          allowDenyRate: 1,
        },
      },
    })
    const effective = await h.service.getEffective({ key: 'auth.observation.thresholds' })
    expect(effective.readFailed).toBe(true)
    expect(effective.items[0]).toMatchObject({
      key: 'auth.observation.thresholds',
      source: 'read-failed',
      readFailed: true,
      value: { windowDays: 30, expiryWarningDays: 7, minSamples: 0, allowDenyRate: 0 },
    })
    // 安全族恒 enforce，不因 mode 表失败标记 readFailed / 改值
    const security = await h.service.getEffective({ key: 'app.auth.email' })
    expect(security.items[0]).toMatchObject({ source: 'default', readFailed: false })

    const runtime = new PolicyCenterRuntimeService(h.service)
    const baseline = { windowDays: 30, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 }
    const decision = await runtime.resolveRuntimePolicy('auth.observation.thresholds', { baseline })
    expect(decision).toMatchObject({
      value: baseline,
      candidate: null,
      decision: 'fallback',
      reason: 'read_failed_fallback',
      readFailed: true,
    })
  })

  it('effective：部分对象值补齐（门控 failClosed / 调参 descriptor 默认；observation / email / forceQuit / capjs）', async () => {
    const h = createHarness({
      seedPolicyValues: {
        'auth.observation.thresholds': { windowDays: 14 },
        'app.auth.email': { authEnable: 0 },
        'app.auth.opaque': { newUserSignup: 0 },
        'app.global.forceQuit.config': { updatePass: 'MANUAL_COUNTDOWN_MODAL' },
        'app.global.capjs.config': { count: 5, ttl: 120 },
      },
    })
    const observation = await h.service.getEffective({ key: 'auth.observation.thresholds' })
    expect(observation.items[0]).toMatchObject({
      source: 'policy-center',
      value: { windowDays: 14, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 },
    })
    const email = await h.service.getEffective({ key: 'app.auth.email' })
    expect(email.items[0]?.value).toEqual({
      authEnable: 0,
      // sendEnable 缺失按 failClosed 0 补齐（不是 default 1）
      sendEnable: 0,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    })
    const opaque = await h.service.getEffective({ key: 'app.auth.opaque' })
    expect(opaque.items[0]?.value).toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })
    const forceQuit = await h.service.getEffective({ key: 'app.global.forceQuit.config' })
    expect(forceQuit.items[0]?.value).toMatchObject({
      updatePass: 'MANUAL_COUNTDOWN_MODAL',
      resetPass: 'FORCE_COUNTDOWN_MODAL',
      userKickOther: 'MANUAL_COUNTDOWN_MODAL',
    })
    expect(Object.keys(forceQuit.items[0]?.value as object)).toHaveLength(12)
    const cap = await h.service.getEffective({ key: 'app.global.capjs.config' })
    expect(cap.items[0]?.value).toEqual({
      count: 5,
      size: 16,
      difficulty: 4,
      ttl: 120,
      throttleLimit: 4,
      throttleTtl: 60,
    })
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
  it('更新后仅按变更 key 合并投影 APP:SETTING（保留通用键、不做整表快照覆盖）', async () => {
    const h = createHarness({
      legacySettings: {
        'app.functional.front': JSON.stringify({ fullScreen: '1' }),
      },
    })
    await h.service.updateFamilyValue({
      key: 'app.auth.qrcode',
      value: 1,
      expectedVersion: 0,
      reason,
      actor,
    })
    expect(h.cacheData.get('app.functional.front')).toBe(JSON.stringify({ fullScreen: '1' }))
    expect(JSON.parse(h.cacheData.get('app.auth.qrcode')!)).toBe(1)
    // 单 key 投影：不把未变更迁移键重写为默认值（启动预热负责全表）
    expect(h.cacheData.has('app.auth.email')).toBe(false)
  })

  it('并发更新两个不同 key：per-key 合并 / 串行写保留两者，不丢更新', async () => {
    const h = createHarness({
      legacySettings: { 'app.functional.front': JSON.stringify({ fullScreen: '1' }) },
    })
    await Promise.all([
      h.service.updateFamilyValue({
        key: 'app.auth.qrcode',
        value: 1,
        expectedVersion: 0,
        reason,
        actor,
      }),
      h.service.updateFamilyValue({
        key: 'app.auth.wechat',
        value: { authEnable: 1, newUserSignup: 1, loginLimit: 10, loginTtl: 60 },
        expectedVersion: 0,
        reason,
        actor,
      }),
    ])
    expect(JSON.parse(h.cacheData.get('app.auth.qrcode')!)).toBe(1)
    expect(JSON.parse(h.cacheData.get('app.auth.wechat')!)).toEqual({
      authEnable: 1,
      newUserSignup: 1,
      loginLimit: 10,
      loginTtl: 60,
    })
    expect(h.cacheData.get('app.functional.front')).toBe(JSON.stringify({ fullScreen: '1' }))
  })

  it('投影写失败：重试成功；重试耗尽后仍保持 failClosed 投影', async () => {
    const retry = createHarness({ projectionFailures: 1 })
    await retry.service.updateFamilyValue({
      key: 'app.auth.qrcode',
      value: 1,
      expectedVersion: 0,
      reason,
      actor,
    })
    expect(JSON.parse(retry.cacheData.get('app.auth.qrcode')!)).toBe(1)
    expect(retry.cache.setAppSettings).toHaveBeenCalledTimes(2)

    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const exhausted = createHarness({ projectionFailures: 10 })
      await exhausted.service.updateFamilyValue({
        key: 'app.auth.qrcode',
        value: 1,
        expectedVersion: 0,
        reason,
        actor,
      })
      expect(exhausted.cacheData.has('app.auth.qrcode')).toBe(false)
      expect(
        errorSpy.mock.calls.some((call) =>
          call.map(String).join(' ').includes('failed to refresh APP:SETTING projection'),
        ),
      ).toBe(true)
    } finally {
      errorSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('投影写失败耗尽：旧宽松缓存会被 failClosed overlay 覆盖（不残留 enabled）', async () => {
    const opaqueEnabled = { authEnable: 1, register: 1, forget: 1, change: 1 }
    const opaqueDisabled = { authEnable: 0, register: 0, forget: 0, change: 0 }
    const h = createHarness({
      legacySettings: {
        'app.auth.opaque': JSON.stringify(opaqueEnabled),
      },
      projectionFailures: 10,
    })
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      await h.service.updateFamilyValue({
        key: 'app.auth.opaque',
        value: opaqueDisabled,
        expectedVersion: 0,
        reason,
        actor,
      })
      expect(h.applyFailClosed).toHaveBeenCalledWith('app.auth.opaque', opaqueDisabled)
      expect(h.failClosedProjections.get('app.auth.opaque')).toEqual(opaqueDisabled)
      const snapshot = (await h.cache.getAppSettings()) as Record<string, string>
      expect(JSON.parse(snapshot['app.auth.opaque']!)).toEqual(opaqueDisabled)
    } finally {
      errorSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('投影读取 effective 抛错：不保留旧宽松值，投影 failClosedValue', async () => {
    const h = createHarness()
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const spy = vi
      .spyOn(h.service, 'getEffective')
      .mockRejectedValueOnce(new Error('effective read exploded'))
    try {
      await h.service.updateFamilyValue({
        key: 'app.auth.qrcode',
        value: 1,
        expectedVersion: 0,
        reason,
        actor,
      })
      expect(JSON.parse(h.cacheData.get('app.auth.qrcode')!)).toBe(0)
    } finally {
      spy.mockRestore()
      errorSpy.mockRestore()
      warnSpy.mockRestore()
    }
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

  // F-06：simulate 的 configured 必须与真实 /auth/capabilities 同源，不写死 true。
  it('capabilities 样本的 email/sms configured 来自真实凭据配置（缺凭据=false，齐全=true）', async () => {
    const otpDraft = [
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
      {
        key: 'app.auth.phone',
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
    ]

    const capabilities = async (config?: Record<string, unknown>) => {
      const h = createHarness({ config })
      const result = await h.service.simulate({ capabilities: true, appSettings: otpDraft })
      return result.samples.filter((sample) => sample.kind === 'capabilities')
    }

    const configuredOf = (
      sample: { before: unknown; after: unknown },
      phase: 'before' | 'after',
    ) => {
      const value = sample[phase] as {
        channels: { otp: { email: { configured: boolean }; sms: { configured: boolean } } }
      }
      return {
        email: value.channels.otp.email.configured,
        sms: value.channels.otp.sms.configured,
      }
    }

    // 无凭据：即使草稿把通道 authEnable/sendEnable 都设为 1，configured 仍必须为 false
    const noCreds = await capabilities()
    expect(noCreds.length).toBe(ClientTypeList.length)
    for (const sample of noCreds) {
      expect(configuredOf(sample, 'before')).toEqual({ email: false, sms: false })
      expect(configuredOf(sample, 'after')).toEqual({ email: false, sms: false })
    }

    // 只配短信凭据 → 仅 sms=true；只配邮件凭据 → 仅 email=true
    const smsOnlyConfig = {
      'vendor.ali.OSS.id': 'sms-access-key',
      'vendor.ali.OSS.secret': 'sms-secret',
    }
    for (const sample of await capabilities(smsOnlyConfig)) {
      expect(configuredOf(sample, 'after')).toEqual({ email: false, sms: true })
    }
    const emailOnlyConfig = {
      'email.host': 'smtp.example.com',
      'email.auth.user': 'noreply@example.com',
      'email.defaults.from.address': 'noreply@example.com',
    }
    for (const sample of await capabilities(emailOnlyConfig)) {
      expect(configuredOf(sample, 'after')).toEqual({ email: true, sms: false })
    }

    // 凭据齐全 → 两个通道 configured=true
    const fullConfig = {
      'vendor.ali.OSS.id': 'sms-access-key',
      'vendor.ali.OSS.secret': 'sms-secret',
      ...emailOnlyConfig,
    }
    for (const sample of await capabilities(fullConfig)) {
      expect(configuredOf(sample, 'before')).toEqual({ email: true, sms: true })
      expect(configuredOf(sample, 'after')).toEqual({ email: true, sms: true })
    }
  })

  it('simulate 的 client-policy 基线读失败 → 受控 50301，不把默认策略当 before 继续 dry-run', async () => {
    const h = createHarness({ clientPolicyReadThrows: true })
    const error = await h.service
      .simulate({
        matrix: false,
        clientPolicies: [{ realm: 'admin', clientType: 'admin-web', patch: { maxSessions: 8 } }],
      })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WalnutAdminExceptionServiceUnavailableDependencyDown)
    expect(h.revisions).toHaveLength(0)
    expect(h.values.size).toBe(0)
    expect(h.cache.setAppSettings).not.toHaveBeenCalled()
  })

  it('simulate 的策略值 / 模式表读失败 → 受控 50301（不用 failClosedValue 冒充 baseline）', async () => {
    const valueDown = createHarness({ policyValuesReadThrows: true })
    await expect(
      valueDown.service.simulate({
        matrix: false,
        appSettings: [{ key: 'app.auth.qrcode', value: 1 }],
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionServiceUnavailableDependencyDown)

    const modeDown = createHarness({ modesReadThrows: true })
    await expect(
      modeDown.service.simulate({
        matrix: false,
        appSettings: [
          {
            key: 'auth.observation.thresholds',
            value: { windowDays: 14, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 },
          },
        ],
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionServiceUnavailableDependencyDown)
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

  it('畸形数组 / null / 原始值项 → 受控 400（不产生 TypeError 500）', async () => {
    const h = createHarness()
    const malformedInputs: unknown[] = [
      { matrix: false, clientPolicies: [null] },
      { matrix: false, clientPolicies: ['admin-web'] },
      { matrix: false, clientPolicies: { realm: 'admin' } },
      { matrix: false, appSettings: [null] },
      { matrix: false, appSettings: [42] },
      { matrix: false, appSettings: 'nope' },
      { matrix: false, loginEntries: [null] },
      { matrix: false, loginEntries: [7] },
      { matrix: false, registrations: [null] },
      { matrix: false, obligations: [null] },
      { matrix: false, mfa: [null] },
      { matrix: false, qrConfirmations: [null] },
    ]
    for (const input of malformedInputs) {
      const error = await h.service.simulate(input as never).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    }
    expect(h.values.size).toBe(0)
    expect(h.cache.setAppSettings).not.toHaveBeenCalled()
  })

  it('嵌套字段类型畸形 → 40099（不产生 TypeError 500）', async () => {
    const h = createHarness()
    const nestedMalformed: unknown[] = [
      {
        matrix: false,
        mfa: [{ realm: 'admin', clientType: 'admin-web', effectiveRoleNames: 'admin' }],
      },
      {
        matrix: false,
        mfa: [{ realm: 'admin', clientType: 'admin-web', effectiveRoleNames: { a: 1 } }],
      },
      {
        matrix: false,
        mfa: [{ realm: 'admin', clientType: 'admin-web', effectiveRoleNames: 7 }],
      },
      {
        matrix: false,
        mfa: [{ realm: 'admin', clientType: 'admin-web', effectiveRoleNames: [1] }],
      },
      {
        matrix: false,
        registrations: [{ channel: 'otp', clientType: 'miniapp', newUserSignup: 'yes' }],
      },
      {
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
      {
        matrix: false,
        obligations: [{ realm: 'admin', clientType: 'admin-web', occurrence: 'bad' }],
      },
      {
        matrix: false,
        loginEntries: [{ realm: 42, clientType: 'admin-web', channel: 'opaque' }],
      },
    ]
    for (const input of nestedMalformed) {
      const error = await h.service.simulate(input as never).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    }
    // 合法相似输入正常返回
    const valid = await h.service.simulate({
      matrix: false,
      mfa: [{ realm: 'admin', clientType: 'admin-web', effectiveRoleNames: ['admin'] }],
    })
    expect(valid.samples).toHaveLength(1)
    expect(valid.samples[0]?.kind).toBe('mfa')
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

  it('actor 缺 realm / realm=null → 40105（不再默认 admin）', async () => {
    const h = createHarness()
    const actors = [
      { userId: 'admin-user', userName: 'admin-user' },
      { userId: 'admin-user', userName: 'admin-user', realm: null },
    ]
    for (const actor of actors) {
      await expect(h.service.getEffective({}, undefined, actor)).rejects.toBeInstanceOf(
        WalnutAdminExceptionNoAccessPermission,
      )
      await expect(h.service.listRevisions({}, actor)).rejects.toBeInstanceOf(
        WalnutAdminExceptionNoAccessPermission,
      )
      await expect(h.service.simulate({ matrix: false }, actor)).rejects.toBeInstanceOf(
        WalnutAdminExceptionNoAccessPermission,
      )
    }
  })
})

// 避免 noUnusedLocals：类型仅用于断言上下文
export interface _PolicyCenterTestTypes {
  mode: IWalnutAdminPolicyCenterMode
  policy: IWalnutAdminClientPolicy
  scopeKey: typeof canonicalScopeKey
}
