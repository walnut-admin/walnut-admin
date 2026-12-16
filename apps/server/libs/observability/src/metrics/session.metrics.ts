import type { AuthMetricsService } from './auth.metrics'
import { normalizeClientType, normalizeRealm } from './auth.metrics'

/**
 * 活跃会话 PG → Prometheus 桥（AU-30 / R3-B0-W-01）：读 `auth_refresh_token` 现役行，
 * 按 `(realm, client_type)` 全局聚合 —— 所有实例值一致，多副本聚合用 `max by (job)`。
 * scrape 前执行（无额外定时器）：先清 Gauge 再写入，消失分组不残留旧值；
 * 查询失败向上抛，由 metrics beforeRender 兜底保留上一次成功值。
 */

export const AUTH_ACTIVE_SESSIONS_SQL = `SELECT client_type AS "clientType",
       realm,
       count(*)::int AS count
  FROM auth_refresh_token
 WHERE revoked = false
   AND expired_at > now()
 GROUP BY client_type, realm`

/** 最小查询面（TypeORM DataSource 结构兼容；便于单测替身） */
export interface IAuthActiveSessionMetricSource {
  query: (sql: string) => Promise<unknown>
}

export interface IAuthActiveSessionMetricRow {
  realm: string
  clientType: string
  count: number
}

function parseRows(raw: unknown): IAuthActiveSessionMetricRow[] {
  if (!Array.isArray(raw)) {
    throw new TypeError('collectAuthSessionMetrics: unexpected query result shape')
  }

  const aggregated = new Map<string, IAuthActiveSessionMetricRow>()
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const row = entry as Record<string, unknown>
    if (typeof row.realm !== 'string' || typeof row.clientType !== 'string') continue
    const count = Number(row.count)
    if (!Number.isFinite(count) || count < 0) continue

    // 归一化后合并（非法 realm / client_type 都落 unknown 固定桶，避免同标签被覆盖）
    const realm = normalizeRealm(row.realm)
    const clientType = normalizeClientType(row.clientType)
    const key = `${realm}\u0000${clientType}`
    const existing = aggregated.get(key)
    if (existing === undefined) {
      aggregated.set(key, { realm, clientType, count: Math.trunc(count) })
    } else {
      existing.count += Math.trunc(count)
    }
  }

  return [...aggregated.values()]
}

/**
 * 读 PG 现役会话并替换 Gauge 快照。返回实际导出的标签组数量。
 * 查询失败抛出（不静默把指标清成 0）。
 */
export async function collectAuthSessionMetrics(
  source: IAuthActiveSessionMetricSource,
  metrics: Pick<AuthMetricsService, 'setActiveSessions' | 'resetActiveSessions'>,
): Promise<number> {
  const rows = parseRows(await source.query(AUTH_ACTIVE_SESSIONS_SQL))

  metrics.resetActiveSessions()
  for (const row of rows) {
    metrics.setActiveSessions({ realm: row.realm, clientType: row.clientType }, row.count)
  }

  return rows.length
}
