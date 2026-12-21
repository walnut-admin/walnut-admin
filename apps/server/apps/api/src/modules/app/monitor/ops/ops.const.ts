import type { IAuthMetricName } from '@walnut-server/observability'
import { AUTH_METRIC_LABELS, AUTH_METRIC_NAMES } from '@walnut-server/observability'

/**
 * 运维总览服务端常量 —— 指标 / 标签 / 行数白名单真源（Round12 / task-97）。
 * - 指标：只读 AUTH_METRIC_NAMES 里下面 10 项；不接受客户端传指标名 / 标签过滤。
 * - 标签：键必须在 AUTH_METRIC_LABELS 的受控集合内，否则整行丢弃。
 * - workerHeartbeat 的 worker_instance 来自 HOSTNAME / os.hostname()（§2.5 禁止 hostname）
 *   → 只暴露受控的 role，并按 role 取最大心跳时间戳（同 role 多实例合并）。
 * - 行数：每项 ≤50 行，按标签确定顺序截断，并在 truncatedSignals 标注。
 */

/** 服务端缓存 TTL：10s（与蓝图 §2.3 一致；缓存命中返回同一 generatedAt） */
export const MONITOR_OPS_CACHE_TTL_MS = 10_000
/** 单项依赖探活超时（PG / Redis 并发，总等待不超过该值） */
export const MONITOR_OPS_PROBE_TIMEOUT_MS = 1_200
/** 每个信号指标最多返回的行数（防畸形基数撑爆响应） */
export const MONITOR_OPS_SIGNAL_ROW_LIMIT = 50
/** 单个标签值最大长度（超长直接丢行） */
export const MONITOR_OPS_LABEL_VALUE_MAX_LENGTH = 64

export const MONITOR_OPS_SIGNAL_KEYS = [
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
] as const

export type MonitorOpsSignalKey = (typeof MONITOR_OPS_SIGNAL_KEYS)[number]

export interface IMonitorOpsSignalSpec {
  /** 只读的指标名（来自 AUTH_METRIC_NAMES） */
  readonly metricName: IAuthMetricName
  /** 允许出现的标签名全集（AUTH_METRIC_LABELS 的受控集合）；出现集合外标签键 → 整行丢弃 */
  readonly acceptedLabelNames: readonly string[]
  /** 实际回给 admin 的标签（accepted 的子集） */
  readonly exposedLabelNames: readonly string[]
  /** `max`：按 exposedLabelNames 分组取最大值（多实例 gauge / 时间戳合并）；缺省保留原行 */
  readonly aggregate?: 'max'
}

export const MONITOR_OPS_SIGNAL_SPECS: Readonly<
  Record<MonitorOpsSignalKey, IMonitorOpsSignalSpec>
> = {
  signRequests: {
    metricName: AUTH_METRIC_NAMES.signRequests,
    acceptedLabelNames: AUTH_METRIC_LABELS.signRequests,
    exposedLabelNames: AUTH_METRIC_LABELS.signRequests,
  },
  signResponses: {
    metricName: AUTH_METRIC_NAMES.signResponses,
    acceptedLabelNames: AUTH_METRIC_LABELS.signResponses,
    exposedLabelNames: AUTH_METRIC_LABELS.signResponses,
  },
  sessionKeyEvents: {
    metricName: AUTH_METRIC_NAMES.sessionKeyEvents,
    acceptedLabelNames: AUTH_METRIC_LABELS.sessionKeyEvents,
    exposedLabelNames: AUTH_METRIC_LABELS.sessionKeyEvents,
  },
  loginAttempts: {
    metricName: AUTH_METRIC_NAMES.loginAttempts,
    acceptedLabelNames: AUTH_METRIC_LABELS.loginAttempts,
    exposedLabelNames: AUTH_METRIC_LABELS.loginAttempts,
  },
  mfaVerify: {
    metricName: AUTH_METRIC_NAMES.mfaVerify,
    acceptedLabelNames: AUTH_METRIC_LABELS.mfaVerify,
    exposedLabelNames: AUTH_METRIC_LABELS.mfaVerify,
  },
  securityErrors: {
    metricName: AUTH_METRIC_NAMES.securityErrors,
    acceptedLabelNames: AUTH_METRIC_LABELS.securityErrors,
    exposedLabelNames: AUTH_METRIC_LABELS.securityErrors,
  },
  sessionsActive: {
    metricName: AUTH_METRIC_NAMES.sessionsActive,
    acceptedLabelNames: AUTH_METRIC_LABELS.sessionsActive,
    exposedLabelNames: AUTH_METRIC_LABELS.sessionsActive,
  },
  eventBusUp: {
    metricName: AUTH_METRIC_NAMES.eventBusUp,
    acceptedLabelNames: AUTH_METRIC_LABELS.eventBusUp,
    exposedLabelNames: AUTH_METRIC_LABELS.eventBusUp,
  },
  cleanupConsecutiveFailures: {
    metricName: AUTH_METRIC_NAMES.cleanupConsecutiveFailures,
    acceptedLabelNames: AUTH_METRIC_LABELS.cleanupConsecutiveFailures,
    exposedLabelNames: AUTH_METRIC_LABELS.cleanupConsecutiveFailures,
  },
  workerHeartbeat: {
    metricName: AUTH_METRIC_NAMES.workerHeartbeat,
    acceptedLabelNames: AUTH_METRIC_LABELS.workerHeartbeat,
    // worker_instance === HOSTNAME → 不返回；只按受控的 role 聚合最近心跳时间戳
    exposedLabelNames: ['role'],
    aggregate: 'max',
  },
}
