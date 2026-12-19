import { Logger } from '@nestjs/common'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { WalnutAdminExceptionServiceUnavailableDependencyDown } from '@walnut-server/exceptions/base/503'
import { describe, expect, it, vi } from 'vitest'
import { SharedIpService } from '../ip.service'

/**
 * 永久 IP 黑名单写路径的并发/幂等契约（服务级）：
 * - 读-改-写经 `WALNUT_ADMIN_LOCK` 串行化（锁键固定）；
 * - 已在名单中的 IP 不写（无 revision / projection / 审计放大）；
 * - 不在名单中的 IP 删除不写；重复项按集合语义清理；
 * - guard 命中走缓存投影的 Set，返回副本不暴露内部缓冲区。
 * 真实 PG + Redis 的并发收敛在 integration 用例里验证。
 */

const BLACKLIST_KEY = WalnutAdminConstAppSettingKeys.APP_GLOBAL_IP_BLACKLIST

function createEnv(initial: string[] | null = null) {
  let stored: string[] | null = initial
  const writes: string[][] = []
  const repo = {
    findAppSettingByKey: vi.fn(async <T>() => stored as T | null),
    updateAppSettingByKey: vi.fn(async (_key: string, value: string) => {
      const parsed = JSON.parse(value) as string[]
      writes.push(parsed)
      stored = parsed
    }),
  }
  const getAppSettings = vi.fn(async () => ({
    [BLACKLIST_KEY]: JSON.stringify(stored ?? []),
  }))
  const runWithLock = vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn())
  const service = new SharedIpService(
    {} as never,
    {} as never,
    { getClient: () => ({ exists: vi.fn(async () => 0) }) } as never,
    { getAppSettings } as never,
    repo as never,
    { runWithLock } as never,
  )
  return { service, repo, writes, getAppSettings, runWithLock, stored: () => stored }
}

