import {
  buildAuthCleanupMetricKey,
  WalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { describe, expect, it, vi } from 'vitest'
import { AppTechCacheCleanupTaskRunnerService } from '../cleanup-task.runner'

/**
 * R3-B2 清理任务运行器：锁跳过 / dry-run / 失败计数 / 并发互斥 / 指标记录。
 * 用内存 Redis + 可切换的 fake 锁，不依赖真实 Redis（真实幂等与并发在集成 spec）。
 */

function createHarness(options?: { lockHeld?: boolean }) {
  const store = new Map<string, string>()
  const setCalls: Array<{ key: string; ttl: number }> = []

  const client = {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string, setOptions?: { EX?: number }) => {
      store.set(key, value)
      setCalls.push({ key, ttl: setOptions?.EX ?? 0 })
      return 'OK'
    },
  }

  let lockHeld = options?.lockHeld ?? false

  const cronLock = {
    runExclusive: async (_taskName: string, _ttlSeconds: number, fn: () => Promise<unknown>) => {
      if (lockHeld) {
        return undefined
      }
      lockHeld = true
      try {
        return await fn()
      } finally {
        lockHeld = false
      }
    },
  }

  const runner = new AppTechCacheCleanupTaskRunnerService(
    cronLock as never,
    { getClient: () => client } as never,
  )

  function record(job: string = WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS) {
    const raw = store.get(buildAuthCleanupMetricKey(job))
    return raw === undefined ? null : (JSON.parse(raw) as Record<string, unknown>)
  }

  return { runner, store, setCalls, record, client }
}

describe('appTechCacheCleanupTaskRunnerService', () => {
  it('成功：写 lastDeleted / consecutiveFailures=0 / dryRun，记录 TTL 30 天', async () => {
    const h = createHarness()

    const result = await h.runner.run({
      job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS,
      dryRun: false,
      task: async () => 7,
    })

    expect(result?.failed).toBe(false)
    expect(result?.lastDeleted).toBe(7)
    expect(result?.consecutiveFailures).toBe(0)
    expect(result?.dryRun).toBe(false)
    expect(h.record()?.lastDeleted).toBe(7)
    expect(h.setCalls[0]?.ttl).toBe(30 * 24 * 60 * 60)
  })

  it('dry-run：记录 dryRun=true，删除数仍是「将删除」数', async () => {
    const h = createHarness()

    const result = await h.runner.run({
      job: WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS,
      dryRun: true,
      task: async () => 3,
    })

    expect(result?.dryRun).toBe(true)
    expect(h.record(WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS)?.dryRun).toBe(true)
  })

  it('锁被另一实例持有：返回 null，任务体不执行、不写指标', async () => {
    const h = createHarness({ lockHeld: true })
    const task = vi.fn(async () => 1)

    const result = await h.runner.run({
      job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS,
      dryRun: false,
      task,
    })

    expect(result).toBeNull()
    expect(task).not.toHaveBeenCalled()
    expect(h.record()).toBeNull()
  })

  it('失败不抛出：连续失败 +1；下一次成功归零，且失败时保留上一次成功删除数', async () => {
    const h = createHarness()

    await h.runner.run({
      job: WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS,
      dryRun: false,
      task: async () => 5,
    })

    const failed = await h.runner.run({
      job: WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS,
      dryRun: false,
      task: async () => {
        throw new Error('db transient failure')
      },
    })

    expect(failed?.failed).toBe(true)
    expect(failed?.consecutiveFailures).toBe(1)
    expect(failed?.lastDeleted).toBe(5)
    expect(h.record(WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS)?.consecutiveFailures).toBe(1)

    const recovered = await h.runner.run({
      job: WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS,
      dryRun: false,
      task: async () => 0,
    })

    expect(recovered?.failed).toBe(false)
    expect(recovered?.consecutiveFailures).toBe(0)
    expect(h.record(WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS)?.consecutiveFailures).toBe(0)
  })

  it('并发：同一任务 Promise.all 两次，恰好一次执行、一次 null', async () => {
    const h = createHarness()
    const task = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
      return 2
    })

    const [a, b] = await Promise.all([
      h.runner.run({
        job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS,
        dryRun: false,
        task,
      }),
      h.runner.run({
        job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS,
        dryRun: false,
        task,
      }),
    ])

    const results = [a, b]
    expect(results.filter((item) => item === null)).toHaveLength(1)
    expect(results.filter((item) => item !== null && !item.failed)).toHaveLength(1)
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('useLock=false：不经过锁，直接执行（已有外层锁的任务）', async () => {
    const h = createHarness({ lockHeld: true })

    const result = await h.runner.run({
      job: WalnutAdminConstAppCleanupJob.DELETE_EXPIRED_RT,
      dryRun: false,
      useLock: false,
      task: async () => 4,
    })

    expect(result?.lastDeleted).toBe(4)
  })
})
