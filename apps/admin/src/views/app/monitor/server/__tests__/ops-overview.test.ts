import type { App } from 'vue'
import type { MonitorOpsMetricRow, MonitorOpsOverview } from '@/api/app/monitor/ops'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { AppI18n, installI18n } from '@/locales/index'
import OpsOverview from '../src/OpsOverview/index.vue'
import {
  MONITOR_OPS_QUICK_LINKS,
  OPS_OVERVIEW_SIGNAL_TEXT_KEYS,
  OPS_OVERVIEW_TEXTS,
} from '../src/OpsOverview/messages'
import {
  aggregateMonitorOpsSignal,
  buildMonitorOpsDetailRows,
  buildMonitorOpsSignalSummaries,
  formatMonitorOpsBytes,
  formatMonitorOpsCount,
  formatMonitorOpsDuration,
  formatMonitorOpsHeartbeat,
  formatMonitorOpsLabels,
  formatMonitorOpsLatency,
  formatMonitorOpsLoad,
  formatMonitorOpsTimestamp,
  hasMonitorOpsSignalRows,
  MONITOR_OPS_DETAIL_ROW_LIMIT,
  MONITOR_OPS_POLL_INTERVAL_MS,
  MONITOR_OPS_SIGNAL_AGGREGATION,
} from '../src/OpsOverview/ops-overview'

/**
 * 最小只读运维总览（admin 侧）：
 * - 纯逻辑单测：聚合方式 / 明细截断 / 格式化 / i18n fallback 完整性。
 * - 组件挂载测试（真实 SFC + 真实 Naive UI + i18n）：加载 / 成功 / 错误 / 空态 / 无写按钮 /
 *   不渲染敏感字段 / 20s 轮询 / 隐藏停表 / 卸载清理。
 * 只 mock 外部 I/O：`monitorOpsOverviewAPI`（GET 包装）与 `vue-router` 的 RouterLink。
 */

const mocks = vi.hoisted(() => ({
  overview: vi.fn(),
}))

vi.mock('@/api/app/monitor/ops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/app/monitor/ops')>()
  return {
    ...actual,
    monitorOpsOverviewAPI: () => mocks.overview(),
  }
})

vi.mock('vue-router', async () => {
  const { defineComponent: define, h: createElement } = await import('vue')
  return {
    RouterLink: define({
      name: 'RouterLink',
      props: { to: { type: String, required: true } },
      setup(props, { slots }) {
        return () =>
          createElement('a', { href: props.to, 'data-testid': 'ops-quick-link' }, slots.default?.())
      },
    }),
  }
})

function metricRow(labels: Record<string, string>, value: number): MonitorOpsMetricRow {
  return { labels, value }
}

function emptySignals(): MonitorOpsOverview['signals'] {
  return {
    signRequests: [],
    signResponses: [],
    sessionKeyEvents: [],
    loginAttempts: [],
    mfaVerify: [],
    securityErrors: [],
    sessionsActive: [],
    eventBusUp: [],
    cleanupConsecutiveFailures: [],
    workerHeartbeat: [],
  }
}

function sampleOverview(overrides: Partial<MonitorOpsOverview> = {}): MonitorOpsOverview {
  return {
    generatedAt: '2026-12-21T10:00:00.000Z',
    cachedUntil: '2026-12-21T10:00:10.000Z',
    cached: false,
    instance: { env: 'production', node: 'v24.24.0', uptimeSec: 3725 },
    health: { status: 'ok', pg: 'up', redis: 'up', latencyMs: { pg: 3, redis: 1 } },
    process: {
      rssBytes: 128 * 1024 * 1024,
      heapUsedBytes: 64 * 1024 * 1024,
      heapTotalBytes: 96 * 1024 * 1024,
      loadAvg1m: 0.42,
    },
    signals: {
      signRequests: [
        metricRow({ version: '2', client_type: 'admin-web', result: 'success', reason: 'ok' }, 12),
      ],
      signResponses: [metricRow({ result: 'signed' }, 10), metricRow({ result: 'error' }, 1)],
      sessionKeyEvents: [metricRow({ action: 'register', result: 'success', reason: 'ok' }, 2)],
      loginAttempts: [
        metricRow(
          { method: 'password', realm: 'admin', client_type: 'admin-web', result: 'success' },
          5,
        ),
      ],
      mfaVerify: [],
      securityErrors: [metricRow({ code: '40120', scope: 'http' }, 1)],
      sessionsActive: [metricRow({ realm: 'admin', client_type: 'admin-web' }, 3)],
      eventBusUp: [metricRow({}, 1)],
      cleanupConsecutiveFailures: [metricRow({ cleanup_job: 'purgeAuthLogs' }, 0)],
      workerHeartbeat: [metricRow({ role: 'worker' }, 1_766_000_000)],
    },
    truncatedSignals: [],
    ...overrides,
  }
}

