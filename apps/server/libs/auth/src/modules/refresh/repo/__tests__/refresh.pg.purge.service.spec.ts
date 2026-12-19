import { describe, expect, it, vi } from 'vitest'
import { AuthRefreshTokenPgPurgeService } from '../refresh.pg.purge.service'

/**
 * R3-B2 RT 保留窗口：只删 `expired_at < now() - rtRetentionDays`（Policy Center
 * auth.cleanup.retention，默认 7 天），批处理循环；这里验证传到 SQL 的保留天数与批量大小。
 */
function createHarness(options: { retentionDays?: number } = {}) {
  const rowsQueue: Array<Array<{ id: string }>> = []
  const queries: Array<{ sql: string; params: unknown[] }> = []

  const dataSource = {
    query: vi.fn(async (sql: string, params: unknown[]) => {
      queries.push({ sql, params })
      return rowsQueue.shift() ?? []
    }),
  }

  const cronLock = {
    runExclusive: vi.fn(async (_name: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
  }

  const runner = {
    run: vi.fn(async (options: { task: () => Promise<number> }) => ({
      job: 'purgeExpiredRefreshTokens',
      lastRunAt: Date.now(),
      lastSuccessAt: Date.now(),
      lastDeleted: await options.task(),
      lastDurationMs: 1,
      consecutiveFailures: 0,
      dryRun: false,
      failed: false,
    })),
  }

  const policyRuntime = {
    resolveRuntimePolicy: vi.fn(async (_key: string, resolveOptions: { baseline: unknown }) => ({
      ...resolveOptions,
      value:
        options.retentionDays === undefined
          ? resolveOptions.baseline
          : { ...(resolveOptions.baseline as object), rtRetentionDays: options.retentionDays },
      decision: 'applied',
      reason: 'enforce_applied',
    })),
  }

  const service = new AuthRefreshTokenPgPurgeService(
    dataSource as never,
    cronLock as never,
    runner as never,
    policyRuntime as never,
  )

  return { service, dataSource, cronLock, runner, rowsQueue, queries, policyRuntime }
}

describe('authRefreshTokenPgPurgeService（保留窗口）', () => {
  it('按 Policy Center 生效保留天数批处理删除；不足一批即停止', async () => {
    const h = createHarness({ retentionDays: 10 })
    h.rowsQueue.push([{ id: '1' }, { id: '2' }])

    const deleted = await h.service.purgeExpiredRefreshTokens()

    expect(deleted).toBe(2)
    expect(h.queries).toHaveLength(1)
    expect(h.queries[0]?.sql).toContain('make_interval(days => $1::int)')
    expect(h.queries[0]?.sql).toContain('SKIP LOCKED')
    expect(h.queries[0]?.params).toEqual([10, 5000])
  })

  it('缺失/失败回落默认 7 天；重复执行幂等（第二次 0 行）', async () => {
    const h = createHarness()
    h.rowsQueue.push([{ id: '1' }])

    await expect(h.service.purgeExpiredRefreshTokens()).resolves.toBe(1)
    await expect(h.service.purgeExpiredRefreshTokens()).resolves.toBe(0)
    expect(h.queries).toHaveLength(2)
    expect(h.queries[0]?.params).toEqual([7, 5000])
  })

  it('未拿到锁：任务体不执行，返回 null', async () => {
    const h = createHarness()
    h.cronLock.runExclusive.mockResolvedValueOnce(undefined)

    await expect(h.service.purgeExpiredRefreshTokens()).resolves.toBeNull()
    expect(h.dataSource.query).not.toHaveBeenCalled()
  })

  it('任务失败：runner 记 failed，cron 入口返回 null（不伪装成 0 行）', async () => {
    const h = createHarness()
    h.runner.run.mockResolvedValueOnce({
      job: 'purgeExpiredRefreshTokens',
      lastRunAt: Date.now(),
      lastSuccessAt: null,
      lastDeleted: 0,
      lastDurationMs: 1,
      consecutiveFailures: 1,
      dryRun: false,
      failed: true,
    } as never)

    await expect(h.service.purgeExpiredRefreshTokens()).resolves.toBeNull()
  })
})
