import type { PolicyCenterDescriptor, PolicyCenterEffectiveItem } from '@/api/system/policy-center'
import { describe, expect, it } from 'vitest'
import {
  arrayTextToValue,
  arrayValueToText,
  buildCatalogGroupRenderKey,
  buildCatalogRows,
  buildFamilyUpdateRequest,
  buildModeRows,
  buildModeUpdateRequest,
  buildPolicyCenterRevisionQuery,
  buildPolicyCenterRollbackRequest,
  buildPolicyCenterSimulateRequest,
  buildSimulationSummaryCards,
  buildValueFromFormModel,
  canonicalScopeKey,
  computeRevisionDiff,
  createEmptyPolicySimulateFormState,
  createFamilyFormModel,
  fieldSpecHints,
  filterSimulateSamples,
  formatScope,
  groupPolicyRows,
  isoToTimestamp,
  isPolicyFamilyValueEditable,
  normalizeRevisionDiff,
  parseJsonValue,
  resolveCurrentVersionForRevision,
  resolveFamilyReadOnlyReason,
  resolveLatestModeRevisionVersion,
  resolvePolicyCenterAccess,
  stableStringify,
  timestampToIso,
  validateExpectedVersion,
  validateReason,
  validateValueAgainstSchema,
} from '../policy-center'

function descriptor(overrides: Partial<PolicyCenterDescriptor> = {}): PolicyCenterDescriptor {
  return {
    key: 'app.auth.qr',
    group: 'auth-channel',
    boundaryClass: 'bounded-tunable',
    scopeDimensions: ['global'],
    valueType: 'number',
    schema: { kind: 'number', integer: true, min: 0, max: 1 },
    constraints: {},
    defaultValue: 0,
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: ['TestService'],
    editable: true,
    source: 'sys_policy_value',
    observeAllowed: true,
    observeStrategy: 'preview',
    description: 'test family',
    ...overrides,
  }
}

function effectiveItem(
  overrides: Partial<PolicyCenterEffectiveItem> = {},
): PolicyCenterEffectiveItem {
  return {
    key: 'app.auth.qr',
    scope: {},
    value: 0,
    source: 'default',
    version: 0,
    readFailed: false,
    updatedAt: null,
    valueHash: 'hash',
    mode: 'enforce',
    configuredMode: 'enforce',
    modeExpiresAt: null,
    modeExpired: false,
    note: null,
    ...overrides,
  }
}

describe('策略中心权限判定', () => {
  const all = {
    hasList: true,
    hasRead: true,
    hasUpdate: true,
    hasSimulate: true,
    hasRollback: true,
  }

  it('visitor-only 一律阻断（即使权限串带 :list/:read）', () => {
    expect(resolvePolicyCenterAccess({ ...all, visitorOnly: true })).toEqual({
      visitorOnly: true,
      canFetchList: false,
      canRead: false,
      canUpdate: false,
      canSimulate: false,
      canRollback: false,
      blockedReason: 'visitor',
    })
  })

  it('缺 list 权限时不发起任何请求', () => {
    const state = resolvePolicyCenterAccess({
      visitorOnly: false,
      hasList: false,
      hasRead: true,
      hasUpdate: true,
      hasSimulate: true,
      hasRollback: true,
    })
    expect(state.blockedReason).toBe('list')
    expect(state.canFetchList).toBe(false)
    expect(state.canUpdate).toBe(false)
  })

  it('admin（list/read/simulate）只读 + 可仿真；developer 全开', () => {
    const admin = resolvePolicyCenterAccess({
      visitorOnly: false,
      hasList: true,
      hasRead: true,
      hasUpdate: false,
      hasSimulate: true,
      hasRollback: false,
    })
    expect(admin).toMatchObject({
      canFetchList: true,
      canRead: true,
      canUpdate: false,
      canSimulate: true,
      canRollback: false,
      blockedReason: null,
    })

    const developer = resolvePolicyCenterAccess({ visitorOnly: false, ...all })
    expect(developer).toMatchObject({
      canFetchList: true,
      canRead: true,
      canUpdate: true,
      canSimulate: true,
      canRollback: true,
      blockedReason: null,
    })
  })
})

