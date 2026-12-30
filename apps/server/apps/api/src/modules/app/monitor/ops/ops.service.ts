import type { DataSource } from 'typeorm'
import type { MonitorOpsSignalKey } from './ops.const'
import type {
  IMonitorOpsHealth,
  IMonitorOpsInstance,
  IMonitorOpsMetricRow,
  IMonitorOpsOverview,
  IMonitorOpsProcess,
  IMonitorOpsSignals,
} from './ops.types'
import { loadavg } from 'node:os'
import process from 'node:process'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { AppTechRedisService } from '@walnut-server/cache'
import { getProcessEnv } from '@walnut-server/const/app/env'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { MetricsService } from '@walnut-server/observability'
import {
  MONITOR_OPS_CACHE_TTL_MS,
  MONITOR_OPS_LABEL_VALUE_MAX_LENGTH,
  MONITOR_OPS_PROBE_TIMEOUT_MS,
  MONITOR_OPS_SIGNAL_KEYS,
  MONITOR_OPS_SIGNAL_ROW_LIMIT,
  MONITOR_OPS_SIGNAL_SPECS,
} from './ops.const'

/**
 * 只读运维总览聚合（Round12 / task-97）。
 * 数据面：进程内 MetricsService registry（固定白名单）、PG `SELECT 1`、Redis `PING`、
 * Node 进程自检；无客户端 selector，不代理 /internal/metrics、不执行任意 SQL、不读日志/缓存。
 * 缓存单飞：ttlMs（默认 10s）内复用同一快照（generatedAt 不变），并发首请求共享一次聚合；
 * 失败快照也缓存（避免依赖 down 时每请求都卡超时打下游）。
 * 失败语义：各依赖独立 Promise.race 超时（1.2s），抛错 / 超时只标 down、延迟 null；
 * metrics 失败只留空 signals；异常 message / stack 永不进响应（顶层 catch 兜最小 degraded）。
 */

export const MONITOR_OPS_SERVICE_OPTIONS = Symbol('MONITOR_OPS_SERVICE_OPTIONS')

/** 仅供测试注入时钟 / TTL / 探活超时；生产由 `AppMonitorOpsModule` 提供默认值 */
export interface IMonitorOpsServiceOptions {
  now?: () => number
  ttlMs?: number
  probeTimeoutMs?: number
}

interface IMonitorOpsProbeResult {
  up: boolean
  latencyMs: number | null
}

interface IMonitorOpsProbeSnapshot {
  pg: IMonitorOpsProbeResult
  redis: IMonitorOpsProbeResult
}

interface IMonitorOpsCachedSnapshot {
  value: IMonitorOpsOverview
  expiresAt: number
}

/** `registry.getMetricsAsJSON()` 的最小结构（只依赖用到的字段，便于畸形数据防御） */
interface IMonitorOpsRawMetric {
  name?: unknown
  values?: unknown
}

interface IMonitorOpsSignalsResult {
  signals: IMonitorOpsSignals
  truncatedSignals: MonitorOpsSignalKey[]
}

