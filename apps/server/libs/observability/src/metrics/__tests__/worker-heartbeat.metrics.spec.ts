import type { IAuthWorkerHeartbeatMetricSource } from '../worker-heartbeat.metrics'
import { describe, expect, it, vi } from 'vitest'
import { AuthMetricsService } from '../auth.metrics'
import { AUTH_METRIC_NAMES } from '../metrics.const'
import { MetricsService } from '../metrics.service'
import { collectAuthWorkerHeartbeatMetrics } from '../worker-heartbeat.metrics'

async function* batches(items: string[][]) {
  for (const batch of items) {
    yield batch
  }
}

function createSource(entries: Record<string, string | null>): IAuthWorkerHeartbeatMetricSource {
  return {
    scanIterator: () => batches([Object.keys(entries)]),
    get: async (key: string) => entries[key] ?? null,
  }
}

async function heartbeatValues(metrics: MetricsService) {
  const data = (await metrics
    .getRegistry()
    .getSingleMetric(AUTH_METRIC_NAMES.workerHeartbeat)
    ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> } | undefined
  return data?.values ?? []
}

describe('collectAuthWorkerHeartbeatMetrics：Redis 心跳键 → Prometheus Gauge', () => {
  it('扫描每实例键并导出 worker_instance / role 标签；非法/缺失记录跳过', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)
    const source = createSource({
      'WALNUT_CACHE_AUTH:WORKER:HEARTBEAT:worker-a': JSON.stringify({
        instanceId: 'worker-a',
        role: 'worker',
        at: '2026-12-16T10:00:00.000Z',
      }),
      'WALNUT_CACHE_AUTH:WORKER:HEARTBEAT:worker-b': JSON.stringify({
        instanceId: 'worker-b',
        role: 'worker',
        at: '2026-12-16T10:00:15.000Z',
      }),
      'WALNUT_CACHE_AUTH:WORKER:HEARTBEAT:bad-json': '{bad',
      'WALNUT_CACHE_AUTH:WORKER:HEARTBEAT:bad-at': JSON.stringify({
        instanceId: 'worker-c',
        role: 'worker',
        at: 'not-a-date',
      }),
      'WALNUT_CACHE_AUTH:WORKER:HEARTBEAT:missing': null,
    })

    await expect(
      collectAuthWorkerHeartbeatMetrics(source, auth, {
        pattern: 'WALNUT_CACHE_AUTH:WORKER:HEARTBEAT:*',
      }),
    ).resolves.toBe(2)

    expect(await heartbeatValues(metrics)).toEqual(
      expect.arrayContaining([
        {
          labels: { worker_instance: 'worker-a', role: 'worker' },
          value: Date.parse('2026-12-16T10:00:00.000Z') / 1000,
        },
        {
          labels: { worker_instance: 'worker-b', role: 'worker' },
          value: Date.parse('2026-12-16T10:00:15.000Z') / 1000,
        },
      ]),
    )
  })

  it('再次抓取重置 Gauge：消失实例不残留旧 series；全无心跳时为空', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    await collectAuthWorkerHeartbeatMetrics(
      createSource({
        k: JSON.stringify({
          instanceId: 'worker-a',
          role: 'worker',
          at: '2026-12-16T10:00:00.000Z',
        }),
      }),
      auth,
      { pattern: 'p' },
    )
    expect(await heartbeatValues(metrics)).toHaveLength(1)

    await collectAuthWorkerHeartbeatMetrics(createSource({}), auth, { pattern: 'p' })
    expect(await heartbeatValues(metrics)).toEqual([])
  })

  it('scan 失败向上抛（保留上一次成功值），不静默清 0', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)
    await collectAuthWorkerHeartbeatMetrics(
      createSource({
        k: JSON.stringify({
          instanceId: 'worker-a',
          role: 'worker',
          at: '2026-12-16T10:00:00.000Z',
        }),
      }),
      auth,
      { pattern: 'p' },
    )

    const failing: IAuthWorkerHeartbeatMetricSource = {
      scanIterator: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            throw new Error('redis scan failed')
          },
        }),
      }),
      get: vi.fn(),
    }
    await expect(
      collectAuthWorkerHeartbeatMetrics(failing, auth, { pattern: 'p' }),
    ).rejects.toThrow('redis scan failed')
    expect(await heartbeatValues(metrics)).toHaveLength(1)
  })

  it('标签归一：非法 role / 实例字符集归一 unknown（不制造基数长尾）', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)
    await collectAuthWorkerHeartbeatMetrics(
      createSource({
        k: JSON.stringify({
          instanceId: 'bad hostname/with spaces',
          role: 'evil;role',
          at: '2026-12-16T10:00:00.000Z',
        }),
      }),
      auth,
      { pattern: 'p' },
    )

    expect(await heartbeatValues(metrics)).toEqual([
      expect.objectContaining({
        labels: { worker_instance: 'unknown', role: 'unknown' },
      }),
    ])
  })
})