describe('目录合并 / 只读判定 / 分组', () => {
  const invariant = descriptor({
    key: 'auth.realm-policy',
    group: 'admission',
    boundaryClass: 'invariant',
    editable: false,
    observeAllowed: false,
    schema: { kind: 'matrix', dimensions: ['realm'] },
    defaultValue: { admin: {} },
  })
  const qr = descriptor({ key: 'app.auth.qr' })
  const clientPolicy = descriptor({
    key: 'auth.client-policy',
    group: 'admission',
    scopeDimensions: ['realm', 'clientType'],
    valueType: 'object',
    schema: { kind: 'client-policy', fields: ['status'] },
    observeAllowed: true,
  })
  const exception = descriptor({
    key: 'auth.admission-overrides',
    group: 'exceptions',
    boundaryClass: 'time-bound-exception',
    editable: false,
    observeAllowed: false,
    valueType: 'array',
    schema: { kind: 'array', items: 'string' },
    defaultValue: [],
  })

  it('只读原因：不变量 / 不可编辑 / 专用端点 / 缺 descriptor', () => {
    expect(resolveFamilyReadOnlyReason(invariant)).toBe('invariant')
    expect(resolveFamilyReadOnlyReason(exception)).toBe('non-editable')
    expect(resolveFamilyReadOnlyReason(clientPolicy)).toBe('dedicated-endpoint')
    expect(resolveFamilyReadOnlyReason(null)).toBe('missing-descriptor')
    expect(resolveFamilyReadOnlyReason(qr)).toBeNull()
    expect(isPolicyFamilyValueEditable(qr)).toBe(true)
    expect(isPolicyFamilyValueEditable(clientPolicy)).toBe(false)
    expect(isPolicyFamilyValueEditable(invariant)).toBe(false)
  })

  it('按 descriptor 顺序合并 effective；client-policy 按作用域展开；未知族保留只读', () => {
    const rows = buildCatalogRows(
      [invariant, qr, clientPolicy, exception],
      [
        effectiveItem({
          key: 'auth.realm-policy',
          source: 'contract',
          value: { admin: {} },
        }),
        effectiveItem({ key: 'app.auth.qr', source: 'default', version: 0, value: 0 }),
        effectiveItem({
          key: 'auth.client-policy',
          scope: { realm: 'admin', clientType: 'admin-web' },
          source: 'client-policy',
          version: 2,
          value: { status: true },
        }),
        effectiveItem({
          key: 'auth.client-policy',
          scope: { realm: 'app', clientType: 'miniapp' },
          source: 'client-policy',
          version: 1,
          value: { status: false },
        }),
        effectiveItem({
          key: 'unknown.family',
          source: 'contract',
          value: { x: 1 },
        }),
      ],
    )

    expect(rows.map((row) => `${row.key}:${row.scopeKey}`)).toEqual([
      'auth.realm-policy:{}',
      'app.auth.qr:{}',
      'auth.client-policy:{"clientType":"admin-web","realm":"admin"}',
      'auth.client-policy:{"clientType":"miniapp","realm":"app"}',
      'auth.admission-overrides:{}',
      'unknown.family:{}',
    ])
    expect(rows[0]?.readOnlyReason).toBe('invariant')
    expect(rows[0]?.writable).toBe(false)
    expect(rows[1]?.writable).toBe(true)
    expect(rows[2]?.readOnlyReason).toBe('dedicated-endpoint')
    expect(rows[4]?.readOnlyReason).toBe('non-editable')
    expect(rows[5]?.readOnlyReason).toBe('missing-descriptor')
  })

  it('按边界类别分组按 contract 顺序；按来源分组按来源顺序', () => {
    const rows = buildCatalogRows(
      [invariant, qr, clientPolicy, exception],
      [
        effectiveItem({ key: 'auth.realm-policy', source: 'contract', value: { admin: {} } }),
        effectiveItem({ key: 'app.auth.qr', source: 'default', value: 0 }),
        effectiveItem({
          key: 'auth.client-policy',
          scope: { realm: 'admin', clientType: 'admin-web' },
          source: 'client-policy',
          value: { status: true },
        }),
      ],
    )

    const byBoundary = groupPolicyRows(rows, 'boundary')
    expect(byBoundary.map((group) => group.key)).toEqual([
      'invariant',
      'bounded-tunable',
      'time-bound-exception',
    ])
    const bounded = byBoundary.find((group) => group.key === 'bounded-tunable')
    expect(bounded?.rows.map((row) => row.key)).toEqual(['auth.client-policy', 'app.auth.qr'])

    const bySource = groupPolicyRows(rows, 'source')
    expect(bySource.map((group) => group.key)).toEqual([
      'client-policy',
      'contract',
      'default',
      'unknown',
    ])
    expect(bySource.find((group) => group.key === 'unknown')?.rows.map((row) => row.key)).toEqual([
      'auth.admission-overrides',
    ])
  })
})