const ALLOWED_ENV_NAMES = new Set(['development', 'production', 'stage', 'test'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 归一 NODE_ENV：只保留有限枚举，其余归 unknown（不把任意 env 值带出去） */
function normalizeEnvName(value: string | undefined): string {
  const normalized = (value ?? '').trim().toLowerCase()
  return ALLOWED_ENV_NAMES.has(normalized) ? normalized : 'unknown'
}

/** 标签值里不允许控制字符（换行 / NUL / DEL）—— 逐码判断，避免 control-regex lint */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/** 受控标签值：string / 有限 number；长度与控制字符闸；否则整行丢弃 */
function normalizeLabelValue(value: unknown): string | null {
  let normalized: string
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    normalized = String(value)
  } else if (typeof value === 'string') {
    normalized = value
  } else {
    return null
  }
  if (normalized.length > MONITOR_OPS_LABEL_VALUE_MAX_LENGTH) return null
  if (hasControlCharacter(normalized)) return null
  return normalized
}

function toSafeNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 把一行 registry 数据归一成白名单行：
 * - `labels` 不是对象 / `value` 非有限 number → 丢弃；
 * - 任何标签键不在 acceptedLabelNames（AUTH_METRIC_LABELS 的受控集合）→ 整行丢弃；
 * - 只输出 exposedLabelNames；标签值非法（非 string/number、超长、含控制字符）→ 整行丢弃。
 */
function normalizeMetricRow(
  raw: unknown,
  acceptedLabelNames: ReadonlySet<string>,
  exposedLabelNames: readonly string[],
): IMonitorOpsMetricRow | null {
  if (!isPlainRecord(raw)) return null

  const rawValue = raw.value
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) return null

  const rawLabels = raw.labels
  const labelRecord = rawLabels === undefined ? {} : rawLabels
  if (!isPlainRecord(labelRecord)) return null

  for (const name of Object.keys(labelRecord)) {
    if (!acceptedLabelNames.has(name)) return null
  }

  const labels: Record<string, string> = {}
  for (const name of exposedLabelNames) {
    const rawLabel = labelRecord[name]
    if (rawLabel === undefined) continue
    const label = normalizeLabelValue(rawLabel)
    if (label === null) return null
    labels[name] = label
  }

  return { labels, value: Math.round(rawValue) }
}

/** 按 exposedLabelNames 分组取最大值（workerHeartbeat：同 role 多实例合并为最近心跳） */
function aggregateMaxRows(
  rows: readonly IMonitorOpsMetricRow[],
  exposedLabelNames: readonly string[],
): IMonitorOpsMetricRow[] {
  const byKey = new Map<string, IMonitorOpsMetricRow>()
  for (const row of rows) {
    const key = exposedLabelNames.map((name) => `${name}=${row.labels[name] ?? ''}`).join('\u0001')
    const existing = byKey.get(key)
    if (existing === undefined) {
      byKey.set(key, { labels: { ...row.labels }, value: row.value })
    } else if (row.value > existing.value) {
      existing.value = row.value
    }
  }
  return [...byKey.values()]
}

/** 按暴露标签的固定顺序（再按 value）排序 → 截断结果确定、可快照 */
function sortMetricRows(
  rows: readonly IMonitorOpsMetricRow[],
  exposedLabelNames: readonly string[],
): IMonitorOpsMetricRow[] {
  return [...rows].sort((left, right) => {
    for (const name of exposedLabelNames) {
      const a = left.labels[name] ?? ''
      const b = right.labels[name] ?? ''
      if (a < b) return -1
      if (a > b) return 1
    }
    return left.value - right.value
  })
}

function normalizeSignalRows(
  key: MonitorOpsSignalKey,
  rawValues: readonly unknown[],
): { rows: IMonitorOpsMetricRow[]; truncated: boolean; dropped: number } {
  const spec = MONITOR_OPS_SIGNAL_SPECS[key]
  const accepted = new Set(spec.acceptedLabelNames)

  const normalized: IMonitorOpsMetricRow[] = []
  let dropped = 0
  for (const raw of rawValues) {
    const row = normalizeMetricRow(raw, accepted, spec.exposedLabelNames)
    if (row === null) {
      dropped += 1
      continue
    }
    normalized.push(row)
  }

  const merged =
    spec.aggregate === 'max' ? aggregateMaxRows(normalized, spec.exposedLabelNames) : normalized
  const sorted = sortMetricRows(merged, spec.exposedLabelNames)

  if (sorted.length > MONITOR_OPS_SIGNAL_ROW_LIMIT) {
    return {
      rows: sorted.slice(0, MONITOR_OPS_SIGNAL_ROW_LIMIT),
      truncated: true,
      dropped,
    }
  }
  return { rows: sorted, truncated: false, dropped }
}

