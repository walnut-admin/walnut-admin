import { describe, expect, it, vi } from 'vitest'
import { refreshWithPolicy } from './refresh-policy'

interface Snapshot {
  version: number
  accessToken: string
}

function createHarness(options: {
  attempts: Array<() => Promise<Snapshot>>
  accessToken?: string
  version?: number
}) {
  let index = 0
  let guard = { version: options.version ?? 1, accessToken: options.accessToken ?? 'at-old' }
  let snapshot: Snapshot = { version: guard.version, accessToken: guard.accessToken }
  const clearSession = vi.fn(async (reason: string) => {
    guard = { version: guard.version + 1, accessToken: '' }
    snapshot = { version: guard.version, accessToken: '' }
    void reason
  })
  const refresh = vi.fn(async (afterCommit?: (value: Snapshot) => Promise<void> | void) => {
    const attempt = options.attempts[index]
    index += 1
    if (attempt === undefined) throw new Error('unexpected extra refresh attempt')
    const next = await attempt()
    guard = { version: next.version, accessToken: next.accessToken }
    snapshot = next
    if (afterCommit) await afterCommit(next)
    return next
  })
  return {
    refresh,
    clearSession,
    readGuard: () => guard,
    readSnapshot: () => snapshot,
    setGuard: (next: { version: number; accessToken: string }) => {
      guard = next
      snapshot = next
    },
  }
}

