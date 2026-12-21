import type {
  MonitorOpsMetricRow,
  MonitorOpsSignalKey,
  MonitorOpsSignals,
} from '@/api/app/monitor/ops'
import { MONITOR_OPS_SIGNAL_KEYS } from '@/api/app/monitor/ops'

/**
 * 运维总览的纯逻辑 / 展示格式化（无 Vue、无 i18n 依赖，可由组件测试直接调用）。
 *
 * 只读、只格式化 server 已白名单投影过的字段；不读取任何浏览器存储 / cookie / 原始响应，
 * 也不做趋势图（无 TSDB）。
 */

/** 页面轮询间隔：20s（蓝图要求 15–30s；tab 隐藏 / 组件卸载时停止） */
export const MONITOR_OPS_POLL_INTERVAL_MS = 20_000
/** 明细表最多渲染的行数（防止 10 × 50 行把 DOM 撑爆；超出提示「仅显示前 N 条」） */
export const MONITOR_OPS_DETAIL_ROW_LIMIT = 30

export type MonitorOpsSignalAggregation = 'sum' | 'max'

/**
 * 每个信号的「概览值」聚合方式（与 server 信号语义一致）：
 * 计数型 / 活跃会话 → sum；事件总线 up(0/1)、清理连续失败、worker 心跳时间戳 → max。
 */
export const MONITOR_OPS_SIGNAL_AGGREGATION: Record<
  MonitorOpsSignalKey,
  MonitorOpsSignalAggregation
> = {
  signRequests: 'sum',
  signResponses: 'sum',
  sessionKeyEvents: 'sum',
  loginAttempts: 'sum',
  mfaVerify: 'sum',
  securityErrors: 'sum',
  sessionsActive: 'sum',
  eventBusUp: 'max',
  cleanupConsecutiveFailures: 'max',
  workerHeartbeat: 'max',
}

export interface IMonitorOpsSignalSummary {
  key: MonitorOpsSignalKey
  rows: MonitorOpsMetricRow[]
  /** 概览值：sum 型为各行之和，max 型为最大值（空数组为 0） */
  total: number
}

export interface IMonitorOpsDetailRow {
  key: MonitorOpsSignalKey
  labels: string
  value: number
}

/** 计算某一信号的概览值（空 → 0；max 型取最大） */
export function aggregateMonitorOpsSignal(
  key: MonitorOpsSignalKey,
  rows: readonly MonitorOpsMetricRow[],
): number {
  if (rows.length === 0) return 0
  if (MONITOR_OPS_SIGNAL_AGGREGATION[key] === 'max') {
    return rows.reduce((max, row) => Math.max(max, row.value), 0)
  }
  return rows.reduce((sum, row) => sum + row.value, 0)
}

/** 为固定顺序的 10 个信号生成概览行（缺 key 按空数组处理，保持 10 行） */
export function buildMonitorOpsSignalSummaries(
  signals: MonitorOpsSignals | null | undefined,
): IMonitorOpsSignalSummary[] {
  if (signals == null) return []
  return MONITOR_OPS_SIGNAL_KEYS.map((key) => {
    const rows = signals[key] ?? []
    return { key, rows, total: aggregateMonitorOpsSignal(key, rows) }
  })
}

/** 是否有任意信号行（决定空态「暂无指标」） */
export function hasMonitorOpsSignalRows(summaries: readonly IMonitorOpsSignalSummary[]): boolean {
  return summaries.some((summary) => summary.rows.length > 0)
}

/**
 * 扁平化「指标明细」：按固定信号顺序 + server 已排序的行顺序，最多 limit 条；
 * 超过上限时 `truncated: true`（界面只提示，不提供加载更多）。
 */
export function buildMonitorOpsDetailRows(
  signals: MonitorOpsSignals | null | undefined,
  limit: number = MONITOR_OPS_DETAIL_ROW_LIMIT,
): { rows: IMonitorOpsDetailRow[]; truncated: boolean } {
  const rows: IMonitorOpsDetailRow[] = []
  if (signals == null || limit <= 0) return { rows, truncated: false }

  for (const key of MONITOR_OPS_SIGNAL_KEYS) {
    for (const row of signals[key] ?? []) {
      if (rows.length >= limit) return { rows, truncated: true }
      rows.push({ key, labels: formatMonitorOpsLabels(row.labels), value: row.value })
    }
  }
  return { rows, truncated: false }
}

/** 千分位整数（非有限数 → '—'） */
export function formatMonitorOpsCount(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return Math.round(value).toLocaleString('en-US')
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const

/** 字节数 → 可读大小（1024 进制；保留 0–1 位小数） */
export function formatMonitorOpsBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  let value = bytes
  let unitIndex = 0
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  const unit = BYTE_UNITS[unitIndex] ?? 'B'
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${unit}`
}

/** 秒 → 紧凑时长（如 45s / 3m 12s / 2h 5m / 1d 3h） */
export function formatMonitorOpsDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.floor(seconds)
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days > 0) return `${days}d ${hours % 24}h`
  if (hours > 0) return `${hours}h ${minutes % 60}m`
  return `${minutes}m ${total % 60}s`
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** ISO 时间 → 本地 `YYYY-MM-DD HH:mm:ss`（非法 → '—'） */
export function formatMonitorOpsTimestamp(iso: string | null | undefined): string {
  if (iso == null || iso === '') return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return [
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`,
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`,
  ].join(' ')
}

/** worker 心跳时间戳（秒）→ 本地时间；0 / 非法 → ''（调用方展示「从未」） */
export function formatMonitorOpsHeartbeat(epochSeconds: number): string {
  if (!Number.isFinite(epochSeconds) || epochSeconds <= 0) return ''
  return formatMonitorOpsTimestamp(new Date(epochSeconds * 1000).toISOString())
}

/** 延迟（ms）→ `12 ms`；null → '—' */
export function formatMonitorOpsLatency(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  return `${Math.round(ms)} ms`
}

/** 受控标签 → `k=v · k2=v2`；空 → '—'（只做转义后的文本输出，不拼 HTML） */
export function formatMonitorOpsLabels(labels: Record<string, string> | null | undefined): string {
  const entries = Object.entries(labels ?? {})
  if (entries.length === 0) return '—'
  return entries.map(([key, value]) => `${key}=${value}`).join(' · ')
}

/** 1 分钟负载 → 两位小数；null → '—' */
export function formatMonitorOpsLoad(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return value.toFixed(2)
}
