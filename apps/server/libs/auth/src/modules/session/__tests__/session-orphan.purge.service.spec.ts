import { describe, expect, it, vi } from 'vitest'
import { AuthOrphanSessionPurgeService } from '../session-orphan.purge.service'

/**
 * R3-B2 孤儿会话清扫的纯逻辑单测（真实 PG/Redis 幂等与并发在 auth-cleanup int-spec）：
 * - 只删「createdAt 早于 1 小时」且「无 RT 行」的键；
 * - 新会话 / 有 RT 行 / 年龄不可证明的键都保留；
 * - dry-run 只计数，不 UNLINK。
 */

const SID_OLD = '0123456789abcdef0123456789abcdef'
const SID_NEW = 'fedcba9876543210fedcba9876543210'
const SID_WITH_RT = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SID_UNKNOWN_AGE = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

const baseKey = (sid: string) => `WALNUT_CACHE_AUTH:SESSIONS:user-1:device-1:${sid}`

function createHarness(options?: { dryRun?: boolean }) {
  const oldKey = baseKey(SID_OLD)
  const newKey = baseKey(SID_NEW)
  const withRtKey = baseKey(SID_WITH_RT)
  const unknownAgeKey = baseKey(SID_UNKNOWN_AGE)

  const cacheService = {
    keysByPattern: vi.fn(async () => [oldKey, newKey, withRtKey, unknownAgeKey]),
    get: vi.fn(async (key: string) => {
      if (key === oldKey || key === withRtKey) {
        return { createdAt: Date.now() - 2 * 60 * 60 * 1000 }
      }
      if (key === newKey) {
        return { createdAt: Date.now() - 5 * 60 * 1000 }
      }
      return { createdAt: undefined }
    }),
  }

  const unlink = vi.fn(async (keys: string[]) => keys.length)
  const redis = {
    getClient: () => ({ unlink }),
  }

  const dataSource = {
    query: vi.fn(async (_sql: string, params: string[][]) => {
      // 只有 withRt 这条 sid 在 RT 表里有行
      const uuids = params[0] ?? []
      return uuids.includes(uuidOf(SID_WITH_RT)) ? [{ session_id: uuidOf(SID_WITH_RT) }] : []
    }),
  }

  const runner = {
    run: vi.fn(async (runOptions: { task: () => Promise<number>; dryRun: boolean }) => {
      try {
        const lastDeleted = await runOptions.task()
        return {
          job: 'purgeOrphanAuthSessions',
          lastRunAt: Date.now(),
          lastSuccessAt: Date.now(),
          lastDeleted,
          lastDurationMs: 1,
          consecutiveFailures: 0,
          dryRun: runOptions.dryRun,
          failed: false,
        }
      } catch {
        // 真实 runner 吞错并记失败计数；这里模拟同一语义
        return {
          job: 'purgeOrphanAuthSessions',
          lastRunAt: Date.now(),
          lastSuccessAt: null,
          lastDeleted: 0,
          lastDurationMs: 1,
          consecutiveFailures: 1,
          dryRun: runOptions.dryRun,
          failed: true,
        }
      }
    }),
  }

  const policyRuntime = {
    resolveRuntimePolicy: vi.fn(async (_key: string, resolveOptions: { baseline: unknown }) => ({
      ...resolveOptions,
      value: { ...(resolveOptions.baseline as object), dryRun: options?.dryRun === true },
      decision: 'applied',
      reason: 'enforce_applied',
    })),
  }

  const service = new AuthOrphanSessionPurgeService(
    cacheService as never,
    redis as never,
    dataSource as never,
    runner as never,
    policyRuntime as never,
  )

  return {
    service,
    unlink,
    dataSource,
    runner,
    oldKey,
    newKey,
    withRtKey,
    unknownAgeKey,
    policyRuntime,
  }
}

function uuidOf(sid: string) {
  return `${sid.slice(0, 8)}-${sid.slice(8, 12)}-${sid.slice(12, 16)}-${sid.slice(16, 20)}-${sid.slice(20, 32)}`
}

describe('authOrphanSessionPurgeService', () => {
  it('只删「老且无 RT 行」的键；新会话 / 有 RT 行 / 年龄未知都保留', async () => {
    const h = createHarness()

    const deleted = await h.service.purgeOrphanAuthSessions()

    expect(deleted).toBe(1)
    expect(h.unlink).toHaveBeenCalledTimes(1)
    expect(h.unlink.mock.calls[0]?.[0]).toEqual([h.oldKey])
  })

  it('dry-run：返回将删数量，但不调用 UNLINK', async () => {
    const h = createHarness({ dryRun: true })

    const toDelete = await h.service.purgeOrphanAuthSessions()

    expect(toDelete).toBe(1)
    expect(h.unlink).not.toHaveBeenCalled()
  })

  it('rt 存在性查询失败：任务失败、零删除（先读后删）', async () => {
    const h = createHarness()
    h.dataSource.query.mockRejectedValueOnce(new Error('pg blip'))

    const result = await h.service.purgeOrphanAuthSessions()

    expect(result).toBeNull()
    expect(h.unlink).not.toHaveBeenCalled()
  })

  it('锁已占用（runner 返回 null）：不执行扫描', async () => {
    const h = createHarness()
    h.runner.run = vi.fn(async () => null) as never

    await expect(h.service.purgeOrphanAuthSessions()).resolves.toBeNull()
    expect(h.dataSource.query).not.toHaveBeenCalled()
  })
})
