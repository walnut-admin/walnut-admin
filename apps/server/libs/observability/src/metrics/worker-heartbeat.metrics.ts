import type { AuthMetricsService } from './auth.metrics'

/**
 * worker 心跳的「Redis → Prometheus」桥（R3-B3 / §7）：worker 无 HTTP 端点，只写每实例
 * `AUTH:WORKER:HEARTBEAT:<instanceId>`（TTL 45s）；api scrape 前扫描并导出 Gauge
 * `walnut_auth_worker_heartbeat_timestamp_seconds{worker_instance,role}`。
 * 失败语义：scan 失败向上抛（保留上次值）；单键错误跳过；全无心跳时 Gauge 为空 → absent 告警。
 */

export const WORKER_HEARTBEAT_SCAN_COUNT = 100

export interface IAuthWorkerHeartbeatMetricSource {
  scanIterator: (options: { MATCH: string; COUNT: number }) => AsyncIterable<string[] | string>
  get: (key: string) => Promise<string | null>
}

export interface IAuthWorkerHeartbeatMetricRow {
  workerInstance: string
  role: string
  timestampSeconds: number
}

function parseHeartbeat(raw: string | null): IAuthWorkerHeartbeatMetricRow | null {
  if (raw === null) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (typeof parsed !== 'object' || parsed === null) return null
    const instanceId = typeof parsed.instanceId === 'string' ? parsed.instanceId.trim() : ''
    const role = typeof parsed.role === 'string' ? parsed.role.trim() : ''
    const at = typeof parsed.at === 'string' ? Date.parse(parsed.at) : Number.NaN
    if (instanceId === '' || role === '' || !Number.isFinite(at) || at <= 0) return null
    return { workerInstance: instanceId, role, timestampSeconds: at / 1000 }
  } catch {
    return null
  }
}

/**
 * 扫描 worker 心跳键并替换 Gauge 快照。返回实际导出的实例数量。
 * scan 失败抛出（不静默把指标清成 0）。
 */
export async function collectAuthWorkerHeartbeatMetrics(
  source: IAuthWorkerHeartbeatMetricSource,
  metrics: Pick<AuthMetricsService, 'setWorkerHeartbeat' | 'resetWorkerHeartbeats'>,
  options: { pattern: string },
): Promise<number> {
  const keys: string[] = []
  try {
    for await (const batch of source.scanIterator({
      MATCH: options.pattern,
      COUNT: WORKER_HEARTBEAT_SCAN_COUNT,
    })) {
      const items = Array.isArray(batch) ? batch : [batch]
      for (const key of items) {
        if (typeof key === 'string') keys.push(key)
      }
    }
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }

  const rows = new Map<string, IAuthWorkerHeartbeatMetricRow>()
  for (const key of keys) {
    let raw: string | null
    try {
      raw = await source.get(key)
    } catch {
      continue
    }
    const row = parseHeartbeat(raw)
    if (row === null) continue
    const mapKey = `${row.workerInstance}\u0000${row.role}`
    const existing = rows.get(mapKey)
    if (existing === undefined || row.timestampSeconds > existing.timestampSeconds) {
      rows.set(mapKey, row)
    }
  }

  metrics.resetWorkerHeartbeats()
  for (const row of rows.values()) {
    metrics.setWorkerHeartbeat(row)
  }
  return rows.size
}
