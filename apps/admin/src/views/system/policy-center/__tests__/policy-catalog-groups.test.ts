import type { DataTableColumns } from 'naive-ui'
import type { PolicyCatalogGroupBy, PolicyCatalogRow } from '../policy-center'
import type { PolicyCenterDescriptor, PolicyCenterEffectiveItem } from '@/api/system/policy-center'
import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h, reactive } from 'vue'
import PolicyCatalogGroups from '../PolicyCatalogGroups/index.vue'

/**
 * 该文件只由 browser project 收集（`vitest.config.ts` 的 `BROWSER_TEST_FILES`）：
 * 真实 Chromium + 真实 ResizeObserver / CSS 布局，不再 stub ResizeObserver。
 */

function descriptor(overrides: Partial<PolicyCenterDescriptor> = {}): PolicyCenterDescriptor {
  return {
    key: 'auth.execution-matrix',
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
    key: 'auth.execution-matrix',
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
const matrixPolicy = descriptor({
  key: 'auth.execution-matrix',
  description: 'execution matrix policy',
})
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
      matrixPolicy,
      effectiveItem({ key: 'auth.execution-matrix', value: { admin: {} }, source: 'contract' }),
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

/** 沿祖先链找到真正可横向滚动的容器（jsdom 的 scrollWidth/clientWidth 恒为 0，找不到）。 */
function horizontalScrollAncestor(element: HTMLElement): HTMLElement | null {
  let current = element.parentElement
  while (current) {
    const { overflowX } = getComputedStyle(current)
    if (
      (overflowX === 'auto' || overflowX === 'scroll') &&
      current.scrollWidth > current.clientWidth
    ) {
      return current
    }
    current = current.parentElement
  }
  return null
}

async function mountGroups(initialGroups = fullGroups()) {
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

  const view = await render(Root, {
    // Vue Test Utils 默认把 <Transition> 替换成 transition-stub（折叠动画与内容去留都失真）；
    // 这里要用真实的折叠过渡与布局。
    global: {
      stubs: {
        transition: false,
        'transition-group': false,
      },
    },
  })
  return { state, view, container: view.container }
}

describe('policyCatalogGroups（Naive UI 折叠分组表格 · 真实 Chromium）', () => {
  it('筛选后分组标题与表格行同时更新（旧行不得残留）', async () => {
    const { state, view, container } = await mountGroups()

    await expect.element(view.getByText('auth.guard-order:{}', { exact: true })).toBeVisible()
    await expect.poll(() => groupRowsText(container, 'invariant (3)')).toHaveLength(3)
    expect(groupRowsText(container, 'invariant (3)')[0]).toContain('auth.guard-order')

    const scopedRow = catalogRow(
      matrixPolicy,
      effectiveItem({
        key: 'auth.execution-matrix',
        scope: { clientType: 'admin-web' },
        value: { admin: { bounded: true } },
      }),
      '{"clientType":"admin-web"}',
    )
    state.groups = [{ key: 'invariant', rows: [scopedRow] }]
    await expect.poll(() => groupRowsText(container, 'invariant (1)')).toHaveLength(1)
    await expect
      .element(view.getByText('auth.execution-matrix:{"clientType":"admin-web"}', { exact: true }))
      .toBeVisible()

    const rows = groupRowsText(container, 'invariant (1)')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('auth.execution-matrix')
    expect(rows[0]).toContain('bounded')
    expect(rows[0]).not.toContain('auth.guard-order')
    expect(groupElement(container, 'bounded-tunable')).toBeUndefined()
  })

  it('重置筛选恢复完整分组，且再次筛选仍生效', async () => {
    const { state, view, container } = await mountGroups()
    await expect.element(view.getByText('auth.guard-order:{}', { exact: true })).toBeVisible()

    const scopedRow = catalogRow(
      matrixPolicy,
      effectiveItem({
        key: 'auth.execution-matrix',
        scope: { clientType: 'admin-web' },
      }),
      '{"clientType":"admin-web"}',
    )
    state.groups = [{ key: 'invariant', rows: [scopedRow] }]
    await expect.poll(() => groupRowsText(container, 'invariant (1)')).toHaveLength(1)

    state.groups = fullGroups()
    await expect.poll(() => groupRowsText(container, 'invariant (3)')).toHaveLength(3)
    await expect.poll(() => groupRowsText(container, 'bounded-tunable (1)')).toHaveLength(1)

    state.groups = [{ key: 'invariant', rows: [scopedRow] }]
    await expect.poll(() => groupRowsText(container, 'invariant (1)')).toHaveLength(1)
  })

  it('groupBy 从 boundary 切到 source 时重新分组并刷新行', async () => {
    const { state, view, container } = await mountGroups()
    await expect.element(view.getByText('auth.guard-order:{}', { exact: true })).toBeVisible()

    state.groupBy = 'source'
    state.groups = fullGroups('source')
    state.expandedNames = state.groups.map((group) => group.key)
    await expect.poll(() => groupRowsText(container, 'contract (3)')).toHaveLength(3)
    await expect.element(view.getByText('app.auth.qr:{}', { exact: true })).toBeVisible()

    expect(groupElement(container, 'invariant (3)')).toBeUndefined()
    expect(groupElement(container, 'contract (3)')).toBeDefined()
    expect(groupRowsText(container, 'contract (3)')).toHaveLength(3)
    expect(groupRowsText(container, 'default (1)')[0]).toContain('app.auth.qr')
  })

  it('有效值 / 版本 / 模式更新后即使分组 key 不变，表格单元格也刷新', async () => {
    const { state, view, container } = await mountGroups()
    await expect.element(view.getByText('{"admin":{}} v1 enforce', { exact: true })).toBeVisible()

    const updatedMatrixRow = catalogRow(
      matrixPolicy,
      effectiveItem({
        key: 'auth.execution-matrix',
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
          updatedMatrixRow,
        ],
      },
      fullGroups()[1]!,
    ]
    await expect
      .poll(() => groupRowsText(container, 'invariant (3)').join(' '))
      .toContain('"requireMfa":true')
    await expect
      .element(view.getByText('{"admin":{"requireMfa":true}} v2 observe', { exact: true }))
      .toBeVisible()

    const rows = groupRowsText(container, 'invariant (3)')
    expect(rows).toHaveLength(3)
    expect(rows.join(' ')).toContain('"requireMfa":true')
    expect(rows.join(' ')).toContain('v2 observe')
    expect(rows.join(' ')).not.toContain('{"admin":{}} v1 enforce')
  })

  it('空分组与恢复都有正确渲染', async () => {
    const { state, view, container } = await mountGroups()
    await expect.element(view.getByText('auth.guard-order:{}', { exact: true })).toBeVisible()
    expect(container.querySelectorAll('.n-collapse-item')).toHaveLength(2)

    state.groups = []
    await expect.poll(() => container.querySelectorAll('.n-collapse-item').length).toBe(0)
    expect(container.querySelectorAll('tbody tr')).toHaveLength(0)

    state.groups = fullGroups()
    state.expandedNames = state.groups.map((group) => group.key)
    await expect.poll(() => groupRowsText(container, 'invariant (3)')).toHaveLength(3)
    await expect.element(view.getByText('auth.guard-order:{}', { exact: true })).toBeVisible()
    expect(container.querySelectorAll('.n-collapse-item')).toHaveLength(2)
  })

  it('同一行数据改变 scope 时 key 稳定签名失效并刷新作用域文本', async () => {
    const { state, view, container } = await mountGroups()
    await expect.element(view.getByText('auth.guard-order:{}', { exact: true })).toBeVisible()
    const scopeKey = '{"clientType":"admin-web"}'

    state.groups = [
      {
        key: 'invariant',
        rows: [
          catalogRow(
            matrixPolicy,
            effectiveItem({
              key: 'auth.execution-matrix',
              scope: { clientType: 'admin-web' },
              value: { admin: { scoped: true } },
            }),
            scopeKey,
          ),
        ],
      },
    ]
    const rowText = `auth.execution-matrix:${scopeKey}`
    await expect.element(view.getByText(rowText, { exact: true })).toBeVisible()

    const rows = groupRowsText(container, 'invariant (1)')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain(rowText)
    expect(rows[0]).toContain('scoped')
  })

  it('真实点击分组标题可折叠并再次展开表格（v-model 与渲染同步）', async () => {
    const { state, view } = await mountGroups()
    const row = view.getByText('auth.guard-order:{}', { exact: true })
    await expect.element(row).toBeVisible()

    await view.getByText('invariant (3)', { exact: true }).click()
    expect(state.expandedNames).toEqual(['bounded-tunable'])
    await expect.element(row).not.toBeInTheDocument()

    await view.getByText('invariant (3)', { exact: true }).click()
    await expect.element(row).toBeVisible()
    expect(state.expandedNames).toHaveLength(2)
    expect(state.expandedNames).toEqual(expect.arrayContaining(['invariant', 'bounded-tunable']))
  })

  it('真实布局：折叠面板内表格行有非零尺寸，宽表可在滚动容器内横向滚动', async () => {
    const { view, container } = await mountGroups()
    const cellLocator = view.getByText('auth.guard-order:{}', { exact: true })
    await expect.element(cellLocator).toBeVisible()

    const cell = cellLocator.element() as HTMLElement
    const cellRect = cell.getBoundingClientRect()
    expect(cellRect.width).toBeGreaterThan(0)
    expect(cellRect.height).toBeGreaterThan(0)

    const table = cell.closest('table')
    expect(table).not.toBeNull()
    const viewportWidth = container.getBoundingClientRect().width
    expect(viewportWidth).toBeGreaterThan(0)
    expect(table!.getBoundingClientRect().width).toBeGreaterThan(viewportWidth)

    const scroller = horizontalScrollAncestor(cell)
    expect(scroller).not.toBeNull()
    expect(scroller!.scrollWidth).toBeGreaterThan(scroller!.clientWidth)
  })
})
