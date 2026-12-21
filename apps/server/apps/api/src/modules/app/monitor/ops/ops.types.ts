import type { MonitorOpsSignalKey } from './ops.const'

/**
 * 运维总览响应形状（wire 字段白名单）。
 *
 * 只允许出现在这里的字段：任何 hostname / IP / 端口 / 连接串 / env 变量值 / 密钥 / token /
 * 请求或查询原文 / 异常 message / stack / userId / deviceId / sessionId / email / phone /
 * UA / Redis key / DB 行 / 日志原文都不得加入本类型。新增字段须先过 §2.5 脱敏清单评审。
 */

export type MonitorOpsHealthStatus = 'ok' | 'degraded'
export type MonitorOpsDependencyStatus = 'up' | 'down'

/** 一条受控指标行：labels 的键只来自对应指标的 AUTH_METRIC_LABELS 受控集合；value 恒为有限 number */
export interface IMonitorOpsMetricRow {
  labels: Record<string, string>
  value: number
}

export type IMonitorOpsSignals = Record<MonitorOpsSignalKey, IMonitorOpsMetricRow[]>

export interface IMonitorOpsInstance {
  /** 归一后的 NODE_ENV（development / production / stage / test / unknown） */
  env: string
  /** process.version（如 v24.24.0） */
  node: string
  /** 进程运行秒数（非负整数；不暴露 pid / hostname） */
  uptimeSec: number
}

export interface IMonitorOpsDependencyLatency {
  /** 探活耗时（ms）；down 时为 null */
  pg: number | null
  redis: number | null
}

export interface IMonitorOpsHealth {
  status: MonitorOpsHealthStatus
  pg: MonitorOpsDependencyStatus
  redis: MonitorOpsDependencyStatus
  latencyMs: IMonitorOpsDependencyLatency
}

export interface IMonitorOpsProcess {
  rssBytes: number
  heapUsedBytes: number
  heapTotalBytes: number
  /** 1 分钟负载；不可用时 null */
  loadAvg1m: number | null
}

export interface IMonitorOpsOverview {
  /** 本次快照的采样时刻（缓存命中时保持不变） */
  generatedAt: string
  /** 本次快照的缓存到期时刻（generatedAt + 10s） */
  cachedUntil: string
  /** 本次响应是否来自内存缓存 */
  cached: boolean
  instance: IMonitorOpsInstance
  health: IMonitorOpsHealth
  process: IMonitorOpsProcess
  signals: IMonitorOpsSignals
  /** 行数超过上限而被截断的信号 key（固定顺序） */
  truncatedSignals: MonitorOpsSignalKey[]
}