describe('catalog 分组渲染 key', () => {
  const invariant = descriptor({
    key: 'auth.realm-policy',
    group: 'admission',
    boundaryClass: 'invariant',
    editable: false,
    observeAllowed: false,
    schema: { kind: 'matrix', dimensions: ['realm'] },
    defaultValue: { admin: {} },
  })
  const qr = descriptor({ key: 'app.auth.qr' })

  function buildGroup(
    options: {
      items?: PolicyCenterEffectiveItem[]
      groupBy?: 'boundary' | 'source'
      key?: 'invariant' | 'bounded-tunable'
    } = {},
  ) {
    const rows = buildCatalogRows(
      [invariant, qr],
      options.items ?? [
        effectiveItem({
          key: 'auth.realm-policy',
          source: 'contract',
          value: { admin: {} },
        }),
        effectiveItem({ key: 'app.auth.qr', source: 'default', value: 0 }),
      ],
    )
    const groups = groupPolicyRows(rows, options.groupBy ?? 'boundary')
    return groups.find((group) => group.key === (options.key ?? 'invariant'))!
  }

  const baseContext = {
    groupBy: 'boundary' as const,
    locale: 'zh-CN',
    canUpdate: false,
    catalogHash: 'catalog-hash-1',
    columnsSignature: '策略族|有效值',
  }

  it('相同输入稳定；行数据 / 有效值 / 模式变化时 key 变化', () => {
    const base = buildCatalogGroupRenderKey(buildGroup(), baseContext)
    expect(buildCatalogGroupRenderKey(buildGroup(), { ...baseContext })).toBe(base)

    // 同组内过滤后行集合变化（一个作用域 → 两个作用域）
    const multiScopeRows = buildCatalogRows(
      [invariant, qr],
      [
        effectiveItem({
          key: 'auth.realm-policy',
          scope: { realm: 'admin' },
          source: 'contract',
          value: { admin: {} },
        }),
        effectiveItem({
          key: 'auth.realm-policy',
          scope: { realm: 'app' },
          source: 'contract',
          value: { app: {} },
        }),
      ],
    )
    const multiScopeGroup = groupPolicyRows(multiScopeRows, 'boundary').find(
      (group) => group.key === 'invariant',
    )!
    expect(buildCatalogGroupRenderKey(multiScopeGroup, baseContext)).not.toBe(base)

    // 不同分组（分组 key 不同）key 不同
    expect(
      buildCatalogGroupRenderKey(buildGroup({ key: 'bounded-tunable' }), baseContext),
    ).not.toBe(base)

    const changedItems = (overrides: Partial<PolicyCenterEffectiveItem>) =>
      buildGroup({
        items: [
          effectiveItem({
            key: 'auth.realm-policy',
            source: 'contract',
            value: { admin: {} },
            ...overrides,
          }),
        ],
      })

    const valueChanged = buildGroup({
      items: [
        effectiveItem({
          key: 'auth.realm-policy',
          source: 'contract',
          value: { admin: { login: false } },
        }),
      ],
    })
    expect(buildCatalogGroupRenderKey(valueChanged, baseContext)).not.toBe(base)

    for (const overrides of [
      { version: 2 },
      { mode: 'observe' as const },
      { configuredMode: 'observe' as const },
      { modeExpired: true },
      { readFailed: true },
      { updatedAt: '2026-12-16T00:00:00.000Z' },
      { note: 'changed' },
    ]) {
      expect(
        buildCatalogGroupRenderKey(changedItems(overrides), baseContext),
        JSON.stringify(overrides),
      ).not.toBe(base)
    }
  })

  it('分组方式 / 列签名 / 语言 / 权限 / 目录哈希变化时 key 变化', () => {
    const group = buildGroup()
    const base = buildCatalogGroupRenderKey(group, baseContext)

    expect(buildCatalogGroupRenderKey(group, { ...baseContext, groupBy: 'source' })).not.toBe(base)
    expect(
      buildCatalogGroupRenderKey(group, { ...baseContext, columnsSignature: 'Key|Value' }),
    ).not.toBe(base)
    expect(buildCatalogGroupRenderKey(group, { ...baseContext, locale: 'en-US' })).not.toBe(base)
    expect(buildCatalogGroupRenderKey(group, { ...baseContext, canUpdate: true })).not.toBe(base)
    expect(
      buildCatalogGroupRenderKey(group, { ...baseContext, catalogHash: 'catalog-hash-2' }),
    ).not.toBe(base)
  })
})