interface Harness {
  app: App
  container: HTMLElement
}

function mount(): Harness {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp({ render: () => h(OpsOverview) })
  installI18n(app)
  app.mount(container)
  return { app, container }
}

async function flushUi(): Promise<void> {
  for (let index = 0; index < 4; index += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

function normalizedText(element: Element | null | undefined): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function query(container: HTMLElement, testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let visibility: DocumentVisibilityState = 'visible'
let originalVisibilityDescriptor: PropertyDescriptor | undefined
let activeHarness: Harness | null = null

const i18n = AppI18n()
const originalLocale = i18n.global.locale.value
const originalMessages = JSON.parse(JSON.stringify(i18n.global.messages.value)) as Record<
  string,
  unknown
>

beforeEach(() => {
  mocks.overview.mockReset()
  visibility = 'visible'
  originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState')
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  i18n.global.locale.value = 'zh_CN'
  i18n.global.setLocaleMessage('zh_CN', {})
  i18n.global.setLocaleMessage('en_US', {})
})

afterEach(() => {
  activeHarness?.app.unmount()
  activeHarness?.container.remove()
  activeHarness = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  if (originalVisibilityDescriptor !== undefined) {
    Object.defineProperty(document, 'visibilityState', originalVisibilityDescriptor)
  } else {
    delete (document as unknown as { visibilityState?: DocumentVisibilityState }).visibilityState
  }
  i18n.global.locale.value = originalLocale
  for (const locale of Object.keys(i18n.global.messages.value)) {
    if (!(locale in originalMessages)) i18n.global.setLocaleMessage(locale, {})
  }
  for (const [locale, messages] of Object.entries(originalMessages)) {
    i18n.global.setLocaleMessage(locale, messages as Record<string, never>)
  }
})

describe('opsOverview 纯逻辑', () => {
  it('聚合方式：计数型 sum；eventBusUp / 清理失败 / worker 心跳取 max；空 → 0', () => {
    expect(MONITOR_OPS_SIGNAL_AGGREGATION.signRequests).toBe('sum')
    expect(MONITOR_OPS_SIGNAL_AGGREGATION.eventBusUp).toBe('max')
    expect(MONITOR_OPS_SIGNAL_AGGREGATION.cleanupConsecutiveFailures).toBe('max')
    expect(MONITOR_OPS_SIGNAL_AGGREGATION.workerHeartbeat).toBe('max')

    expect(
      aggregateMonitorOpsSignal('signResponses', [
        metricRow({ result: 'signed' }, 10),
        metricRow({ result: 'error' }, 1),
      ]),
    ).toBe(11)
    expect(aggregateMonitorOpsSignal('eventBusUp', [metricRow({}, 1), metricRow({}, 0)])).toBe(1)
    expect(
      aggregateMonitorOpsSignal('workerHeartbeat', [
        metricRow({ role: 'api' }, 100),
        metricRow({ role: 'worker' }, 250),
      ]),
    ).toBe(250)
    expect(aggregateMonitorOpsSignal('signRequests', [])).toBe(0)
  })

  it('summary 固定 10 行 / 顺序稳定；缺项按空数组；空态判定只看 rows', () => {
    const overview = sampleOverview()
    const summaries = buildMonitorOpsSignalSummaries(overview.signals)
    expect(summaries.map((summary) => summary.key)).toEqual([
      'signRequests',
      'signResponses',
      'sessionKeyEvents',
      'loginAttempts',
      'mfaVerify',
      'securityErrors',
      'sessionsActive',
      'eventBusUp',
      'cleanupConsecutiveFailures',
      'workerHeartbeat',
    ])
    expect(summaries.find((summary) => summary.key === 'signResponses')?.total).toBe(11)
    expect(summaries.find((summary) => summary.key === 'mfaVerify')?.total).toBe(0)
    expect(hasMonitorOpsSignalRows(summaries)).toBe(true)

    const partial = { signRequests: [metricRow({ result: 'success' }, 1)] } as unknown as
      | MonitorOpsOverview['signals']
      | undefined
    const partialSummaries = buildMonitorOpsSignalSummaries(partial)
    expect(partialSummaries).toHaveLength(10)
    expect(partialSummaries.find((summary) => summary.key === 'signRequests')?.total).toBe(1)
    expect(partialSummaries.find((summary) => summary.key === 'loginAttempts')?.rows).toEqual([])

    const empty = buildMonitorOpsSignalSummaries(emptySignals())
    expect(hasMonitorOpsSignalRows(empty)).toBe(false)
    expect(buildMonitorOpsSignalSummaries(null)).toEqual([])
  })

  it('明细：最多 30 条 + truncated；标签格式化为 k=v；空输入安全', () => {
    const signals = emptySignals()
    signals.signRequests = Array.from({ length: 25 }, (_item, index) =>
      metricRow({ version: '2', result: 'success', reason: `r${String(index)}` }, index + 1),
    )
    signals.signResponses = Array.from({ length: 10 }, (_item, index) =>
      metricRow({ result: 'signed' }, index + 1),
    )

    const detail = buildMonitorOpsDetailRows(signals)
    expect(detail.rows).toHaveLength(MONITOR_OPS_DETAIL_ROW_LIMIT)
    expect(detail.truncated).toBe(true)
    expect(detail.rows[0]).toEqual({
      key: 'signRequests',
      labels: 'version=2 · result=success · reason=r0',
      value: 1,
    })
    // 前 25 条是 signRequests（r0..r24），其余 5 条是 signResponses —— 按固定信号顺序扁平化
    expect(detail.rows.slice(0, 25).every((row) => row.key === 'signRequests')).toBe(true)
    expect(detail.rows.slice(25).every((row) => row.key === 'signResponses')).toBe(true)

    // 限制到 25 条：仍然截断（signResponses 有 10 条）
    const exact = buildMonitorOpsDetailRows(signals, 25)
    expect(exact.rows).toHaveLength(25)
    expect(exact.truncated).toBe(true)

    const small = buildMonitorOpsDetailRows(
      { ...emptySignals(), signResponses: signals.signResponses },
      3,
    )
    expect(small.rows).toHaveLength(3)
    expect(small.truncated).toBe(true)
    expect(buildMonitorOpsDetailRows(null)).toEqual({ rows: [], truncated: false })
    expect(buildMonitorOpsDetailRows(signals, 0)).toEqual({ rows: [], truncated: false })
  })

  it('格式化：字节 / 时长 / 计数 / 延迟 / 心跳 / 时间戳 / 标签 / 负载', () => {
    expect(formatMonitorOpsBytes(0)).toBe('0 B')
    expect(formatMonitorOpsBytes(1536)).toBe('1.5 KB')
    expect(formatMonitorOpsBytes(128 * 1024 * 1024)).toBe('128 MB')
    expect(formatMonitorOpsBytes(-1)).toBe('—')

    expect(formatMonitorOpsDuration(45)).toBe('45s')
    expect(formatMonitorOpsDuration(3725)).toBe('1h 2m')
    expect(formatMonitorOpsDuration(90_000)).toBe('1d 1h')
    expect(formatMonitorOpsDuration(Number.NaN)).toBe('—')

    expect(formatMonitorOpsCount(1234567)).toBe('1,234,567')
    expect(formatMonitorOpsCount(Number.POSITIVE_INFINITY)).toBe('—')

    expect(formatMonitorOpsLatency(3)).toBe('3 ms')
    expect(formatMonitorOpsLatency(null)).toBe('—')

    expect(formatMonitorOpsHeartbeat(0)).toBe('')
    expect(formatMonitorOpsHeartbeat(1_766_000_000)).toBe(
      formatMonitorOpsTimestamp(new Date(1_766_000_000 * 1000).toISOString()),
    )
    expect(formatMonitorOpsTimestamp('not-a-date')).toBe('—')
    expect(formatMonitorOpsTimestamp(null)).toBe('—')

    expect(formatMonitorOpsLabels({})).toBe('—')
    expect(formatMonitorOpsLabels({ a: '1', b: '2' })).toBe('a=1 · b=2')

    expect(formatMonitorOpsLoad(0.42)).toBe('0.42')
    expect(formatMonitorOpsLoad(null)).toBe('—')
  })

  it('i18n fallback / 快捷入口 / 轮询间隔：全量中英非空；入口指向既有路由', () => {
    for (const [key, [i18nKey, zh, en]] of Object.entries(OPS_OVERVIEW_TEXTS)) {
      expect(i18nKey, `${key} i18nKey`).toBeTruthy()
      expect(i18nKey.startsWith('app.monitor.ops.'), `${key} namespace`).toBe(true)
      expect(zh.trim(), `${key} zh`).not.toBe('')
      expect(en.trim(), `${key} en`).not.toBe('')
    }
    expect(Object.keys(OPS_OVERVIEW_SIGNAL_TEXT_KEYS)).toHaveLength(10)
    for (const key of Object.values(OPS_OVERVIEW_SIGNAL_TEXT_KEYS)) {
      expect(OPS_OVERVIEW_TEXTS[key], `signal text key ${key}`).toBeDefined()
    }
    expect(MONITOR_OPS_QUICK_LINKS.map((link) => link.to)).toEqual([
      '/app/logger',
      '/system/log/auth',
      '/system/log/operate',
      '/app/monitor/cache',
      '/app/monitor/user',
    ])
    for (const link of MONITOR_OPS_QUICK_LINKS) {
      expect(OPS_OVERVIEW_TEXTS[link.key], `quick link text key ${link.key}`).toBeDefined()
    }
    expect(MONITOR_OPS_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(15_000)
    expect(MONITOR_OPS_POLL_INTERVAL_MS).toBeLessThanOrEqual(30_000)
  })
})

describe('opsOverview 组件（真实 SFC + Naive UI）', () => {
  it('加载态 → 成功：健康 / 指标 / 快捷入口；只读且不渲染敏感字段', async () => {
    const gate = deferred<MonitorOpsOverview>()
    mocks.overview.mockReturnValueOnce(gate.promise)

    const harness = mount()
    activeHarness = harness
    await flushUi()

    // 加载态 + 唯一按钮是「刷新」（只读动作）
    expect(query(harness.container, 'ops-loading')).not.toBeNull()
    expect(normalizedText(query(harness.container, 'ops-loading'))).toContain('正在读取运维数据')
    expect(harness.container.querySelectorAll('button')).toHaveLength(1)

    // 额外注入敏感字段（服务端本不应返回；模拟越界响应，验证组件不原样渲染）
    const polluted = {
      ...sampleOverview(),
      hostname: 'secret-host',
      ip: '10.0.0.1',
      accessToken: 'tok-secret',
      worker_instance: 'host-secret',
      instance: { ...sampleOverview().instance, hostname: 'secret-host' },
    } as unknown as MonitorOpsOverview
    gate.resolve(polluted)
    await flushUi()

    expect(query(harness.container, 'ops-loading')).toBeNull()
    expect(query(harness.container, 'ops-health')).not.toBeNull()
    expect(query(harness.container, 'ops-signals')).not.toBeNull()
    expect(query(harness.container, 'ops-quick-links')).not.toBeNull()

    // 健康读数
    const healthText = normalizedText(query(harness.container, 'ops-health'))
    expect(healthText).toContain('PostgreSQL')
    expect(healthText).toContain('Redis')
    expect(healthText).toContain('3 ms')
    expect(healthText).toContain('1 ms')
    expect(healthText).toContain('production')
    expect(healthText).toContain('v24.24.0')
    expect(healthText).toContain('1h 2m')
    expect(healthText).toContain('128 MB')
    expect(healthText).toContain('64.0 MB / 96.0 MB')
    expect(healthText).toContain('0.42')
    expect(normalizedText(query(harness.container, 'ops-health-status'))).toContain('正常')
    expect(normalizedText(query(harness.container, 'ops-cache-note'))).toContain('新鲜聚合')

    // 认证信号（sum / max 语义）
    expect(normalizedText(query(harness.container, 'ops-signal-signRequests'))).toContain('12')
    expect(normalizedText(query(harness.container, 'ops-signal-signResponses'))).toContain('11')
    expect(normalizedText(query(harness.container, 'ops-signal-eventBusUp'))).toContain('可用')
    expect(normalizedText(query(harness.container, 'ops-signal-signRequests'))).toContain(
      '1 条序列',
    )
    const heartbeatText = normalizedText(query(harness.container, 'ops-signal-workerHeartbeat'))
    expect(heartbeatText).toContain(formatMonitorOpsHeartbeat(1_766_000_000))

    // 明细表渲染受控标签（不是原始 JSON dump）
    const detailsText = normalizedText(query(harness.container, 'ops-signal-details'))
    expect(detailsText).toContain('version=2 · client_type=admin-web · result=success · reason=ok')
    expect(detailsText).toContain('指标明细')

    // 快捷入口：5 个只读导航链接，指向既有路由
    const links = [
      ...harness.container.querySelectorAll<HTMLAnchorElement>('[data-testid="ops-quick-link"]'),
    ]
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/app/logger',
      '/system/log/auth',
      '/system/log/operate',
      '/app/monitor/cache',
      '/app/monitor/user',
    ])

    // 只读：加载完成后唯一按钮是「刷新」；没有任何写 / 清理 / 踢人入口
    const buttons = [...harness.container.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons).toHaveLength(1)
    expect(normalizedText(buttons[0])).toContain('刷新')
    const clickableText = [...harness.container.querySelectorAll('button, a')]
      .map((element) => normalizedText(element))
      .join(' ')
    expect(clickableText).not.toMatch(
      /删除|清空|清除|踢|下线|重置|更新|保存|delete|clear|remove|reset|save|update|kick/i,
    )

    // 敏感字段 / 原始 JSON 都不进 DOM
    const domText = harness.container.textContent ?? ''
    for (const secret of ['secret-host', '10.0.0.1', 'tok-secret', 'host-secret', 'hostname']) {
      expect(domText).not.toContain(secret)
    }
    expect(domText).not.toContain('"generatedAt"')

    expect(mocks.overview).toHaveBeenCalledTimes(1)
  })

  it('错误态：统一错误文案（不展示原始异常）；点重试后恢复', async () => {
    mocks.overview
      .mockRejectedValueOnce(new Error('secret boom token=abc'))
      .mockResolvedValueOnce(sampleOverview())

    const harness = mount()
    activeHarness = harness
    await flushUi()

    const errorBox = query(harness.container, 'ops-error')
    expect(errorBox).not.toBeNull()
    expect(normalizedText(errorBox)).toContain('无法读取运维数据')
    expect(normalizedText(errorBox)).not.toContain('secret boom')
    expect(normalizedText(errorBox)).not.toContain('token=abc')
    expect(query(harness.container, 'ops-health')).toBeNull()
    expect(harness.container.textContent ?? '').not.toContain('secret boom')

    const retry = query(harness.container, 'ops-retry')
    expect(retry).not.toBeNull()
    retry?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushUi()

    expect(query(harness.container, 'ops-error')).toBeNull()
    expect(query(harness.container, 'ops-health')).not.toBeNull()
    expect(mocks.overview).toHaveBeenCalledTimes(2)
  })

  it('空态：signals 全空 → 暂无指标；健康面板照常显示', async () => {
    mocks.overview.mockResolvedValueOnce(
      sampleOverview({ signals: emptySignals(), truncatedSignals: [] }),
    )

    const harness = mount()
    activeHarness = harness
    await flushUi()

    const empty = query(harness.container, 'ops-signals-empty')
    expect(empty).not.toBeNull()
    expect(normalizedText(empty)).toContain('暂无指标')
    expect(query(harness.container, 'ops-signal-signRequests')).toBeNull()
    expect(query(harness.container, 'ops-signal-details')).toBeNull()
    expect(normalizedText(query(harness.container, 'ops-health'))).toContain('PostgreSQL')
  })

  it('轮询 20s：刷新数据；卸载后停止（不再请求）', async () => {
    vi.useFakeTimers()
    mocks.overview.mockResolvedValueOnce(sampleOverview()).mockResolvedValueOnce(
      sampleOverview({
        cached: true,
        generatedAt: '2026-12-21T10:00:20.000Z',
        cachedUntil: '2026-12-21T10:00:30.000Z',
      }),
    )

    const harness = mount()
    activeHarness = harness
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(1)
    expect(normalizedText(query(harness.container, 'ops-cache-note'))).toContain('新鲜聚合')

    await vi.advanceTimersByTimeAsync(MONITOR_OPS_POLL_INTERVAL_MS - 1)
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(2)
    expect(normalizedText(query(harness.container, 'ops-cache-note'))).toContain('缓存快照')

    harness.app.unmount()
    activeHarness = null
    harness.container.remove()
    await vi.advanceTimersByTimeAsync(MONITOR_OPS_POLL_INTERVAL_MS * 3)
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(2)
  })

  it('页面隐藏停表；恢复可见立即刷新并恢复轮询', async () => {
    vi.useFakeTimers()
    mocks.overview.mockResolvedValue(sampleOverview())

    const harness = mount()
    activeHarness = harness
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(1)

    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(MONITOR_OPS_POLL_INTERVAL_MS * 3)
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(1)

    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(MONITOR_OPS_POLL_INTERVAL_MS)
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(3)
  })

  it('轮询失败：保留上次成功快照并提示 stale；下一次成功恢复', async () => {
    vi.useFakeTimers()
    mocks.overview
      .mockResolvedValueOnce(sampleOverview())
      .mockRejectedValueOnce(new Error('poll boom'))
      .mockResolvedValueOnce(sampleOverview({ cached: true }))

    const harness = mount()
    activeHarness = harness
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(MONITOR_OPS_POLL_INTERVAL_MS)
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(2)
    expect(query(harness.container, 'ops-stale')).not.toBeNull()
    expect(normalizedText(query(harness.container, 'ops-stale'))).toContain('刷新失败')
    // 上一次数据仍在
    expect(normalizedText(query(harness.container, 'ops-health'))).toContain('PostgreSQL')
    expect(harness.container.textContent ?? '').not.toContain('poll boom')

    await vi.advanceTimersByTimeAsync(MONITOR_OPS_POLL_INTERVAL_MS)
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(3)
    expect(query(harness.container, 'ops-stale')).toBeNull()
    expect(normalizedText(query(harness.container, 'ops-cache-note'))).toContain('缓存快照')
  })

  it('卸载清理：移除 visibilitychange 监听；卸载后事件不再触发请求', async () => {
    mocks.overview.mockResolvedValue(sampleOverview())
    const addSpy = vi.spyOn(document, 'addEventListener')
    const removeSpy = vi.spyOn(document, 'removeEventListener')

    const harness = mount()
    activeHarness = harness
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(1)

    const visibilityAdds = addSpy.mock.calls.filter(([type]) => type === 'visibilitychange')
    expect(visibilityAdds).toHaveLength(1)

    harness.app.unmount()
    activeHarness = null
    harness.container.remove()

    const visibilityRemoves = removeSpy.mock.calls.filter(([type]) => type === 'visibilitychange')
    expect(visibilityRemoves).toHaveLength(1)

    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await flushUi()
    expect(mocks.overview).toHaveBeenCalledTimes(1)
  })

  it('父页面接线：用 WAppAuthorize(app:monitor:server:system) 包裹 OpsOverview（无权限不挂载）', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../index.vue'), 'utf8')
    expect(source).toContain("import OpsOverview from './src/OpsOverview'")
    expect(source).toMatch(
      /<WAppAuthorize[\s\S]*?AppPermissions\.MONITOR\.SERVER\.SYSTEM[\s\S]*?<OpsOverview \/>[\s\S]*?<\/WAppAuthorize>/,
    )
  })
})