describe('sharedIpService permanent blacklist：串行化与幂等', () => {
  it('添加 IP 在分布式锁内读-改-写，锁键固定', async () => {
    const env = createEnv(null)

    await env.service.addToPermanentBlackList('203.0.113.1')

    expect(env.runWithLock).toHaveBeenCalledTimes(1)
    expect(env.runWithLock.mock.calls[0]?.[0]).toContain(
      `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:IP_BLACKLIST:PERMANENT`,
    )
    expect(env.writes).toEqual([['203.0.113.1']])
  })

  it('并发添加 A / B 在锁串行化下都保留（读改写不能基于旧快照覆盖）', async () => {
    // 用真实的串行队列模拟分布式锁：并发临界区依次执行
    let chain = Promise.resolve()
    const runWithLock = vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => {
      const next = chain.then(fn, fn)
      chain = next.then(
        () => undefined,
        () => undefined,
      )
      return next
    })
    let stored: string[] | null = null
    const repo = {
      findAppSettingByKey: vi.fn(async <T>() => {
        // 模拟读延迟，放大会话窗口内的竞态
        await new Promise((resolve) => setTimeout(resolve, 5))
        return stored as T | null
      }),
      updateAppSettingByKey: vi.fn(async (_key: string, value: string) => {
        stored = JSON.parse(value) as string[]
      }),
    }
    const service = new SharedIpService(
      {} as never,
      {} as never,
      { getClient: () => ({ exists: vi.fn(async () => 0) }) } as never,
      { getAppSettings: async () => ({ [BLACKLIST_KEY]: JSON.stringify(stored ?? []) }) } as never,
      repo as never,
      { runWithLock } as never,
    )

    await Promise.all([
      service.addToPermanentBlackList('203.0.113.10'),
      service.addToPermanentBlackList('203.0.113.11'),
    ])

    expect(stored).toEqual(['203.0.113.10', '203.0.113.11'])
    expect(runWithLock).toHaveBeenCalledTimes(2)
  })

  it('重复添加同一 IP 不写（无重复项、无 projection 刷新）', async () => {
    const env = createEnv(['203.0.113.2'])

    await env.service.addToPermanentBlackList('203.0.113.2')

    expect(env.writes).toEqual([])
    expect(env.repo.updateAppSettingByKey).not.toHaveBeenCalled()
  })

  it('列表已有重复项时，移除一次清掉全部同值；移除不存在的 IP 不写', async () => {
    const env = createEnv(['203.0.113.3', '203.0.113.4', '203.0.113.3'])

    await env.service.removeFromPermanentBlackList('203.0.113.404')
    expect(env.writes).toEqual([])

    await env.service.removeFromPermanentBlackList('203.0.113.3')
    expect(env.writes).toEqual([['203.0.113.4']])

    await env.service.removeFromPermanentBlackList('203.0.113.3')
    expect(env.writes).toEqual([['203.0.113.4']])
  })

  it('getPermanentBlackList 返回副本；isIpBlacklisted 命中永久名单并复用投影缓存', async () => {
    const env = createEnv(['203.0.113.5'])

    const first = await env.service.getPermanentBlackList()
    first.push('203.0.113.6')
    await expect(env.service.getPermanentBlackList()).resolves.toEqual(['203.0.113.5'])

    await expect(env.service.isIpBlacklisted('203.0.113.5')).resolves.toBe(true)
    await expect(env.service.isIpBlacklisted('203.0.113.6')).resolves.toBe(false)
  })

  describe('投影不可用 → last-known-good / 受控 50301（fail-closed）', () => {
    const makeGuardService = (getAppSettings: () => Promise<unknown>) =>
      new SharedIpService(
        {} as never,
        {} as never,
        { getClient: () => ({ exists: vi.fn(async () => 0) }) } as never,
        { getAppSettings } as never,
        {
          findAppSettingByKey: vi.fn(async () => null),
          updateAppSettingByKey: vi.fn(async () => undefined),
        } as never,
        {
          runWithLock: async (_k: string, _t: number, fn: () => Promise<unknown>) => fn(),
        } as never,
      )

    it('坏 JSON / 缺 key / null / 非字符串 / 非数组 / 读取异常且无 last-known-good → 50301，不返回空名单', async () => {
      const cases: Array<[string, () => Promise<unknown>]> = [
        ['bad-json', async () => ({ [BLACKLIST_KEY]: '{bad-json' })],
        ['missing-key', async () => ({})],
        ['null-settings', async () => null],
        ['non-string', async () => ({ [BLACKLIST_KEY]: 123 })],
        ['non-array', async () => ({ [BLACKLIST_KEY]: '{"ip":"203.0.113.7"}' })],
        [
          'read-throws',
          async () => {
            throw new Error('redis down')
          },
        ],
      ]
      const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
      try {
        for (const [label, getAppSettings] of cases) {
          const service = makeGuardService(getAppSettings)
          await expect(
            service.getPermanentBlackList(),
            `${label}: getPermanentBlackList`,
          ).rejects.toBeInstanceOf(WalnutAdminExceptionServiceUnavailableDependencyDown)
          await expect(
            service.isIpBlacklisted('203.0.113.7'),
            `${label}: isIpBlacklisted`,
          ).rejects.toBeInstanceOf(WalnutAdminExceptionServiceUnavailableDependencyDown)
        }
      } finally {
        log.mockRestore()
      }
    })

    it('已成功加载过投影后读取失败/坏值 → 继续使用 last-known-good（封锁名单不被清空）', async () => {
      let mode: 'ok' | 'bad-json' | 'throws' | 'missing' = 'ok'
      const service = makeGuardService(async () => {
        if (mode === 'ok') return { [BLACKLIST_KEY]: JSON.stringify(['203.0.113.5']) }
        if (mode === 'bad-json') return { [BLACKLIST_KEY]: '{bad-json' }
        if (mode === 'throws') throw new Error('redis down')
        return null
      })
      const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
      try {
        await expect(service.isIpBlacklisted('203.0.113.5')).resolves.toBe(true)
        await expect(service.isIpBlacklisted('203.0.113.8')).resolves.toBe(false)

        for (const nextMode of ['bad-json', 'throws', 'missing'] as const) {
          mode = nextMode
          await expect(service.isIpBlacklisted('203.0.113.5'), nextMode).resolves.toBe(true)
          await expect(service.getPermanentBlackList(), nextMode).resolves.toEqual(['203.0.113.5'])
        }
      } finally {
        log.mockRestore()
      }
    })

    it("deny-all 哨兵 '*'（Policy Center failClosedValue 投影）→ 任意 IP 均被视为封禁", async () => {
      const service = makeGuardService(async () => ({
        [BLACKLIST_KEY]: JSON.stringify(['*']),
      }))

      await expect(service.isIpBlacklisted('203.0.113.7')).resolves.toBe(true)
      await expect(service.isIpBlacklisted('198.51.100.20')).resolves.toBe(true)
      await expect(service.getPermanentBlackList()).resolves.toEqual(['*'])
    })
  })
})
