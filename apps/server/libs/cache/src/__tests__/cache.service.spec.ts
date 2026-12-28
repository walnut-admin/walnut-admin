import type { IWalnutAdminCacheListRequest } from '../cache-list.types'
import type { AppTechRedisService } from '../redis/redis.service'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AppTechCacheService } from '../cache.service'

/**
 * F-27（CQ-011）：`getAllCacheData` 的 Bull 键过滤此前写在**摊平之前**
 * （`key.includes('BULL')`）—— node-redis v5 的 `scanIterator` 按批产出 `string[]`，
 * 数组上的 `includes` 是「整元素全等」判断，永远不命中 ⇒ Bull 队列键混进 MGET，
 * 缓存监控列表/日志失真（269-279 的 delByPattern 早已按批量形态摊平，此处漏改）。
 *
 * 本用例从公开入口 `list()` 打进去，钉住两件事：
 * 1. 批量数组里的 BULL 键被逐键过滤（不是整批放过、也不是整批丢弃）；
 * 2. 空批 / 非 BULL 键不受影响（不出现 undefined 混进 MGET 参数）。
 */

interface ICacheEntry {
  key: string
  payload: string
}

/** 造一个 node-redis v5 形态的假 client：scanIterator 依批产出 string[] */
function createRedisStub(batches: string[][], entries: ICacheEntry[]) {
  const payloadOf = (key: string) => {
    const found = entries.find((entry) => entry.key === key)
    return found === undefined ? null : found.payload
  }

  const mGet = vi.fn(async (keys: string[]) => keys.map((key) => payloadOf(key)))
  const get = vi.fn(async (key: string) => payloadOf(key))
  const unlink = vi.fn(async (keys: string | string[]) => (Array.isArray(keys) ? keys.length : 1))

  const client = {
    // 与 node-redis v5 一致：每轮 yield 一批 string[]（含空批）
    async *scanIterator() {
      for (const batch of batches) {
        yield batch
      }
    },
    mGet,
    get,
    unlink,
  }

  const redisService = { getClient: () => client } as unknown as AppTechRedisService

  return { service: new AppTechCacheService(redisService), mGet, get, unlink }
}

function listPayload(): IWalnutAdminCacheListRequest {
  return {
    sort: [],
    filters: [],
    page: { page: 1, pageSize: 10 },
  }
}

function cacheValue(value: unknown, type = WalnutAdminConstAppCacheType.CONTROLLER) {
  return JSON.stringify({ v: value, ttl: 0, start: Date.now(), t: type })
}

describe('cache list：Bull 键过滤（F-27）', () => {
  it('批量数组里的 BULL 键被逐键过滤掉，不进入 MGET', async () => {
    const normalKey = 'WALNUT_CACHE_USER:1'
    const bullKey = 'WALNUT_CACHE_BULL:email:1'

    const { service, mGet } = createRedisStub(
      // 一个批次里同时含普通键与 Bull 键（修复前整批既没过滤、又靠 includes 判断失败）
      [[normalKey, bullKey]],
      [{ key: normalKey, payload: cacheValue({ id: 1 }) }],
    )

    const result = await service.list(listPayload())

    // MGET 只收到普通键 —— Bull 键在进批之前就被过滤掉
    expect(mGet).toHaveBeenCalledTimes(1)
    expect(mGet.mock.calls[0]?.[0]).toEqual([normalKey])

    // 列表输出同样不含 Bull 键
    expect(result.total).toBe(1)
    expect(result.data.map((row) => row.key)).toEqual(['USER:1'])
  })

  it('多批次 + 空批：每批各自摊平过滤，空批不塞 undefined 进 MGET', async () => {
    const keyA = 'WALNUT_CACHE_A'
    const keyB = 'WALNUT_CACHE_B'
    const bullA = 'WALNUT_CACHE_BULL:phone:1'
    const bullB = 'WALNUT_CACHE_BULL:email:2'

    const { service, mGet } = createRedisStub(
      [[], [keyA, bullA], [], [bullB, keyB], []],
      [
        { key: keyA, payload: cacheValue('a') },
        { key: keyB, payload: cacheValue('b') },
      ],
    )

    const result = await service.list(listPayload())

    const requested = mGet.mock.calls.flatMap((call) => call[0])
    expect(requested).toEqual([keyA, keyB])
    expect(requested.every((key) => typeof key === 'string' && !key.includes('BULL'))).toBe(true)
    expect(result.total).toBe(2)
    expect(result.data.map((row) => row.key).sort()).toEqual(['A', 'B'])
  })

  it('整批都是 Bull 键时不会为这一批发 MGET（过滤后为空即跳过）', async () => {
    const { service, mGet } = createRedisStub(
      [['WALNUT_CACHE_BULL:email:1', 'WALNUT_CACHE_BULL:phone:2']],
      [],
    )

    const result = await service.list(listPayload())

    expect(mGet).not.toHaveBeenCalled()
    expect(result.total).toBe(0)
    expect(result.data).toEqual([])
  })
})

