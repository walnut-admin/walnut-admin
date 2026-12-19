import type { ClockPort, SignMaterialProvider } from './ports'
import type { AuthEvent, SignMaterial } from './types'

export interface SignMaterialCoordinatorOptions<TMaterial extends SignMaterial> {
  provider: SignMaterialProvider<TMaterial>
  clock?: ClockPort
  /** 提前量：`expiresAt <= now + skewMs` 即视为不可用（native 60s）。 */
  skewMs?: number
  onEvent?: (event: AuthEvent) => void
}

export interface SignMaterialCoordinator<TMaterial extends SignMaterial = SignMaterial> {
  /** 命中可用材料直接返回；否则单飞签发。`force` 作废旧材料与旧在途结果后重签。 */
  ensure: (options?: { force?: boolean }) => Promise<TMaterial>
  /** 40112 后调用：清材料 + 使在途签发作废（不自动重签；由下一次 `ensure` 重签）。 */
  invalidate: () => Promise<void>
  read: () => TMaterial | null
  isUsable: (material: TMaterial | null, now?: number) => boolean
  /** 等待在途签发 settle（不抛出）。 */
  flush: () => Promise<void>
  readonly pending: boolean
}

/** 旧在途签发因 `invalidate()` / `clearSession()` 作废时对其等待者抛出。 */
export class SignMaterialInvalidatedError extends Error {
  readonly code = 'SIGN_MATERIAL_INVALIDATED' as const

  constructor(message = 'sign material was invalidated before issuance finished') {
    super(message)
    this.name = 'SignMaterialInvalidatedError'
  }
}

/** 纯函数：默认可用性判定 —— 无 `expiresAt` 视为可用（opaque 材料），否则 `expiresAt > now + skewMs`。 */
export function isSignMaterialUsable(
  material: SignMaterial | null | undefined,
  now: number,
  skewMs = 0,
): boolean {
  if (material === null || material === undefined) return false
  if (typeof material.expiresAt !== 'number' || !Number.isFinite(material.expiresAt)) return true
  return material.expiresAt > now + skewMs
}

/**
 * 签名材料协调器：单飞 + TTL skew + force + generation。`force` 递增 generation 并让新 flight
 * 先 `clear()` 再 `issue()`；旧在途结果不落盘 / 不返回；被 `invalidate()` 作废的等待者抛
 * `SignMaterialInvalidatedError`（仍被 force 接管的旧等待者改随新 flight）。
 */
export function createSignMaterialCoordinator<TMaterial extends SignMaterial>(
  options: SignMaterialCoordinatorOptions<TMaterial>,
): SignMaterialCoordinator<TMaterial> {
  const { provider } = options
  const now = options.clock?.now ?? (() => Date.now())
  const skewMs = options.skewMs ?? 0
  const emit = options.onEvent

  let generation = 0
  let inflight: { generation: number; promise: Promise<TMaterial> } | null = null
  let latest: { generation: number; material: TMaterial } | null = null
  const active = new Set<Promise<TMaterial>>()

  // clear 串行链：invalidate() 与 force 的 clearFirst 都经 runClear；非 force ensure 在 clear
  // 仍在途时等待，避免「invalidate 的迟到 clear 抹掉并发 ensure 刚签发/落盘的新材料」。
  let clearTail: Promise<void> = Promise.resolve()
  let clearInFlight: Promise<void> | null = null

  function runClear(): Promise<void> {
    const clear = clearTail.then(
      () => provider.clear(),
      () => provider.clear(),
    )
    clearTail = clear.then(
      () => undefined,
      () => undefined,
    )
    clearInFlight = clear
    return clear
  }

  async function awaitClearInFlight(): Promise<void> {
    while (clearInFlight !== null) {
      const current = clearInFlight
      try {
        await current
      } catch {
        // clear 失败由发起它的 invalidate / force 传播；等待者只负责等队列收敛。
      } finally {
        if (clearInFlight === current) clearInFlight = null
      }
    }
  }

  function isUsable(material: TMaterial | null, at = now()): boolean {
    if (material === null) return false
    if (provider.isUsable) return provider.isUsable(material, at, skewMs)
    return isSignMaterialUsable(material, at, skewMs)
  }

  function startFlight(force: boolean, gen: number, clearFirst: boolean): Promise<TMaterial> {
    const flight: { generation: number; promise: Promise<TMaterial> } = {
      generation: gen,
      promise: Promise.resolve() as unknown as Promise<TMaterial>,
    }

    const promise = (async (): Promise<TMaterial> => {
      try {
        if (clearFirst) {
          const clear = runClear()
          try {
            await clear
          } finally {
            if (clearInFlight === clear) clearInFlight = null
          }
        }
        const material = await provider.issue({ force })

        if (gen !== generation) {
          // 被更新一代的 force 取代 / 被 invalidate 作废：绝不落盘本结果。
          if (inflight !== null) return await inflight.promise
          if (latest !== null && latest.generation > gen) return latest.material
          throw new SignMaterialInvalidatedError()
        }

        await provider.persist(material)

        if (gen !== generation) {
          // persist 期间被作废：把已写入的旧材料清掉，避免脏值残留。
          await provider.clear()
          if (inflight !== null) return await inflight.promise
          if (latest !== null && latest.generation > gen) return latest.material
          throw new SignMaterialInvalidatedError()
        }

        latest = { generation: gen, material }
        emit?.({ type: 'sign-material:issued', expiresAt: material.expiresAt ?? null })
        return material
      } finally {
        if (inflight === flight) inflight = null
      }
    })()

    flight.promise = promise
    inflight = flight
    active.add(promise)
    void promise.then(
      () => active.delete(promise),
      () => active.delete(promise),
    )
    return promise
  }

  async function ensure(ensureOptions: { force?: boolean } = {}): Promise<TMaterial> {
    if (ensureOptions.force === true) {
      generation += 1
      latest = null
      // 新 flight 在 issue 前先 clear；旧在途调用方会跟随这个新 flight。
      return startFlight(true, generation, true)
    }

    // 若 invalidate / 其它 force 的 clear 尚未结束：先等它完成，再读缓存 / 启动签发。
    // 否则迟到的 clear 会在 persist 之后把新材料清掉（A6）。
    if (clearInFlight !== null) await awaitClearInFlight()

    if (inflight !== null) return inflight.promise

    const existing = provider.read()
    if (existing !== null && isUsable(existing)) return existing

    return startFlight(false, generation, false)
  }

  async function invalidate(): Promise<void> {
    const had = inflight !== null || provider.read() !== null
    generation += 1
    inflight = null
    latest = null
    const clear = runClear()
    try {
      await clear
    } finally {
      if (clearInFlight === clear) clearInFlight = null
    }
    // 没有材料也没有在途签发时（如首次 login）不制造无意义事件。
    if (had) emit?.({ type: 'sign-material:invalidated' })
  }

  async function flush(): Promise<void> {
    while (active.size > 0) {
      await Promise.allSettled([...active])
    }
  }

  return {
    ensure,
    invalidate,
    read: () => provider.read(),
    isUsable,
    flush,
    get pending() {
      return inflight !== null
    },
  }
}
