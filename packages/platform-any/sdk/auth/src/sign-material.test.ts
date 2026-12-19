import { describe, expect, it } from 'vitest'
import { createFakeSignProvider, deferred } from './__tests__/fakes'
import {
  createSignMaterialCoordinator,
  isSignMaterialUsable,
  SignMaterialInvalidatedError,
} from './index'

const NOW = 1_700_000_000_000
const SKEW = 60_000

function setup(options: Parameters<typeof createFakeSignProvider>[0] = {}) {
  const fake = createFakeSignProvider({
    initial: { signKey: 'cached', signKeyId: 'cached-kid', expiresAt: NOW + 100_000 },
    ...options,
  })
  const events: string[] = []
  const coordinator = createSignMaterialCoordinator({
    provider: fake.provider,
    clock: { now: () => NOW },
    skewMs: SKEW,
    onEvent: (event) => events.push(event.type),
  })
  return { fake, coordinator, events }
}

describe('isSignMaterialUsable', () => {
  it('null is unusable; missing expiresAt is usable; boundary is strict >', () => {
    expect(isSignMaterialUsable(null, NOW, SKEW)).toBe(false)
    expect(isSignMaterialUsable({}, NOW, SKEW)).toBe(true)
    expect(isSignMaterialUsable({ expiresAt: NOW + SKEW }, NOW, SKEW)).toBe(false)
    expect(isSignMaterialUsable({ expiresAt: NOW + SKEW + 1 }, NOW, SKEW)).toBe(true)
  })
})

