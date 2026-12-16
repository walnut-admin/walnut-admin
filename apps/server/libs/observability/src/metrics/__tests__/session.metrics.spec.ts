import { describe, expect, it } from 'vitest'
import { AuthMetricsService } from '../auth.metrics'
import { AUTH_METRIC_NAMES } from '../metrics.const'
import { MetricsService } from '../metrics.service'
import { AUTH_ACTIVE_SESSIONS_SQL, collectAuthSessionMetrics } from '../session.metrics'

async function activeSessionValues(metrics: MetricsService) {
  const data = (await metrics
    .getRegistry()
    .getSingleMetric(AUTH_METRIC_NAMES.sessionsActive)
    ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> } | undefined
  return data?.values ?? []
}

describe('collectAuthSessionMetrics：PG 现役会话 → Gauge（scrape-time 全局聚合）', () => {
  it('查询 SQL 只统计现役 RT 行并按 (client_type, realm) 分组', () => {
    expect(AUTH_ACTIVE_SESSIONS_SQL).toContain('FROM auth_refresh_token')
    expect(AUTH_ACTIVE_SESSIONS_SQL).toContain('revoked = false')
    expect(AUTH_ACTIVE_SESSIONS_SQL).toContain('expired_at > now()')
    expect(AUTH_ACTIVE_SESSIONS_SQL).toContain('GROUP BY client_type, realm')
  })

  it('写入各分组计数；再次抓取重置 Gauge（消失的分组不残留旧值）', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)
    const source = {
      query: async () => [
        { realm: 'admin', clientType: 'admin-web', count: 3 },
        { realm: 'app', clientType: 'miniapp', count: '7' },
      ],
    }

    await expect(collectAuthSessionMetrics(source, auth)).resolves.toBe(2)
    expect(await activeSessionValues(metrics)).toEqual(
      expect.arrayContaining([
        { labels: { realm: 'admin', client_type: 'admin-web' }, value: 3 },
        { labels: { realm: 'app', client_type: 'miniapp' }, value: 7 },
      ]),
    )

    const emptySource = { query: async () => [] }
    await expect(collectAuthSessionMetrics(emptySource, auth)).resolves.toBe(0)
    expect(await activeSessionValues(metrics)).toEqual([])
  })

  it('非法 realm / client_type 归一到 unknown 且同标签累加（不静默覆盖）', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)
    const source = {
      query: async () => [
        { realm: 'future-realm', clientType: 'future-client', count: 2 },
        { realm: 'another', clientType: 'other', count: 3 },
      ],
    }

    await collectAuthSessionMetrics(source, auth)

    expect(await activeSessionValues(metrics)).toEqual([
      { labels: { realm: 'unknown', client_type: 'unknown' }, value: 5 },
    ])
  })

  it('畸形行忽略；查询抛错向上抛（不把指标静默清 0）', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)
    await collectAuthSessionMetrics(
      {
        query: async () => [
          null,
          { realm: 123, clientType: 'admin-web', count: 1 },
          { realm: 'admin', clientType: 'admin-web', count: 'NaN' },
          { realm: 'admin', clientType: 'admin-web', count: 1 },
        ],
      },
      auth,
    )
    expect(await activeSessionValues(metrics)).toEqual([
      { labels: { realm: 'admin', client_type: 'admin-web' }, value: 1 },
    ])

    await expect(
      collectAuthSessionMetrics(
        {
          query: async () => {
            throw new Error('pg unavailable')
          },
        },
        auth,
      ),
    ).rejects.toThrow('pg unavailable')
    // 失败保留上一次成功值
    expect(await activeSessionValues(metrics)).toEqual([
      { labels: { realm: 'admin', client_type: 'admin-web' }, value: 1 },
    ])
  })
})
