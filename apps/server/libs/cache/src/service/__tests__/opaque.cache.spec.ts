import { WalnutAdminExceptionCacheError } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it, vi } from 'vitest'
import { AppTechCacheService } from '../../cache.service'
import { AppTechCacheOpaqueService } from '../opaque.cache'

function createOpaque(getDel: (key: string) => Promise<string | null>) {
  const redisService = { getClient: () => ({ getDel }) }
  const cacheService = new AppTechCacheService(redisService as never)
  return { cacheService, opaque: new AppTechCacheOpaqueService(cacheService) }
}

describe('opaque.cache：take 严格区分缺失与基础设施故障', () => {
  it('state 存在 → 返回解包后的字符串并带 scope 命名空间', async () => {
    const getDel = vi.fn(async (key: string) => {
      expect(key).toContain('SERVER_STATE:UNLOCK')
      return JSON.stringify({ v: 'server-state', ttl: 30, start: 1, t: 'AUTH' })
    })
    const { opaque } = createOpaque(getDel)

    await expect(opaque.takeOpaqueServerStateCache('alice', 'device-1', 'unlock')).resolves.toBe(
      'server-state',
    )
  })

  it('键缺失 → null（调用方按 state 缺失返回 40103）', async () => {
    const { opaque } = createOpaque(async () => null)
    await expect(opaque.takeOpaqueServerStateCache('alice', 'device-1')).resolves.toBeNull()
  })

  it('redis 错误 / 超时 → 抛 CacheError(50002)，不伪装成 null/40103', async () => {
    const getDel = vi.fn(async () => {
      throw new Error('ECONNRESET')
    })
    const { opaque } = createOpaque(getDel)

    const error = await opaque
      .takeOpaqueServerStateCache('alice', 'device-1')
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(WalnutAdminExceptionCacheError)
    expect((error as WalnutAdminExceptionCacheError).getResponse()).toMatchObject({
      errCode: 50002,
    })
  })

  it('损坏 JSON → 抛 CacheError(50002)（已消费的键不可恢复，按基础设施/数据损坏处理）', async () => {
    const { opaque } = createOpaque(async () => '{not-json')
    await expect(opaque.takeOpaqueServerStateCache('alice', 'device-1')).rejects.toBeInstanceOf(
      WalnutAdminExceptionCacheError,
    )
  })

  it('通用 take() 保持旧语义：Redis 错误返回 null（不扩大影响面）', async () => {
    const { cacheService } = createOpaque(async () => {
      throw new Error('redis down')
    })
    await expect(cacheService.take('k')).resolves.toBeNull()
  })
})