describe('cache 受保护键前缀：monitor clear / 单条删除跳过 AUTH:INTENT:*', () => {
  const intentLogicalKey = `${WalnutAdminConstAppCacheKeys.AUTH_INTENT}:abc123:STATE`
  const normalLogicalKey = 'USER:1'

  it('assertDeletable 拒绝逻辑键落在 AUTH:INTENT: 前缀内（即使缓存信封是普通类型）', async () => {
    const { service, get } = createRedisStub(
      [],
      [
        {
          key: `WALNUT_CACHE_${intentLogicalKey}`,
          payload: cacheValue({ state: 'PENDING' }),
        },
      ],
    )

    await expect(service.assertDeletable(intentLogicalKey)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
    // 业务码仍是 40099（受控 400），而不是 50000
    const error = await service.assertDeletable(intentLogicalKey).catch((caught: unknown) => caught)
    expect((error as WalnutAdminExceptionRequestDataError).getResponse()).toMatchObject({
      errCode: WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    })
    // 前缀判定先于 Redis 读取：受保护键不产生额外的 GET
    expect(get).not.toHaveBeenCalled()
  })

  it('assertDeletable 对普通键仍按缓存类型放行', async () => {
    const { service } = createRedisStub(
      [],
      [
        {
          key: `WALNUT_CACHE_${normalLogicalKey}`,
          payload: cacheValue({ id: 1 }),
        },
      ],
    )

    await expect(service.assertDeletable(normalLogicalKey)).resolves.toBeUndefined()
  })

  it('clear() 只删普通键，AUTH:INTENT:* 原样保留（完整 Redis 键含前缀）', async () => {
    const intentFullKey = `WALNUT_CACHE_${intentLogicalKey}`
    const normalFullKey = `WALNUT_CACHE_${normalLogicalKey}`

    const { service, unlink } = createRedisStub(
      [[intentFullKey, normalFullKey]],
      [
        { key: intentFullKey, payload: cacheValue({ state: 'PENDING' }) },
        { key: normalFullKey, payload: cacheValue({ id: 1 }) },
      ],
    )

    await expect(service.clear()).resolves.toBe(true)
    expect(unlink).toHaveBeenCalledTimes(1)
    expect(unlink).toHaveBeenCalledWith([normalFullKey])
  })

  it('clear() 保护 raw 整数 AUTH:USER:VERSION（无 t 信封也不能删，否则现有会话全部 40120）', async () => {
    const versionFullKey = 'WALNUT_CACHE_AUTH:USER:VERSION:user-1'
    const normalFullKey = 'WALNUT_CACHE_SYS:LANG:LIST:PUBLIC'

    const { service, unlink } = createRedisStub(
      [[versionFullKey, normalFullKey]],
      [
        { key: versionFullKey, payload: '3' },
        { key: normalFullKey, payload: cacheValue({ id: 1 }) },
      ],
    )

    await expect(service.clear()).resolves.toBe(true)
    expect(unlink).toHaveBeenCalledTimes(1)
    expect(unlink).toHaveBeenCalledWith([normalFullKey])
  })
})

describe('cache claimIncreasingCounter：TOTP 时间步原子 CAS', () => {
  it('走 Lua eval，键加缓存前缀，参数为 value / ttl；返回 true/false 映射', async () => {
    const evalMock = vi.fn(async () => 1)
    const service = new AppTechCacheService({
      getClient: () => ({ eval: evalMock }),
    } as unknown as AppTechRedisService)

    await expect(service.claimIncreasingCounter('AUTH:MFA:TOTP_STEP:u1:f1', 99, 180)).resolves.toBe(
      true,
    )
    expect(evalMock).toHaveBeenCalledTimes(1)
    const [script, options] = evalMock.mock.calls[0] as unknown as [
      string,
      { keys: string[]; arguments: string[] },
    ]
    expect(script).toContain("redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])")
    expect(script).toContain('tonumber(ARGV[1]) <= parsed')
    expect(options.keys).toEqual([`WALNUT_CACHE_AUTH:MFA:TOTP_STEP:u1:f1`])
    expect(options.arguments).toEqual(['99', '180'])

    evalMock.mockResolvedValueOnce(0)
    await expect(service.claimIncreasingCounter('k', 1, 1)).resolves.toBe(false)
  })

  it('非法 value（非安全整数）或 ttl ≤ 0 直接抛错且不调用 Redis', async () => {
    const evalMock = vi.fn()
    const service = new AppTechCacheService({
      getClient: () => ({ eval: evalMock }),
    } as unknown as AppTechRedisService)

    await expect(service.claimIncreasingCounter('k', 1.5, 60)).rejects.toBeInstanceOf(RangeError)
    await expect(service.claimIncreasingCounter('k', 1, 0)).rejects.toBeInstanceOf(RangeError)
    expect(evalMock).not.toHaveBeenCalled()
  })
})