describe('策略族值：原因 / 版本 / schema 校验 / 表单与载荷', () => {
  it('reason 与 expectedVersion 同 server 口径', () => {
    expect(validateReason('abcd')).toBeNull()
    expect(validateReason('  abcd  ')).toBeNull()
    expect(validateReason('x'.repeat(200))).toBeNull()
    expect(validateReason('')).not.toBeNull()
    expect(validateReason('abc')).not.toBeNull()
    expect(validateReason('x'.repeat(201))).not.toBeNull()

    expect(validateExpectedVersion(0)).toBeNull()
    expect(validateExpectedVersion(5)).toBeNull()
    expect(validateExpectedVersion(-1)).not.toBeNull()
    expect(validateExpectedVersion(1.5)).not.toBeNull()
    expect(validateExpectedVersion('1')).not.toBeNull()
  })

  it('对象 / 标量 / 枚举 / 数组字段按 schema 校验', () => {
    const schema = {
      kind: 'object',
      fields: {
        authEnable: { type: 'number', integer: true, min: 0, max: 1 },
        mode: { type: 'enum', enumValues: ['a', 'b'] },
        enabled: { type: 'boolean' },
        list: { type: 'array', items: 'string', minItems: 1, maxItems: 2 },
      },
      required: ['authEnable'],
    }
    const valid = {
      authEnable: 1,
      mode: 'a',
      enabled: true,
      list: ['x'],
    }
    expect(validateValueAgainstSchema(schema, valid)).toEqual([])

    const missing = validateValueAgainstSchema(schema, {})
    expect(missing.length).toBeGreaterThan(0)

    const unknown = validateValueAgainstSchema(schema, { ...valid, extra: 1 })
    expect(unknown.some((message) => message.includes('extra'))).toBe(true)

    expect(validateValueAgainstSchema(schema, { ...valid, authEnable: 2 }).length).toBeGreaterThan(
      0,
    )
    expect(
      validateValueAgainstSchema(schema, { ...valid, authEnable: 0.5 }).length,
    ).toBeGreaterThan(0)
    expect(validateValueAgainstSchema(schema, { ...valid, mode: 'c' }).length).toBeGreaterThan(0)
    expect(validateValueAgainstSchema(schema, { ...valid, enabled: 'yes' }).length).toBeGreaterThan(
      0,
    )
    expect(validateValueAgainstSchema(schema, { ...valid, list: [] }).length).toBeGreaterThan(0)
    expect(
      validateValueAgainstSchema(schema, { ...valid, list: ['x', 'y', 'z'] }).length,
    ).toBeGreaterThan(0)
    expect(validateValueAgainstSchema(schema, { ...valid, list: ['x', 1] }).length).toBeGreaterThan(
      0,
    )
    expect(validateValueAgainstSchema(schema, 'not-object').length).toBeGreaterThan(0)

    expect(
      validateValueAgainstSchema({ kind: 'number', integer: true, min: 0, max: 1 }, 2).length,
    ).toBeGreaterThan(0)
    expect(
      validateValueAgainstSchema({ kind: 'array', items: 'string', minItems: 1 }, []).length,
    ).toBeGreaterThan(0)
    expect(validateValueAgainstSchema({ kind: 'boolean' }, true)).toEqual([])
  })

  it('解析 JSON / 表单模型与标量数组互转', () => {
    expect(parseJsonValue('{"a":1}')).toEqual({ ok: true, value: { a: 1 } })
    const invalid = parseJsonValue('{bad')
    expect(invalid.ok).toBe(false)
    expect(invalid.error).toBeTruthy()

    const objectDescriptor = descriptor({
      key: 'app.auth.opaque',
      valueType: 'object',
      schema: {
        kind: 'object',
        fields: {
          authEnable: { type: 'number', integer: true, min: 0, max: 1 },
          register: { type: 'number', integer: true, min: 0, max: 1 },
          forget: { type: 'number', integer: true, min: 0, max: 1 },
          change: { type: 'number', integer: true, min: 0, max: 1 },
        },
      },
      defaultValue: { authEnable: 0, register: 0, forget: 0, change: 0 },
    })
    const objectModel = createFamilyFormModel(objectDescriptor, {
      authEnable: 1,
      register: 0,
      forget: 1,
      change: 0,
    })
    expect(objectModel).toEqual({
      kind: 'object',
      fields: { authEnable: 1, register: 0, forget: 1, change: 0 },
    })
    expect(buildValueFromFormModel(objectDescriptor, objectModel)).toEqual({
      authEnable: 1,
      register: 0,
      forget: 1,
      change: 0,
    })

    const arrayDescriptor = descriptor({
      key: 'app.global.ipBlackList',
      valueType: 'array',
      schema: { kind: 'array', items: 'string', minItems: 0, maxItems: 10000 },
      defaultValue: [],
    })
    const arrayModel = createFamilyFormModel(arrayDescriptor, ['1.1.1.1', '2.2.2.2'])
    expect(arrayModel).toEqual({ kind: 'scalar', value: '1.1.1.1\n2.2.2.2' })
    expect(buildValueFromFormModel(arrayDescriptor, arrayModel)).toEqual(['1.1.1.1', '2.2.2.2'])
    expect(arrayTextToValue('  a \n\n b \n')).toEqual(['a', 'b'])
    expect(arrayValueToText(['a', 'b'])).toBe('a\nb')
  })

  it('字段提示：必填 / 范围 / 枚举 / 数组长度', () => {
    expect(fieldSpecHints({ type: 'number', min: 1, max: 10 }, true).length).toBeGreaterThanOrEqual(
      2,
    )
    expect(fieldSpecHints({ type: 'enum', enumValues: ['a', 'b'] }, false).join(' ')).toContain('a')
    expect(fieldSpecHints({ type: 'array', minItems: 1, maxItems: 5 }, false).join(' ')).toContain(
      '1',
    )
  })

  it('buildFamilyUpdateRequest：只读拒绝 / 无变更 / schema 错误 / 合法载荷', () => {
    const qr = descriptor({ key: 'app.auth.qr' })
    const current = effectiveItem({ key: 'app.auth.qr', value: 0, version: 3 })

    const valid = buildFamilyUpdateRequest({
      descriptor: qr,
      effective: current,
      value: 1,
      reason: '  enable qr  ',
    })
    expect(valid.errors).toEqual([])
    expect(valid.payload).toEqual({
      key: 'app.auth.qr',
      value: 1,
      expectedVersion: 3,
      reason: 'enable qr',
    })

    const unchanged = buildFamilyUpdateRequest({
      descriptor: qr,
      effective: current,
      value: 0,
      reason: 'enable qr',
    })
    expect(unchanged.payload).toBeNull()
    expect(unchanged.errors.length).toBeGreaterThan(0)

    const badValue = buildFamilyUpdateRequest({
      descriptor: qr,
      effective: current,
      value: 2,
      reason: 'enable qr',
    })
    expect(badValue.payload).toBeNull()

    const badReason = buildFamilyUpdateRequest({
      descriptor: qr,
      effective: current,
      value: 1,
      reason: 'no',
    })
    expect(badReason.payload).toBeNull()

    const firstWrite = buildFamilyUpdateRequest({
      descriptor: qr,
      effective: null,
      value: 1,
      reason: 'enable qr',
    })
    expect(firstWrite.payload?.expectedVersion).toBe(0)

    const invariant = descriptor({
      key: 'auth.realm-policy',
      boundaryClass: 'invariant',
      editable: false,
    })
    const readOnly = buildFamilyUpdateRequest({
      descriptor: invariant,
      effective: effectiveItem({ key: 'auth.realm-policy', value: { admin: {} } }),
      value: { admin: {} },
      reason: 'try invariant edit',
    })
    expect(readOnly.payload).toBeNull()
    expect(readOnly.errors.length).toBeGreaterThan(0)

    const dedicated = descriptor({ key: 'auth.client-policy' })
    const clientPolicy = buildFamilyUpdateRequest({
      descriptor: dedicated,
      effective: effectiveItem({ key: 'auth.client-policy', value: { status: true } }),
      value: { status: false },
      reason: 'try client policy edit',
    })
    expect(clientPolicy.payload).toBeNull()
  })
})

