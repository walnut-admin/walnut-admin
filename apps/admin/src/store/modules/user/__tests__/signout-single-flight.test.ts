import { describe, expect, it, vi } from 'vitest'
import { createSignoutSingleFlight } from '../signout-single-flight'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('createSignoutSingleFlight：登出单飞', () => {
  it('登出进行中时并发调用共享同一个 Promise，task 只执行一次', async () => {
    const run = createSignoutSingleFlight()
    const gate = deferred()
    const task = vi.fn(async () => {
      await gate.promise
    })

    const first = run(task)
    const second = run(task)
    const third = run(task)

    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(task).toHaveBeenCalledTimes(1)

    gate.resolve()
    await expect(Promise.all([first, second, third])).resolves.toEqual([
      undefined,
      undefined,
      undefined,
    ])
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('登出结束后闸门复位：下一次登出重新执行', async () => {
    const run = createSignoutSingleFlight()
    const task = vi.fn(async () => undefined)

    await run(task)
    await run(task)

    expect(task).toHaveBeenCalledTimes(2)
  })

  it('登出抛错后闸门也复位，不把后续登出永久卡在失败的 Promise 上', async () => {
    const run = createSignoutSingleFlight()
    const failing = vi.fn(async () => {
      throw new Error('boom')
    })
    const later = vi.fn(async () => undefined)

    await expect(run(failing)).rejects.toThrow('boom')
    await expect(run(later)).resolves.toBeUndefined()

    expect(failing).toHaveBeenCalledTimes(1)
    expect(later).toHaveBeenCalledTimes(1)
  })
})
