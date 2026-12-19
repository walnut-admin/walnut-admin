import type { WxRandomHost } from './random-pool'
import { describe, expect, it, vi } from 'vitest'
import { createSyncRandomSource, RandomPoolError } from './random-pool'

function hostOf(chunks: Array<Uint8Array | null>): WxRandomHost & { calls: number[] } {
  let index = 0
  const calls: number[] = []
  return {
    calls,
    async getRandomValues(length: number) {
      calls.push(length)
      const next = chunks[index] ?? null
      index += 1
      return next
    },
  }
}

describe('createSyncRandomSource（wx.getRandomValues 预取池）', () => {
  it('ensureCapacity 预取整池；fillRandom 同步切片并按序消费', async () => {
    const chunk = Uint8Array.from({ length: 1024 }, (_, index) => index % 251)
    const host = hostOf([chunk])
    const source = createSyncRandomSource(host, { poolSize: 1024, lowWater: 64 })

    await source.ensureCapacity(128)
    expect(host.calls).toEqual([1024])

    const first = new Uint8Array(16)
    source.fillRandom(first)
    expect(Array.from(first)).toEqual(Array.from(chunk.subarray(0, 16)))

    const second = new Uint8Array(32)
    source.fillRandom(second)
    expect(Array.from(second)).toEqual(Array.from(chunk.subarray(16, 48)))
  })

  it('未预取 / 超出池余量时同步 fail-closed（不退回 Math.random）', async () => {
    const host = hostOf([Uint8Array.from({ length: 256 }, () => 7)])
    const source = createSyncRandomSource(host, { poolSize: 256, lowWater: 1 })

    expect(() => source.fillRandom(new Uint8Array(1))).toThrowError(RandomPoolError)

    await source.ensureCapacity(16)
    source.fillRandom(new Uint8Array(200))
    expect(() => source.fillRandom(new Uint8Array(100))).toThrowError(/exhausted/)
  })

  it('getRandomValues 失败 → ensureCapacity 抛 RANDOM_UNAVAILABLE，恢复后可重试', async () => {
    let fail = true
    const host: WxRandomHost = {
      async getRandomValues(length) {
        return fail ? null : new Uint8Array(length).fill(1)
      },
    }
    const source = createSyncRandomSource(host, { poolSize: 512 })

    await expect(source.ensureCapacity(128)).rejects.toMatchObject({ code: 'RANDOM_UNAVAILABLE' })
    fail = false
    await expect(source.ensureCapacity(128)).resolves.toBeUndefined()
    const view = new Uint8Array(8)
    source.fillRandom(view)
    expect(Array.from(view)).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
  })

  it('低水位后台补充：下一次 ensureCapacity 等待补池完成', async () => {
    const resolverCalls: number[] = []
    const host: WxRandomHost = {
      async getRandomValues(length) {
        resolverCalls.push(length)
        return new Uint8Array(length).fill(resolverCalls.length)
      },
    }
    const source = createSyncRandomSource(host, { poolSize: 256, lowWater: 200 })
    const spy = vi.spyOn(host, 'getRandomValues')

    await source.ensureCapacity(16)
    expect(spy).toHaveBeenCalledTimes(1)

    // 消费 100 → 剩余 156 < lowWater 200，触发后台补池
    source.fillRandom(new Uint8Array(100))
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2))

    const next = new Uint8Array(8)
    source.fillRandom(next)
    expect(Array.from(next)).toEqual([2, 2, 2, 2, 2, 2, 2, 2])
  })
})