/** 固定 10 个 key 恒在（空数组也有 key）—— 响应形状不随指标有无而变化 */
function createEmptySignals(): IMonitorOpsSignals {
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

@Injectable()
export class AppMonitorOpsService {
  private readonly logger = new Logger(AppMonitorOpsService.name)
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly probeTimeoutMs: number

  private cachedSnapshot: IMonitorOpsCachedSnapshot | null = null
  private inFlight: Promise<IMonitorOpsOverview> | null = null

  constructor(
    private readonly metrics: MetricsService,
    @InjectDataSource(WalnutPGConnectionName) private readonly pgDataSource: DataSource,
    private readonly redis: AppTechRedisService,
    @Inject(MONITOR_OPS_SERVICE_OPTIONS) options: IMonitorOpsServiceOptions,
  ) {
    this.now = options.now ?? (() => Date.now())
    this.ttlMs = options.ttlMs ?? MONITOR_OPS_CACHE_TTL_MS
    this.probeTimeoutMs = options.probeTimeoutMs ?? MONITOR_OPS_PROBE_TIMEOUT_MS
  }

  /**
   * 只读总览入口：TTL 内命中缓存（`cached: true`）；否则并发首请求共享一次聚合（单飞）。
   * 绝不抛错：聚合的任何异常都由兜底快照吸收。
   */
  async getOverview(): Promise<IMonitorOpsOverview> {
    const now = this.now()

    if (this.cachedSnapshot !== null && now < this.cachedSnapshot.expiresAt) {
      return { ...this.cachedSnapshot.value, cached: true }
    }

    if (this.inFlight !== null) {
      return this.inFlight
    }

    const flight = this.loadSnapshot(now)
    this.inFlight = flight
    try {
      return await flight
    } finally {
      if (this.inFlight === flight) {
        this.inFlight = null
      }
    }
  }

  private async loadSnapshot(now: number): Promise<IMonitorOpsOverview> {
    let value: IMonitorOpsOverview
    try {
      value = await this.aggregate(now)
    } catch {
      // 顶层兜底：不把异常 message / stack 透出，也不让运维页 500
      value = this.buildUnavailableOverview(now)
    }
    this.cachedSnapshot = { value, expiresAt: now + this.ttlMs }
    return value
  }

  private async aggregate(now: number): Promise<IMonitorOpsOverview> {
    const [probes, signalsResult] = await Promise.all([
      this.probeDependencies(),
      this.collectSignals(),
    ])

    return {
      generatedAt: new Date(now).toISOString(),
      cachedUntil: new Date(now + this.ttlMs).toISOString(),
      cached: false,
      instance: this.buildInstance(),
      health: this.buildHealth(probes),
      process: this.buildProcess(),
      signals: signalsResult.signals,
      truncatedSignals: signalsResult.truncatedSignals,
    }
  }

  /** PG `SELECT 1` 与 Redis `PING` 并发探活；各自超时 1.2s、失败只置 down */
  private async probeDependencies(): Promise<IMonitorOpsProbeSnapshot> {
    const [pg, redis] = await Promise.all([this.probePg(), this.probeRedis()])
    return { pg, redis }
  }

  private async probePg(): Promise<IMonitorOpsProbeResult> {
    return this.probeWithTimeout(async () => {
      await this.pgDataSource.query('SELECT 1')
    })
  }

  private async probeRedis(): Promise<IMonitorOpsProbeResult> {
    return this.probeWithTimeout(async () => {
      await this.redis.getClient().ping()
    })
  }

  /** 单次探活：成功 → up + 延迟；抛错 / 超时 → down + null（不保留异常信息） */
  private async probeWithTimeout(run: () => Promise<unknown>): Promise<IMonitorOpsProbeResult> {
    const startedAt = this.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    let releaseTimeout: (() => void) | undefined

    try {
      await Promise.race([
        run(),
        new Promise<never>((resolve, reject) => {
          // 探活先返回时，输掉 race 的超时 Promise 要显式 settle（被 clearTimeout 后它
          // 永远不会自己 resolve，泄漏检测会记账）。resolve 一个已输掉的 race 是 no-op。
          releaseTimeout = () => resolve(undefined as never)
          timer = setTimeout(() => {
            reject(new Error('ops probe timeout'))
          }, this.probeTimeoutMs)
        }),
      ])
      return {
        up: true,
        latencyMs: Math.max(0, Math.round(this.now() - startedAt)),
      }
    } catch {
      return { up: false, latencyMs: null }
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      releaseTimeout?.()
    }
  }

  /**
   * 固定 10 项信号的白名单读取：`getMetricsAsJSON()` 全量里只按 AUTH_METRIC_NAMES 取值；
   * 缺项 → 空数组；未知标签 / 非法值 → 丢行；每项 ≤ 50 行，超出截断并登记 truncatedSignals。
   */
  private async collectSignals(): Promise<IMonitorOpsSignalsResult> {
    let rawMetrics: unknown
    try {
      rawMetrics = await this.metrics.getRegistry().getMetricsAsJSON()
    } catch {
      // 指标读取失败只让 signals 留空；不把错误信息透出，也不影响 PG/Redis 健康读数
      this.logger.warn('metrics registry read failed; ops signals left empty')
      return { signals: createEmptySignals(), truncatedSignals: [] }
    }

    const valuesByMetricName = new Map<string, readonly unknown[]>()
    if (Array.isArray(rawMetrics)) {
      for (const rawMetric of rawMetrics as IMonitorOpsRawMetric[]) {
        if (!isPlainRecord(rawMetric)) continue
        if (typeof rawMetric.name !== 'string' || !Array.isArray(rawMetric.values)) continue
        valuesByMetricName.set(rawMetric.name, rawMetric.values as readonly unknown[])
      }
    }

    const signals = createEmptySignals()
    const truncatedSignals: MonitorOpsSignalKey[] = []

    for (const key of MONITOR_OPS_SIGNAL_KEYS) {
      const spec = MONITOR_OPS_SIGNAL_SPECS[key]
      const result = normalizeSignalRows(key, valuesByMetricName.get(spec.metricName) ?? [])
      if (result.dropped > 0) {
        // 只记信号 key 与条数（均为受控值）；绝不记录 label 值 / 原始行
        this.logger.warn(
          `dropped invalid metric rows: signal=${key} count=${String(result.dropped)}`,
        )
      }
      signals[key] = result.rows
      if (result.truncated) {
        truncatedSignals.push(key)
      }
    }

    return { signals, truncatedSignals }
  }

  private buildInstance(): IMonitorOpsInstance {
    let uptimeSec = 0
    try {
      uptimeSec = Math.max(0, Math.floor(process.uptime()))
    } catch {
      uptimeSec = 0
    }
    return {
      env: normalizeEnvName(getProcessEnv().NODE_ENV),
      node: process.version,
      uptimeSec,
    }
  }

  private buildProcess(): IMonitorOpsProcess {
    try {
      const memory = process.memoryUsage()
      const loadAvg1m = toFiniteNumber(loadavg()[0])
      return {
        rssBytes: toSafeNonNegativeInt(memory.rss),
        heapUsedBytes: toSafeNonNegativeInt(memory.heapUsed),
        heapTotalBytes: toSafeNonNegativeInt(memory.heapTotal),
        loadAvg1m: loadAvg1m === null ? null : Math.round(Math.max(0, loadAvg1m) * 100) / 100,
      }
    } catch {
      return { rssBytes: 0, heapUsedBytes: 0, heapTotalBytes: 0, loadAvg1m: null }
    }
  }

  private buildHealth(probes: IMonitorOpsProbeSnapshot): IMonitorOpsHealth {
    const pgUp = probes.pg.up
    const redisUp = probes.redis.up
    return {
      status: pgUp && redisUp ? 'ok' : 'degraded',
      pg: pgUp ? 'up' : 'down',
      redis: redisUp ? 'up' : 'down',
      latencyMs: {
        pg: pgUp ? probes.pg.latencyMs : null,
        redis: redisUp ? probes.redis.latencyMs : null,
      },
    }
  }

  /** 顶层兜底快照：依赖一律 down、信号空数组；形状与正常响应完全一致 */
  private buildUnavailableOverview(now: number): IMonitorOpsOverview {
    return {
      generatedAt: new Date(now).toISOString(),
      cachedUntil: new Date(now + this.ttlMs).toISOString(),
      cached: false,
      instance: this.buildInstance(),
      health: {
        status: 'degraded',
        pg: 'down',
        redis: 'down',
        latencyMs: { pg: null, redis: null },
      },
      process: this.buildProcess(),
      signals: createEmptySignals(),
      truncatedSignals: [],
    }
  }
}