describe('refreshWithPolicy：重试（从 auth-sdk 迁出的 rotate 宽限）', () => {
  it('shouldRetry 命中 → 等 delay 后重试一次；成功后不再分类 / 清态', async () => {
    const h = createHarness({
      attempts: [
        async () => {
          throw new Error('rotate')
        },
        async () => ({ version: 2, accessToken: 'at-new' }),
      ],
    })
    const onRetry = vi.fn()
    const classifyFailure = vi.fn(() => null)
    const sleep = vi.fn(async () => undefined)
    const result = await refreshWithPolicy({
      refresh: h.refresh,
      readGuard: h.readGuard,
      readSnapshot: h.readSnapshot,
      clearSession: h.clearSession,
      shouldRetry: (error) => (error as Error).message === 'rotate',
      retryDelayMs: 60,
      onRetry,
      classifyFailure,
      sleep,
    })
    expect(result).toEqual({ version: 2, accessToken: 'at-new' })
    expect(h.refresh).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(60)
    expect(onRetry).toHaveBeenCalledWith(1)
    expect(classifyFailure).not.toHaveBeenCalled()
    expect(h.clearSession).not.toHaveBeenCalled()
  })

  it('shouldRetry 未命中 → 不重试、不等待', async () => {
    const h = createHarness({
      attempts: [
        async () => {
          throw new Error('plain')
        },
      ],
    })
    const sleep = vi.fn(async () => undefined)
    await expect(
      refreshWithPolicy({
        refresh: h.refresh,
        readGuard: h.readGuard,
        clearSession: h.clearSession,
        shouldRetry: () => false,
        sleep,
      }),
    ).rejects.toThrow('plain')
    expect(h.refresh).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('等待重试期间新登录 / 清理（guard 变化）→ 不发起第二次 refresh，返回当前快照', async () => {
    const h = createHarness({
      attempts: [
        async () => {
          throw new Error('rotate')
        },
      ],
    })
    const sleep = vi.fn(async () => {
      // 模拟等待期间新登录落盘
      h.setGuard({ version: 9, accessToken: 'at-new-login' })
    })
    const result = await refreshWithPolicy({
      refresh: h.refresh,
      readGuard: h.readGuard,
      readSnapshot: h.readSnapshot,
      clearSession: h.clearSession,
      shouldRetry: () => true,
      retryDelayMs: 30,
      sleep,
    })
    expect(result).toEqual({ version: 9, accessToken: 'at-new-login' })
    expect(h.refresh).toHaveBeenCalledTimes(1)
  })

  it('重试后仍失败 → 按 classifier 清态一次并抛原错误（最多重试 1 次）', async () => {
    const rotate = new Error('rotate')
    const h = createHarness({
      attempts: [
        async () => {
          throw rotate
        },
        async () => {
          throw rotate
        },
      ],
    })
    const classifyFailure = vi.fn(() => 'refresh-expired' as const)
    await expect(
      refreshWithPolicy({
        refresh: h.refresh,
        readGuard: h.readGuard,
        clearSession: h.clearSession,
        shouldRetry: () => true,
        retryDelayMs: 0,
        classifyFailure,
        sleep: async () => undefined,
      }),
    ).rejects.toBe(rotate)
    expect(h.refresh).toHaveBeenCalledTimes(2)
    expect(classifyFailure).toHaveBeenCalledTimes(1)
    expect(classifyFailure).toHaveBeenCalledWith(rotate, { clearOnFailure: false })
    expect(h.clearSession).toHaveBeenCalledWith('refresh-expired')
  })
})

describe('refreshWithPolicy：失败清态（classifier / clearOnFailure / 陈旧守卫）', () => {
  it('classifier 收到 clearOnFailure，返回 null → 不清态', async () => {
    const error = new Error('40122')
    const h = createHarness({
      attempts: [
        async () => {
          throw error
        },
      ],
    })
    const classifyFailure = vi.fn(() => null)
    await expect(
      refreshWithPolicy({
        refresh: h.refresh,
        readGuard: h.readGuard,
        clearSession: h.clearSession,
        classifyFailure,
        clearOnFailure: true,
      }),
    ).rejects.toBe(error)
    expect(classifyFailure).toHaveBeenCalledWith(error, { clearOnFailure: true })
    expect(h.clearSession).not.toHaveBeenCalled()
  })

  it('无 classifier 且 clearOnFailure=true → 清态 expired；false → 保留', async () => {
    const error = new Error('network')
    const clearing = createHarness({
      attempts: [
        async () => {
          throw error
        },
      ],
    })
    await expect(
      refreshWithPolicy({
        refresh: clearing.refresh,
        readGuard: clearing.readGuard,
        clearSession: clearing.clearSession,
        clearOnFailure: true,
      }),
    ).rejects.toBe(error)
    expect(clearing.clearSession).toHaveBeenCalledWith('refresh-expired')

    const keeping = createHarness({
      attempts: [
        async () => {
          throw error
        },
      ],
    })
    await expect(
      refreshWithPolicy({
        refresh: keeping.refresh,
        readGuard: keeping.readGuard,
        clearSession: keeping.clearSession,
        clearOnFailure: false,
      }),
    ).rejects.toBe(error)
    expect(keeping.clearSession).not.toHaveBeenCalled()
  })

  it('失败时 guard 已变化（刷新期间新登录）→ 不清新会话', async () => {
    const h = createHarness({
      attempts: [
        async () => {
          h.setGuard({ version: 5, accessToken: 'at-new-login' })
          throw new Error('terminal')
        },
      ],
    })
    await expect(
      refreshWithPolicy({
        refresh: h.refresh,
        readGuard: h.readGuard,
        clearSession: h.clearSession,
        clearOnFailure: true,
      }),
    ).rejects.toThrow('terminal')
    expect(h.clearSession).not.toHaveBeenCalled()
  })
})

describe('refreshWithPolicy：afterCommit 隔离（P1-4）', () => {
  it('afterCommit 抛 rotate 形状错误 → 不重试 / 不分类 / 不清态，原样外抛', async () => {
    const h = createHarness({
      attempts: [async () => ({ version: 2, accessToken: 'at-new' })],
    })
    const hookError = Object.assign(new Error('AppCoreFn1 failed'), {
      code: 40102,
      meta: { revokeReason: 'rotate' },
    })
    const classifyFailure = vi.fn(() => 'refresh-expired' as const)
    const afterCommit = vi.fn(async () => {
      throw hookError
    })
    await expect(
      refreshWithPolicy({
        refresh: h.refresh,
        afterCommit,
        readGuard: h.readGuard,
        clearSession: h.clearSession,
        shouldRetry: (error) => (error as { code?: number }).code === 40102,
        classifyFailure,
        clearOnFailure: true,
      }),
    ).rejects.toBe(hookError)
    expect(afterCommit).toHaveBeenCalledTimes(1)
    expect(h.refresh).toHaveBeenCalledTimes(1)
    expect(classifyFailure).not.toHaveBeenCalled()
    expect(h.clearSession).not.toHaveBeenCalled()
  })

  it('成功提交后才跑 afterCommit（一次），且不触发分类 / 清态', async () => {
    const h = createHarness({
      attempts: [async () => ({ version: 2, accessToken: 'at-new' })],
    })
    const snapshots: Snapshot[] = []
    const classifyFailure = vi.fn(() => null)
    const result = await refreshWithPolicy({
      refresh: h.refresh,
      afterCommit: (snapshot) => {
        snapshots.push(snapshot)
      },
      readGuard: h.readGuard,
      clearSession: h.clearSession,
      classifyFailure,
      clearOnFailure: true,
    })
    expect(result).toEqual({ version: 2, accessToken: 'at-new' })
    expect(snapshots).toEqual([{ version: 2, accessToken: 'at-new' }])
    expect(classifyFailure).not.toHaveBeenCalled()
    expect(h.clearSession).not.toHaveBeenCalled()
  })
})