describe('历史 / diff / 回滚', () => {
  it('computeRevisionDiff 与 normalizeRevisionDiff', () => {
    expect(computeRevisionDiff({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 })).toEqual({
      changedFields: ['b'],
      addedFields: ['c'],
      removedFields: [],
    })
    expect(computeRevisionDiff({ a: 1 }, { b: 1 })).toEqual({
      changedFields: [],
      addedFields: ['b'],
      removedFields: ['a'],
    })
    expect(computeRevisionDiff(1, 2)).toEqual({
      changedFields: ['$'],
      addedFields: [],
      removedFields: [],
    })
    expect(computeRevisionDiff({ a: 1 }, { a: 1 })).toEqual({
      changedFields: [],
      addedFields: [],
      removedFields: [],
    })

    expect(
      normalizeRevisionDiff(
        { changedFields: ['x'], addedFields: [], removedFields: ['y'] },
        { a: 1 },
        { a: 1 },
      ),
    ).toEqual({ changedFields: ['x'], addedFields: [], removedFields: ['y'] })
    expect(normalizeRevisionDiff(null, { a: 1 }, { a: 2 })).toEqual({
      changedFields: ['a'],
      addedFields: [],
      removedFields: [],
    })
  })

  it('buildPolicyCenterRevisionQuery：trim / 省略空值 / 时间转 ISO / 分页兜底', () => {
    const from = Date.UTC(2026, 11, 1, 0, 0, 0)
    const to = Date.UTC(2026, 11, 16, 0, 0, 0)
    const query = buildPolicyCenterRevisionQuery({
      policyKey: '  app.auth.qr  ',
      scopeKey: '   ',
      kind: ' mode ',
      actorId: ' u-1 ',
      from,
      to: '2026-12-16T00:00:00.000Z',
      page: 2,
      pageSize: 30,
    })
    expect(query).toEqual({
      policyKey: 'app.auth.qr',
      kind: 'mode',
      actorId: 'u-1',
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      page: 2,
      pageSize: 30,
    })

    expect(buildPolicyCenterRevisionQuery({ page: 0, pageSize: -5 })).toEqual({
      page: 1,
      pageSize: 50,
    })
  })

  it('匹配 revision 作用域当前版本；模式取最近一次 mode revision 版本', () => {
    const items = [
      effectiveItem({ key: 'app.auth.qr', scope: {}, version: 4 }),
      effectiveItem({
        key: 'auth.client-policy',
        scope: { realm: 'admin', clientType: 'admin-web' },
        source: 'client-policy',
        version: 7,
      }),
    ]

    expect(resolveCurrentVersionForRevision({ policyKey: 'app.auth.qr', scope: {} }, items)).toBe(4)
    // scope 键顺序无关（canonical scope key 排序）
    expect(
      resolveCurrentVersionForRevision(
        {
          policyKey: 'auth.client-policy',
          scope: { clientType: 'admin-web', realm: 'admin' },
        },
        items,
      ),
    ).toBe(7)
    expect(
      resolveCurrentVersionForRevision(
        { policyKey: 'app.auth.qr', scope: { realm: 'app' } },
        items,
      ),
    ).toBeNull()

    expect(resolveLatestModeRevisionVersion([])).toBe(0)
    expect(
      resolveLatestModeRevisionVersion([
        {
          id: 'r2',
          kind: 'mode',
          policyKey: 'app.auth.qr',
          scope: {},
          before: {},
          after: {},
          actorId: null,
          actorName: null,
          reason: 'reason',
          mode: 'observe',
          effectiveAt: '2026-12-16T00:00:00.000Z',
          expiresAt: null,
          version: 5,
          createdAt: '2026-12-16T00:00:00.000Z',
          diff: { changedFields: [], addedFields: [], removedFields: [] },
        },
      ]),
    ).toBe(5)
  })

  it('buildPolicyCenterRollbackRequest 校验 target / 版本 / reason / revisionId', () => {
    const defaultTarget = buildPolicyCenterRollbackRequest('rev-1', {
      target: undefined,
      expectedVersion: 2,
      reason: '  rollback it  ',
    })
    expect(defaultTarget.errors).toEqual([])
    expect(defaultTarget.payload).toEqual({
      revisionId: 'rev-1',
      target: 'before',
      expectedVersion: 2,
      reason: 'rollback it',
    })

    const after = buildPolicyCenterRollbackRequest('rev-1', {
      target: 'after',
      expectedVersion: 0,
      reason: 'reapply change',
    })
    expect(after.payload?.target).toBe('after')

    expect(
      buildPolicyCenterRollbackRequest('rev-1', {
        target: 'bad',
        expectedVersion: 1,
        reason: 'rollback it',
      }).payload,
    ).toBeNull()
    expect(
      buildPolicyCenterRollbackRequest('', {
        target: 'before',
        expectedVersion: 1,
        reason: 'rollback it',
      }).payload,
    ).toBeNull()
    expect(
      buildPolicyCenterRollbackRequest('rev-1', {
        target: 'before',
        expectedVersion: -1,
        reason: 'rollback it',
      }).payload,
    ).toBeNull()
    expect(
      buildPolicyCenterRollbackRequest('rev-1', {
        target: 'before',
        expectedVersion: 1,
        reason: 'no',
      }).payload,
    ).toBeNull()
  })
})

