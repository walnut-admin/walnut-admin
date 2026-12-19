import { describe, expect, it } from 'vitest'
import { deferred } from './__tests__/fakes'
import { createSingleFlight } from './singleflight'

describe('createSingleFlight', () => {
  it('coalesces concurrent calls into one task and shares the result', async () => {
    const flight = createSingleFlight<string>()
    const gate = deferred<void>()
    let runs = 0
    const task = async () => {
      runs += 1
      await gate.promise
      return 'ok'
    }

    const first = flight.run(task)
    const second = flight.run(task)
    const third = flight.run(task)
    expect(first).toBe(second)
    expect(second).toBe(third)
    expect(runs).toBe(1)
    expect(flight.pending).toBe(true)

    gate.resolve()
    await expect(Promise.all([first, second, third])).resolves.toEqual(['ok', 'ok', 'ok'])
    expect(flight.pending).toBe(false)
  })

  it('releases after failure: all waiters reject and the next run retries', async () => {
    const flight = createSingleFlight<string>()
    let runs = 0
    const failing = flight.run(async () => {
      runs += 1
      throw new Error('boom')
    })
    const second = flight.run(async () => 'never')
    await expect(failing).rejects.toThrow('boom')
    await expect(second).rejects.toThrow('boom')
    expect(runs).toBe(1)

    await expect(flight.run(async () => 'recovered')).resolves.toBe('recovered')
    expect(runs).toBe(1)
  })

  it('flush waits for in-flight work, swallows rejections, and allows retry afterwards', async () => {
    const flight = createSingleFlight<string>()
    const gate = deferred<void>()
    let settled = false
    const pending = flight.run(async () => {
      await gate.promise
      settled = true
      throw new Error('failed after gate')
    })
    pending.catch(() => undefined)

    let flushed = false
    const flushing = flight.flush().then(() => {
      flushed = true
    })
    await Promise.resolve()
    expect(flushed).toBe(false)

    gate.resolve()
    await flushing
    expect(settled).toBe(true)
    expect(flushed).toBe(true)
    expect(flight.pending).toBe(false)

    await expect(flight.run(async () => 'retry')).resolves.toBe('retry')
  })

  it('invalidate starts a new flight for new callers; old result is not adopted; generation increments', async () => {
    const flight = createSingleFlight<string>()
    const oldGate = deferred<string>()
    const oldRun = flight.run(() => oldGate.promise)
    expect(flight.generation).toBe(0)

    flight.invalidate()
    expect(flight.generation).toBe(1)
    expect(flight.pending).toBe(false)

    const newRun = flight.run(async () => 'new')
    expect(newRun).not.toBe(oldRun)
    await expect(newRun).resolves.toBe('new')

    oldGate.resolve('old')
    await expect(oldRun).resolves.toBe('old')
    expect(flight.pending).toBe(false)
  })

  it('flush also waits for invalidated tasks that are still running', async () => {
    const flight = createSingleFlight<string>()
    const oldGate = deferred<string>()
    const oldRun = flight.run(() => oldGate.promise)
    oldRun.catch(() => undefined)
    flight.invalidate()
    await flight.run(async () => 'new')

    let flushed = false
    const flushing = flight.flush().then(() => {
      flushed = true
    })
    await Promise.resolve()
    expect(flushed).toBe(false)
    oldGate.resolve('old')
    await flushing
    expect(flushed).toBe(true)
  })
})
