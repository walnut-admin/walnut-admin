/**
 * 同步随机数池（OPAQUE 的 wasm glue 在协议步进里同步调用 getRandomValues）。
 *
 * 小程序只有异步 `wx.getRandomValues`；按 spike §3.2，认证动作前异步预取 8 KiB 池，
 * wasm 的同步调用从池里切片。耗尽 / 预取失败一律 fail-closed 抛错（不退 Math.random）。
 * 池余量低于低水位时后台补充，下一次 `ensureCapacity` 会等待补池完成。
 */

export interface WxRandomHost {
  /** 异步取 length 字节随机数；失败返回 null（不抛）。 */
  getRandomValues: (length: number) => Promise<Uint8Array | null>
}

export class RandomPoolError extends Error {
  readonly code: 'RANDOM_UNAVAILABLE' | 'RANDOM_EXHAUSTED'

  constructor(code: 'RANDOM_UNAVAILABLE' | 'RANDOM_EXHAUSTED', message: string) {
    super(message)
    this.name = 'RandomPoolError'
    this.code = code
  }
}

export interface RandomPoolOptions {
  /** 每次预取字节数（默认 8 KiB）。 */
  poolSize?: number
  /** 剩余低于该值触发后台补充（默认 512 B）。 */
  lowWater?: number
}

export interface SyncRandomSource {
  /** 确保池中至少有 needed 字节（不足则等待补池；仍失败则抛错）。 */
  ensureCapacity: (needed?: number) => Promise<void>
  /** 同步消费字节；池不足 / 不可用抛 RandomPoolError。 */
  fillRandom: (view: ArrayBufferView) => void
}

export function createSyncRandomSource(
  host: WxRandomHost,
  options: RandomPoolOptions = {},
): SyncRandomSource {
  const poolSize = Math.max(256, options.poolSize ?? 8192)
  const lowWater = Math.max(64, options.lowWater ?? 512)

  let pool: Uint8Array | null = null
  let offset = 0
  let refillPromise: Promise<void> | null = null
  let backgroundRefill: Promise<void> | null = null

  function available(): number {
    return pool === null ? 0 : pool.length - offset
  }

  async function refill(): Promise<void> {
    const next = await host.getRandomValues(poolSize)
    if (next === null || next.length < poolSize) {
      throw new RandomPoolError('RANDOM_UNAVAILABLE', '[miniapp] wx.getRandomValues unavailable')
    }
    pool = next
    offset = 0
  }

  async function ensureCapacity(needed = 512): Promise<void> {
    const target = Math.max(1, needed)
    if (available() >= target) return

    if (backgroundRefill !== null) {
      await backgroundRefill.catch(() => undefined)
      if (available() >= target) return
    }

    refillPromise ??= refill().finally(() => {
      refillPromise = null
    })
    await refillPromise

    if (available() < target) {
      throw new RandomPoolError(
        'RANDOM_EXHAUSTED',
        '[miniapp] random pool has insufficient bytes after refill',
      )
    }
  }

  function fillRandom(view: ArrayBufferView): void {
    const target = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
    if (target.byteLength === 0) return

    if (pool === null || available() < target.byteLength) {
      throw new RandomPoolError(
        'RANDOM_EXHAUSTED',
        '[miniapp] random pool exhausted; await ensureCapacity before OPAQUE operations',
      )
    }

    target.set(pool.subarray(offset, offset + target.byteLength))
    offset += target.byteLength

    if (available() < lowWater && refillPromise === null && backgroundRefill === null) {
      backgroundRefill = refill()
        .catch(() => undefined)
        .finally(() => {
          backgroundRefill = null
        })
    }
  }

  return { ensureCapacity, fillRandom }
}