describe('模式（observe / enforce）', () => {
  const now = new Date('2026-12-16T00:00:00.000Z')

  it('buildModeRows 仅包含允许 observe 的策略族，client-policy 按作用域展开', () => {
    const invariant = descriptor({
      key: 'auth.realm-policy',
      boundaryClass: 'invariant',
      editable: false,
      observeAllowed: false,
    })
    const qr = descriptor({ key: 'app.auth.qr', observeAllowed: true })
    const clientPolicy = descriptor({
      key: 'auth.client-policy',
      observeAllowed: true,
      schema: { kind: 'client-policy', fields: ['status'] },
      valueType: 'object',
    })
    const extra = descriptor({ key: 'auth.observation.thresholds', observeAllowed: true })

    const rows = buildModeRows(
      [invariant, qr, clientPolicy, extra],
      [
        effectiveItem({ key: 'auth.realm-policy', value: {} }),
        effectiveItem({ key: 'app.auth.qr', value: 0 }),
        effectiveItem({
          key: 'auth.client-policy',
          scope: { realm: 'admin', clientType: 'admin-web' },
          source: 'client-policy',
          value: { status: true },
        }),
        effectiveItem({
          key: 'auth.client-policy',
          scope: { realm: 'app', clientType: 'miniapp' },
          source: 'client-policy',
          value: { status: false },
        }),
      ],
    )

    expect(rows.map((row) => row.key)).not.toContain('auth.realm-policy')
    expect(rows.filter((row) => row.key === 'auth.client-policy')).toHaveLength(2)
    expect(rows.find((row) => row.key === 'auth.observation.thresholds')?.effective).toBeNull()
  })

  it('observe 必须提供未来 expiresAt；enforce 强制清空 expiresAt', () => {
    const observe = buildModeUpdateRequest(
      {
        policyKey: 'app.auth.qr',
        scope: {},
        mode: 'observe',
        expiresAt: '2026-12-17T00:00:00.000Z',
        expectedVersion: 2,
        reason: '  observe qr  ',
      },
      undefined,
      now,
    )
    expect(observe.errors).toEqual([])
    expect(observe.payload).toEqual({
      policyKey: 'app.auth.qr',
      scope: {},
      mode: 'observe',
      expiresAt: '2026-12-17T00:00:00.000Z',
      expectedVersion: 2,
      reason: 'observe qr',
    })

    const enforce = buildModeUpdateRequest(
      {
        policyKey: 'app.auth.qr',
        scope: {},
        mode: 'enforce',
        expiresAt: '2026-12-17T00:00:00.000Z',
        expectedVersion: 2,
        reason: 'enforce qr',
      },
      undefined,
      now,
    )
    expect(enforce.errors).toEqual([])
    expect(enforce.payload?.expiresAt).toBeNull()

    const missingExpiry = buildModeUpdateRequest(
      {
        policyKey: 'app.auth.qr',
        mode: 'observe',
        expiresAt: null,
        expectedVersion: 0,
        reason: 'observe qr',
      },
      undefined,
      now,
    )
    expect(missingExpiry.payload).toBeNull()

    const invalidExpiry = buildModeUpdateRequest(
      {
        policyKey: 'app.auth.qr',
        mode: 'observe',
        expiresAt: 'not-a-date',
        expectedVersion: 0,
        reason: 'observe qr',
      },
      undefined,
      now,
    )
    expect(invalidExpiry.payload).toBeNull()

    const pastExpiry = buildModeUpdateRequest(
      {
        policyKey: 'app.auth.qr',
        mode: 'observe',
        expiresAt: '2026-12-15T23:59:59.000Z',
        expectedVersion: 0,
        reason: 'observe qr',
      },
      undefined,
      now,
    )
    expect(pastExpiry.payload).toBeNull()
  })

  it('scope 校验：client-policy 需合法 realm+clientType；其余族必须为空', () => {
    const clientPolicy = buildModeUpdateRequest(
      {
        policyKey: 'auth.client-policy',
        scope: { realm: 'admin', clientType: 'admin-web', extra: true },
        mode: 'observe',
        expiresAt: '2026-12-17T00:00:00.000Z',
        expectedVersion: 0,
        reason: 'observe client policy',
      },
      undefined,
      now,
    )
    expect(clientPolicy.payload).toMatchObject({
      policyKey: 'auth.client-policy',
      scope: { realm: 'admin', clientType: 'admin-web' },
    })

    expect(
      buildModeUpdateRequest(
        {
          policyKey: 'auth.client-policy',
          scope: {},
          mode: 'enforce',
          expectedVersion: 0,
          reason: 'enforce client policy',
        },
        undefined,
        now,
      ).payload,
    ).toBeNull()

    expect(
      buildModeUpdateRequest(
        {
          policyKey: 'app.auth.qr',
          scope: { realm: 'admin' },
          mode: 'enforce',
          expectedVersion: 0,
          reason: 'enforce qr',
        },
        undefined,
        now,
      ).payload,
    ).toBeNull()
  })

  it('非法 mode / 版本 / reason / 空 policyKey 被拒', () => {
    expect(
      buildModeUpdateRequest(
        {
          policyKey: '',
          scope: {},
          mode: 'enforce',
          expectedVersion: 0,
          reason: 'valid reason',
        },
        undefined,
        now,
      ).payload,
    ).toBeNull()
    expect(
      buildModeUpdateRequest(
        {
          policyKey: 'app.auth.qr',
          scope: {},
          mode: 'bad',
          expectedVersion: 0,
          reason: 'valid reason',
        },
        undefined,
        now,
      ).payload,
    ).toBeNull()
    expect(
      buildModeUpdateRequest(
        {
          policyKey: 'app.auth.qr',
          scope: {},
          mode: 'enforce',
          expectedVersion: -1,
          reason: 'valid reason',
        },
        undefined,
        now,
      ).payload,
    ).toBeNull()
    expect(
      buildModeUpdateRequest(
        {
          policyKey: 'app.auth.qr',
          scope: {},
          mode: 'enforce',
          expectedVersion: 0,
          reason: 'no',
        },
        undefined,
        now,
      ).payload,
    ).toBeNull()
  })
})