describe('createSignMaterialCoordinator', () => {
  it('reuses a usable cached material: no issue, no persist, no event', async () => {
    const { fake, coordinator, events } = setup()
    await expect(coordinator.ensure()).resolves.toMatchObject({ signKey: 'cached' })
    expect(fake.issues).toBe(0)
    expect(fake.persisted).toBe(0)
    expect(events).toEqual([])
    expect(coordinator.pending).toBe(false)
  })

  it('re-issues and persists when within skew', async () => {
    const { fake, coordinator, events } = setup({
      initial: { signKey: 'stale', signKeyId: 'stale-kid', expiresAt: NOW + SKEW },
    })
    const material = await coordinator.ensure()
    expect(material).toMatchObject({ signKey: 'key-1', signKeyId: 'kid-1' })
    expect(fake.issues).toBe(1)
    expect(fake.persisted).toBe(1)
    expect(fake.material).toEqual(material)
    expect(events).toEqual(['sign-material:issued'])
  })

  it('coalesces concurrent ensure calls: one issue, all callers receive the same result', async () => {
    const gate = deferred<void>()
    const { fake, coordinator, events } = setup({
      initial: null,
      issue: async () => {
        await gate.promise
        return { signKey: 'issued', signKeyId: 'issued-kid', expiresAt: NOW + 100_000 }
      },
    })
    const calls = Array.from({ length: 5 }, () => coordinator.ensure())
    expect(coordinator.pending).toBe(true)
    gate.resolve()
    const results = await Promise.all(calls)
    expect(results.every((item) => item.signKey === 'issued')).toBe(true)
    expect(fake.issues).toBe(1)
    expect(fake.persisted).toBe(1)
    expect(events).toEqual(['sign-material:issued'])
  })

  it('releases the flight on failure: waiters reject and a later ensure retries', async () => {
    let fail = true
    const { fake, coordinator } = setup({
      initial: null,
      issue: async () => {
        if (fail) throw Object.assign(new Error('40122'), { code: 40122 })
        return { signKey: 'recovered', signKeyId: 'kid-r', expiresAt: NOW + 100_000 }
      },
    })
    const first = coordinator.ensure()
    const second = coordinator.ensure()
    await expect(first).rejects.toMatchObject({ code: 40122 })
    await expect(second).rejects.toMatchObject({ code: 40122 })
    expect(fake.persisted).toBe(0)
    expect(fake.material).toBeNull()
    expect(coordinator.pending).toBe(false)

    fail = false
    await expect(coordinator.ensure()).resolves.toMatchObject({ signKey: 'recovered' })
    expect(fake.issues).toBe(2)
    expect(fake.persisted).toBe(1)
  })

  it('force=true clears old material before issuing; a failed force does not return the old value', async () => {
    const { fake, coordinator } = setup({
      issue: async () => {
        throw new Error('issue failed')
      },
    })
    await expect(coordinator.ensure({ force: true })).rejects.toThrow('issue failed')
    expect(fake.calls).toEqual(['clear', 'issue:force'])
    expect(fake.material).toBeNull()
    expect(coordinator.read()).toBeNull()
  })

  it('force while an issue is in flight: old result is not persisted; old waiters follow the new flight', async () => {
    const oldGate = deferred<void>()
    const newGate = deferred<void>()
    let call = 0
    const { fake, coordinator, events } = setup({
      initial: null,
      issue: async () => {
        call += 1
        if (call === 1) {
          await oldGate.promise
          return { signKey: 'old-key', signKeyId: 'old-kid', expiresAt: NOW + 100_000 }
        }
        await newGate.promise
        return { signKey: 'new-key', signKeyId: 'new-kid', expiresAt: NOW + 200_000 }
      },
    })

    const oldWait = coordinator.ensure()
    const newWait = coordinator.ensure({ force: true })
    newGate.resolve()
    await expect(newWait).resolves.toMatchObject({ signKey: 'new-key' })
    oldGate.resolve()

    await expect(oldWait).resolves.toMatchObject({ signKey: 'new-key' })
    expect(fake.persisted).toBe(1)
    expect(fake.material?.signKey).toBe('new-key')
    expect(events).toEqual(['sign-material:issued'])
  })

  it('invalidate clears material and voids in-flight issuance; waiters get SignMaterialInvalidatedError', async () => {
    const gate = deferred<void>()
    const { fake, coordinator, events } = setup({
      initial: null,
      issue: async () => {
        await gate.promise
        return { signKey: 'late', signKeyId: 'late-kid', expiresAt: NOW + 100_000 }
      },
    })
    const pending = coordinator.ensure()
    await coordinator.invalidate()
    expect(fake.material).toBeNull()
    expect(events).toEqual(['sign-material:invalidated'])

    gate.resolve()
    await expect(pending).rejects.toBeInstanceOf(SignMaterialInvalidatedError)
    expect(fake.persisted).toBe(0)
    expect(fake.material).toBeNull()
    expect(coordinator.pending).toBe(false)

    // A later ensure still issues normally after invalidate.
    fake.setMaterial({ signKey: 'fresh', signKeyId: 'fresh-kid', expiresAt: NOW + 100_000 })
    await expect(coordinator.ensure()).resolves.toMatchObject({ signKey: 'fresh' })
  })

  it('invalidate during persist clears the written stale material and rejects with invalidated', async () => {
    const persistGate = deferred<void>()
    const { fake, coordinator } = setup({
      initial: null,
      issue: async () => ({ signKey: 'late-persist', signKeyId: 'kid', expiresAt: NOW + 100_000 }),
      persist: async () => {
        await persistGate.promise
      },
    })
    const pending = coordinator.ensure()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await coordinator.invalidate()
    persistGate.resolve()
    await expect(pending).rejects.toBeInstanceOf(SignMaterialInvalidatedError)
    expect(fake.material).toBeNull()
  })

  it('flush waits for in-flight issuance without throwing', async () => {
    const gate = deferred<void>()
    const { coordinator } = setup({
      initial: null,
      issue: async () => {
        await gate.promise
        throw new Error('late failure')
      },
    })
    const pending = coordinator.ensure()
    pending.catch(() => undefined)
    let flushed = false
    const flushing = coordinator.flush().then(() => {
      flushed = true
    })
    await Promise.resolve()
    expect(flushed).toBe(false)
    gate.resolve()
    await flushing
    expect(flushed).toBe(true)
    await expect(pending).rejects.toThrow('late failure')
  })
})
