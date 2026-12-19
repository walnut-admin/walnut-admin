/**
 * 单飞：同一 JS realm 内「同一时刻只跑一个任务，并发调用复用同一个 Promise」。
 *
 * - 成功 / 失败后自动释放，下一次 `run` 重新执行（失败可重试）；
 * - `invalidate()` 使在途任务与旧调用方解绑：新调用立刻开新任务，旧结果不再被采用；
 * - `flush()` 等待所有已启动任务 settle（吞掉 rejection —— 调用方通过 `run` 观察错误）；
 * - `generation` 每次 `invalidate()` 递增，供上层做「旧结果作废」判定。
 *
 * 不是互斥锁、不跨标签页 / 进程；跨实例串行用 `RefreshLockPort`。
 */
export interface SingleFlight<T> {
  run: (task: () => Promise<T>) => Promise<T>
  /** 让当前在途任务不再是「当前任务」；新 `run` 会重新执行。已在途的任务继续跑完，但不影响新任务。 */
  invalidate: () => void
  /** 等待所有在途任务 settle（不抛出）。 */
  flush: () => Promise<void>
  readonly pending: boolean
  readonly generation: number
}

export function createSingleFlight<T>(): SingleFlight<T> {
  let flight: Promise<T> | null = null
  let generation = 0
  const active = new Set<Promise<T>>()

  function run(task: () => Promise<T>): Promise<T> {
    if (flight !== null) return flight

    // 用 holder 规避 TS 对「闭包内引用自身 const」的 used-before-assigned 误报。
    const holder: { promise: Promise<T> } = { promise: Promise.resolve() as unknown as Promise<T> }
    holder.promise = (async () => {
      try {
        return await task()
      } finally {
        if (flight === holder.promise) flight = null
        active.delete(holder.promise)
      }
    })()
    flight = holder.promise
    active.add(holder.promise)
    return holder.promise
  }

  function invalidate(): void {
    generation += 1
    flight = null
  }

  async function flush(): Promise<void> {
    while (active.size > 0) {
      // allSettled 不抛：任务失败由单飞调用方自己观察。
      await Promise.allSettled([...active])
    }
  }

  return {
    run,
    invalidate,
    flush,
    get pending() {
      return flight !== null
    },
    get generation() {
      return generation
    },
  }
}