describe('仿真 / 干跑请求与结果过滤', () => {
  it('空表单只发送 matrix / capabilities；非空段按数组校验', () => {
    const empty = createEmptyPolicySimulateFormState()
    const emptyPayload = buildPolicyCenterSimulateRequest(empty)
    expect(emptyPayload.errors).toEqual([])
    expect(emptyPayload.payload).toEqual({ matrix: true, capabilities: false })
    expect(Object.keys(emptyPayload.payload ?? {})).toEqual(['matrix', 'capabilities'])

    const state = createEmptyPolicySimulateFormState()
    state.matrix = false
    state.capabilities = true
    state.sections.appSettings = '[{"key":"app.auth.qr","value":1}]'
    state.sections.loginEntries = '[{"realm":"admin","clientType":"admin-web","channel":"opaque"}]'
    const built = buildPolicyCenterSimulateRequest(state)
    expect(built.errors).toEqual([])
    expect(built.payload).toEqual({
      matrix: false,
      capabilities: true,
      appSettings: [{ key: 'app.auth.qr', value: 1 }],
      loginEntries: [{ realm: 'admin', clientType: 'admin-web', channel: 'opaque' }],
    })
  })

  it('非法 JSON 与非数组段在前端拦截', () => {
    const badJson = createEmptyPolicySimulateFormState()
    badJson.sections.appSettings = '{bad'
    const invalid = buildPolicyCenterSimulateRequest(badJson)
    expect(invalid.payload).toBeNull()
    expect(invalid.errors[0]).toBeTruthy()

    const nonArray = createEmptyPolicySimulateFormState()
    nonArray.sections.clientPolicies = '{"realm":"admin"}'
    const shaped = buildPolicyCenterSimulateRequest(nonArray)
    expect(shaped.payload).toBeNull()
    expect(shaped.errors[0]).toBeTruthy()
  })

  it('filterSimulateSamples 支持只看有变化的样本', () => {
    const samples = [
      { id: 'a', changed: true },
      { id: 'b', changed: false },
    ]
    expect(filterSimulateSamples(samples, false)).toEqual(samples)
    expect(filterSimulateSamples(samples, true)).toEqual([{ id: 'a', changed: true }])
  })

  it('仿真摘要卡片映射结果与标签顺序', () => {
    expect(buildSimulationSummaryCards(null)).toEqual([])
    const cards = buildSimulationSummaryCards({
      total: 12,
      changed: 3,
      allowedBefore: 8,
      allowedAfter: 6,
      deniedDelta: 2,
    })
    expect(cards.map((card) => card.key)).toEqual([
      'total',
      'changed',
      'allowedBefore',
      'allowedAfter',
      'deniedDelta',
    ])
    expect(cards.map((card) => card.value)).toEqual([12, 3, 8, 6, 2])
    expect(cards.every((card) => card.label.length > 0)).toBe(true)
  })
})

describe('规范化 / 格式化工具', () => {
  it('stableStringify / canonicalScopeKey 对键顺序不敏感', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(
      stableStringify({ a: [2, { c: 2, d: 1 }], b: 1 }),
    )
    expect(canonicalScopeKey({ realm: 'admin', clientType: 'admin-web' })).toBe(
      canonicalScopeKey({ clientType: 'admin-web', realm: 'admin' }),
    )
    expect(canonicalScopeKey(undefined)).toBe('{}')
  })

  it('scope / 时间戳 / ISO 转换', () => {
    expect(formatScope({}, (key) => key)).toBe('scopeGlobal')
    expect(formatScope({ realm: 'admin', clientType: 'admin-web' }, (key) => key)).toBe(
      'clientType=admin-web, realm=admin',
    )

    const ts = Date.UTC(2026, 11, 16, 8, 30, 0)
    expect(timestampToIso(ts)).toBe('2026-12-16T08:30:00.000Z')
    expect(isoToTimestamp('2026-12-16T08:30:00.000Z')).toBe(ts)
    expect(timestampToIso(null)).toBeNull()
    expect(isoToTimestamp('bad')).toBeNull()
  })
})
