import type { DataTableColumns } from 'naive-ui'
import type { PolicyCatalogGroupBy, PolicyCatalogRow } from '../policy-center'
import type { PolicyCenterDescriptor, PolicyCenterEffectiveItem } from '@/api/system/policy-center'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import PolicyCatalogGroups from '../PolicyCatalogGroups/index.vue'

function descriptor(overrides: Partial<PolicyCenterDescriptor> = {}): PolicyCenterDescriptor {
  return {
    key: 'auth.realm-policy',
    group: 'admission',
    boundaryClass: 'invariant',
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: { kind: 'matrix' },
    constraints: {},
    defaultValue: {},
    priority: ['contract'],
    owner: 'auth-backend-owner',
    consumers: ['AuthService'],
    editable: false,
    source: 'contract',
    observeAllowed: false,
    observeStrategy: 'enforce-only',
    description: 'test descriptor',
    ...overrides,
  }
}

function effectiveItem(
  overrides: Partial<PolicyCenterEffectiveItem> = {},
): PolicyCenterEffectiveItem {
  return {
    key: 'auth.realm-policy',
    scope: {},
    value: { admin: {} },
    source: 'contract',
    version: 1,
    readFailed: false,
    updatedAt: '2026-12-16T00:00:00.000Z',
    valueHash: 'hash-1',
    mode: 'enforce',
    configuredMode: 'enforce',
    modeExpiresAt: null,
    modeExpired: false,
    note: null,
    ...overrides,
  }
}

function catalogRow(
  desc: PolicyCenterDescriptor,
  effective: PolicyCenterEffectiveItem | null,
  scopeKey = '{}',
): PolicyCatalogRow {
  const readOnlyReason = desc.editable ? null : 'invariant'
  return {
    key: desc.key,
    scope: effective?.scope ?? {},
    scopeKey,
    descriptor: desc,
    effective,
    readOnlyReason,
    writable: readOnlyReason === null,
  }
}

const guardOrder = descriptor({ key: 'auth.guard-order', description: 'guard order' })
const kernelOwnership = descriptor({
  key: 'auth.kernel-error-ownership',
  description: 'kernel error ownership',
})
const realmPolicy = descriptor({ key: 'auth.realm-policy', description: 'realm policy' })
const qrDescriptor = descriptor({
  key: 'app.auth.qr',
  group: 'auth-channel',
  boundaryClass: 'bounded-tunable',
  valueType: 'number',
  schema: { kind: 'number', integer: true },
  defaultValue: 0,
  editable: true,
  observeAllowed: true,
  observeStrategy: 'preview',
  description: 'qr toggle',
})

function fullGroups(groupBy: PolicyCatalogGroupBy = 'boundary') {
  const rows = [
    catalogRow(
      guardOrder,
      effectiveItem({ key: 'auth.guard-order', value: ['old-guard-order'], source: 'contract' }),
    ),
    catalogRow(
      kernelOwnership,
      effectiveItem({
        key: 'auth.kernel-error-ownership',
        value: ['old-ownership'],
        source: 'contract',
      }),
    ),
    catalogRow(
      realmPolicy,
      effectiveItem({ key: 'auth.realm-policy', value: { admin: {} }, source: 'contract' }),
    ),
    catalogRow(
      qrDescriptor,
      effectiveItem({
        key: 'app.auth.qr',
        scope: {},
        value: 0,
        source: 'default',
        version: 0,
        valueHash: 'hash-qr',
      }),
    ),
  ]

  if (groupBy === 'source') {
    return [
      { key: 'contract', rows: rows.slice(0, 3) },
      { key: 'default', rows: rows.slice(3) },
    ]
  }
  return [
    { key: 'invariant', rows: rows.slice(0, 3) },
    { key: 'bounded-tunable', rows: rows.slice(3) },
  ]
}

const columns: DataTableColumns<PolicyCatalogRow> = [
  {
    title: '策略族',
    key: 'key',
    render: (row) => `${row.key}:${row.scopeKey}`,
  },
  {
    title: '有效值',
    key: 'value',
    render: (row) =>
      row.effective
        ? `${JSON.stringify(row.effective.value)} v${row.effective.version} ${row.effective.mode}`
        : '-',
  },
]

function rowKey(row: PolicyCatalogRow): string {
  return `${row.key}:${row.scopeKey}`
}

function groupTitle(group: { key: string; rows: readonly PolicyCatalogRow[] }): string {
  return `${group.key} (${group.rows.length})`
}

function flushUi(): Promise<void> {
  return new Promise((resolve) => {
    void nextTick().then(() => setTimeout(resolve, 20))
  })
}

function groupElement(container: HTMLElement, label: string): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('.n-collapse-item')].find((element) =>
    element.querySelector('.n-collapse-item__header-main')?.textContent?.includes(label),
  )
}

function groupRowsText(container: HTMLElement, label: string): string[] {
  const element = groupElement(container, label)
  if (!element) return []
  return [...element.querySelectorAll('tbody tr')].map(
    (row) => row.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  )
}

describe('policyCatalogGroups（Naive UI 折叠分组表格）', () => {
  let container: HTMLElement
  let app: ReturnType<typeof createApp> | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
  })

  afterEach(() => {
    app?.unmount()
    app = null
    container.remove()
  })

  function mountGroups(initialGroups = fullGroups()) {
    const state = reactive({
      groups: initialGroups,
      columns,
      rowKey,
      groupTitle,
      groupBy: 'boundary' as PolicyCatalogGroupBy,
      locale: 'zh-CN',
      canUpdate: false,
      catalogHash: 'catalog-hash-1',
      expandedNames: initialGroups.map((group) => group.key),
    })

    const Root = defineComponent({
      setup() {
        return () =>
          h(PolicyCatalogGroups, {
            groups: state.groups,
            columns: state.columns,
            rowKey: state.rowKey,
            groupTitle: state.groupTitle,
            groupBy: state.groupBy,
            locale: state.locale,
            canUpdate: state.canUpdate,
            catalogHash: state.catalogHash,
            expandedNames: state.expandedNames,
            'onUpdate:expandedNames': (names: string[]) => {
              state.expandedNames = names
            },
          })
      },
    })

    app = createApp(Root)
    app.mount(container)
    return state
  }

  it('筛选后分组标题与表格行同时更新（旧行不得残留）', async () => {
    const state = mountGroups()
    await flushUi()

    expect(groupRowsText(container, 'invariant (3)')).toHaveLength(3)
    expect(groupRowsText(container, 'invariant (3)')[0]).toContain('auth.guard-order')

    const scopedRow = catalogRow(
      realmPolicy,
      effectiveItem({
        key: 'auth.realm-policy',
        scope: { realm: 'admin', clientType: 'admin-web' },
        value: { admin: { bounded: true } },
      }),
      '{"clientType":"admin-web","realm":"admin"}',
    )
    state.groups = [{ key: 'invariant', rows: [scopedRow] }]
    await flushUi()

    const rows = groupRowsText(container, 'invariant (1)')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('auth.realm-policy')
    expect(rows[0]).toContain('bounded')
    expect(rows[0]).not.toContain('auth.guard-order')
    expect(groupElement(container, 'bounded-tunable')).toBeUndefined()
  })

  it('重置筛选恢复完整分组，且再次筛选仍生效', async () => {
    const state = mountGroups()
    await flushUi()

    const scopedRow = catalogRow(
      realmPolicy,
      effectiveItem({
        key: 'auth.realm-policy',
        scope: { realm: 'admin', clientType: 'admin-web' },
      }),
      '{"clientType":"admin-web","realm":"admin"}',
    )
    state.groups = [{ key: 'invariant', rows: [scopedRow] }]
    await flushUi()
    expect(groupRowsText(container, 'invariant (1)')).toHaveLength(1)

    state.groups = fullGroups()
    await flushUi()
    expect(groupRowsText(container, 'invariant (3)')).toHaveLength(3)
    expect(groupRowsText(container, 'bounded-tunable (1)')).toHaveLength(1)

    state.groups = [{ key: 'invariant', rows: [scopedRow] }]
    await flushUi()
    expect(groupRowsText(container, 'invariant (1)')).toHaveLength(1)
  })

  it('groupBy 从 boundary 切到 source 时重新分组并刷新行', async () => {
    const state = mountGroups()
    await flushUi()

    state.groupBy = 'source'
    state.groups = fullGroups('source')
    state.expandedNames = state.groups.map((group) => group.key)
    await flushUi()

    expect(groupElement(container, 'invariant (3)')).toBeUndefined()
    expect(groupElement(container, 'contract (3)')).toBeDefined()
    expect(groupRowsText(container, 'contract (3)')).toHaveLength(3)
    expect(groupRowsText(container, 'default (1)')[0]).toContain('app.auth.qr')
  })

  it('有效值 / 版本 / 模式更新后即使分组 key 不变，表格单元格也刷新', async () => {
    const state = mountGroups()
    await flushUi()

    expect(groupRowsText(container, 'invariant (3)').join(' ')).toContain('{"admin":{}} v1 enforce')

    const updatedRealmRow = catalogRow(
      realmPolicy,
      effectiveItem({
        key: 'auth.realm-policy',
        value: { admin: { requireMfa: true } },
        version: 2,
        mode: 'observe',
        configuredMode: 'observe',
        modeExpiresAt: '2026-12-17T00:00:00.000Z',
        valueHash: 'hash-2',
        updatedAt: '2026-12-16T01:00:00.000Z',
      }),
    )
    state.groups = [
      {
        key: 'invariant',
        rows: [
          catalogRow(
            guardOrder,
            effectiveItem({
              key: 'auth.guard-order',
              value: ['old-guard-order'],
              source: 'contract',
            }),
          ),
          catalogRow(
            kernelOwnership,
            effectiveItem({
              key: 'auth.kernel-error-ownership',
              value: ['old-ownership'],
              source: 'contract',
            }),
          ),
          updatedRealmRow,
        ],
      },
      fullGroups()[1]!,
    ]
    await flushUi()

    const rows = groupRowsText(container, 'invariant (3)')
    expect(rows).toHaveLength(3)
    expect(rows.join(' ')).toContain('"requireMfa":true')
    expect(rows.join(' ')).toContain('v2 observe')
    expect(rows.join(' ')).not.toContain('{"admin":{}} v1 enforce')
  })

  it('空分组与恢复都有正确渲染', async () => {
    const state = mountGroups()
    await flushUi()
    expect(container.querySelectorAll('.n-collapse-item')).toHaveLength(2)

    state.groups = []
    await flushUi()
    expect(container.querySelectorAll('.n-collapse-item')).toHaveLength(0)
    expect(container.querySelectorAll('tbody tr')).toHaveLength(0)

    state.groups = fullGroups()
    state.expandedNames = state.groups.map((group) => group.key)
    await flushUi()
    expect(container.querySelectorAll('.n-collapse-item')).toHaveLength(2)
    expect(groupRowsText(container, 'invariant (3)')).toHaveLength(3)
  })

  it('同一行数据改变 scope 时 key 稳定签名失效并刷新作用域文本', async () => {
    const state = mountGroups()
    await flushUi()
    const scopeKey = '{"clientType":"admin-web","realm":"admin"}'

    state.groups = [
      {
        key: 'invariant',
        rows: [
          catalogRow(
            realmPolicy,
            effectiveItem({
              key: 'auth.realm-policy',
              scope: { realm: 'admin', clientType: 'admin-web' },
              value: { admin: { scoped: true } },
            }),
            scopeKey,
          ),
        ],
      },
    ]
    await flushUi()

    const rows = groupRowsText(container, 'invariant (1)')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain(`auth.realm-policy:${scopeKey}`)
    expect(rows[0]).toContain('scoped')
  })
})
