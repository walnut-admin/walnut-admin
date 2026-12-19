import type { KeyringPort, KeyringState } from './keyring'
import { generateAes256Key } from '@walnut/crypto-sdk'
import { describe, expect, it, vi } from 'vitest'
import {
  createGatedKeyFactory,
  createMemoryKeyringPort,
  createSharedKeyringStore,
} from './__tests__/fakes'
import { isStorageError } from './errors'
import { assertKeyringState, Keyring } from './keyring'

async function openRing(
  shared = createSharedKeyringStore(),
  generateKey?: () => Promise<CryptoKey>,
) {
  return Keyring.open({ port: createMemoryKeyringPort(shared), generateKey })
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise
    throw new Error('expected reject')
  } catch (error) {
    expect(isStorageError(error)).toBe(true)
    if (isStorageError(error)) expect(error.code).toBe(code)
  }
}

describe('keyring: non-extractable root key + atomic creation', () => {
  it('first open generates a non-extractable AES-256-GCM key (exportKey fails) and persists kid/generation', async () => {
    const shared = createSharedKeyringStore()
    const keyring = await openRing(shared)
    const state = shared.keyring
    expect(state).not.toBeNull()
    expect(state?.revision).toBe(1)
    expect(state?.nextGeneration).toBe(2)
    expect(state?.keys).toHaveLength(1)
    const entry = state!.keys[0]!
    expect(entry.kid).toBe(state!.currentKid)
    expect(entry.kid).toMatch(/^k1-[0-9a-f]{16}$/)
    expect(entry.generation).toBe(1)
    expect(entry.key.extractable).toBe(false)
    expect(entry.key.type).toBe('secret')
    expect(entry.key.algorithm.name).toBe('AES-GCM')
    expect(keyring.currentKid).toBe(entry.kid)
    expect(keyring.currentKey()).toBe(entry.key)
    expect(keyring.currentGeneration).toBe(1)
    await expect(globalThis.crypto.subtle.exportKey('raw', entry.key)).rejects.toThrow()
  })

  it('re-opening loads the persisted key without generating a new one', async () => {
    const shared = createSharedKeyringStore()
    const first = await openRing(shared)
    const generateKey = vi.fn(async () => generateAes256Key())
    const second = await openRing(shared, generateKey)
    expect(generateKey).not.toHaveBeenCalled()
    expect(second.currentKid).toBe(first.currentKid)
    expect(second.currentKey()).toBe(first.currentKey())
    expect(shared.keyringWrites).toBe(1)
  })

  it('two tabs starting on an empty vault converge on ONE key (atomic createIfAbsent)', async () => {
    const shared = createSharedKeyringStore()
    const { generateKey, candidates, calls } = createGatedKeyFactory()
    const [a, b] = await Promise.all([openRing(shared, generateKey), openRing(shared, generateKey)])
    expect(calls()).toBe(2)
    expect(a.currentKid).toBe(b.currentKid)
    expect(a.currentKey()).toBe(b.currentKey())
    expect(shared.keyring?.keys).toHaveLength(1)
    expect(shared.keyringWrites).toBe(1)
    const winner = shared.keyring!.keys[0]!.key
    expect(candidates.filter((candidate) => candidate === winner)).toHaveLength(1)
  })

  it('malformed persisted state fails closed (corrupt) instead of generating over it', async () => {
    const base = createSharedKeyringStore()
    await openRing(base)
    const valid = base.keyring!
    const broken = [
      { ...valid, revision: 0 },
      { ...valid, currentKid: 'k1-missing' },
      { ...valid, keys: [] },
      { ...valid, nextGeneration: 1 },
      { ...valid, keys: [...valid.keys, { ...valid.keys[0]!, generation: 2 }] },
      {
        ...valid,
        keys: [
          { ...valid.keys[0]!, kid: 'k1-dupe' },
          { ...valid.keys[0]!, kid: 'k1-dupe', generation: 2 },
        ],
      },
      { ...valid, keys: [{ ...valid.keys[0]!, key: { fake: true } }] },
    ]
    for (const candidate of broken) {
      expect(() => assertKeyringState(candidate)).toThrow()
      const shared = createSharedKeyringStore({ keyring: candidate as never })
      await expectCode(openRing(shared), 'corrupt')
    }
  })
})

describe('keyring: generation rotation + retire + zeroization', () => {
  it('rotate creates a new generation/kid, keeps the old key for dual read, and persists', async () => {
    const shared = createSharedKeyringStore()
    const keyring = await openRing(shared)
    const oldKid = keyring.currentKid
    const oldKey = keyring.currentKey()

    const result = await keyring.rotate()
    expect(result.rotated).toBe(true)
    expect(result.generation).toBe(2)
    expect(result.kid).toMatch(/^k2-[0-9a-f]{16}$/)
    expect(keyring.currentKid).toBe(result.kid)
    expect(keyring.currentKid).not.toBe(oldKid)
    expect(keyring.currentKey()).not.toBe(oldKey)
    expect(keyring.currentKey().extractable).toBe(false)
    expect(keyring.getKey(oldKid)).toBe(oldKey)
    expect(keyring.list().map((entry) => entry.generation)).toEqual([1, 2])
    expect(keyring.list().find((entry) => entry.isCurrent)?.kid).toBe(result.kid)
    expect(shared.keyring?.revision).toBe(2)
    expect(shared.keyring?.currentKid).toBe(result.kid)
    expect(shared.keyring?.keys).toHaveLength(2)
    expect(shared.keyring?.nextGeneration).toBe(3)
  })

  it('concurrent rotate from two tabs yields exactly one new generation; loser adopts it', async () => {
    const shared = createSharedKeyringStore()
    const a = await openRing(shared)
    const b = await openRing(shared)
    const [ra, rb] = await Promise.all([a.rotate(), b.rotate()])
    const rotated = [ra, rb].filter((result) => result.rotated)
    const adopted = [ra, rb].filter((result) => !result.rotated)
    expect(rotated).toHaveLength(1)
    expect(adopted).toHaveLength(1)
    expect(ra.kid).toBe(rb.kid)
    expect(a.currentKid).toBe(b.currentKid)
    expect(shared.keyring?.keys).toHaveLength(2)
    expect(shared.keyring?.nextGeneration).toBe(3)
    expect(shared.keyring?.revision).toBe(2)
  })

  it('retire removes a non-current generation; current cannot be retired; unknown kid is idempotent', async () => {
    const shared = createSharedKeyringStore()
    const keyring = await openRing(shared)
    const oldKid = keyring.currentKid
    await keyring.rotate()
    await keyring.retire(oldKid)
    expect(keyring.getKey(oldKid)).toBeUndefined()
    expect(keyring.list()).toHaveLength(1)
    expect(shared.keyring?.keys).toHaveLength(1)
    await expectCode(keyring.retire(keyring.currentKid), 'invalid-input')
    await expect(keyring.retire('k9-unknown')).resolves.toBeUndefined()
    expect(shared.keyring?.revision).toBe(3)
  })

  it('a tab that has not rotated resolves the new kid, and stops resolving a retired kid', async () => {
    const shared = createSharedKeyringStore()
    const a = await openRing(shared)
    const b = await openRing(shared)
    const oldKid = a.currentKid
    const oldKey = a.currentKey()

    const rotation = await a.rotate()
    expect(b.getKey(rotation.kid)).toBeUndefined()
    await expect(b.resolveKey(rotation.kid)).resolves.toBe(a.currentKey())
    expect(b.currentKid).toBe(rotation.kid)
    expect(b.getKey(oldKid)).toBe(oldKey)

    await a.retire(oldKid)
    await expect(b.resolveKey(oldKid)).resolves.toBeUndefined()
    expect(b.getKey(oldKid)).toBeUndefined()
  })

  it('clearMemory drops key handles and disposes the ring (persisted state untouched)', async () => {
    const shared = createSharedKeyringStore()
    const keyring = await openRing(shared)
    keyring.clearMemory()
    expect(() => keyring.currentKey()).toThrow()
    expect(keyring.getKey(keyring.currentKid)).toBeUndefined()
    await expectCode(keyring.rotate(), 'missing-key')
    await expectCode(keyring.refresh(), 'missing-key')
    expect(shared.keyring?.keys).toHaveLength(1)
  })
})

describe('keyring: raw 32-byte key adapter (miniapp, Web default untouched)', () => {
  function rawKey(seed: number): Uint8Array {
    return Uint8Array.from({ length: 32 }, (_, index) => (seed + index) & 0xff)
  }

  it('generateKey may return raw bytes; restore() loads synchronously; rotate keeps both generations', async () => {
    let stored: KeyringState<Uint8Array> | null = null
    const port: KeyringPort<Uint8Array> = {
      load: async () => stored,
      createIfAbsent: async (candidate) => {
        if (stored === null) stored = candidate
        return stored
      },
      replace: async (expectedRevision, next) => {
        if (stored === null || stored.revision !== expectedRevision) return false
        stored = next
        return true
      },
    }
    let seed = 1
    const opened = await Keyring.open<Uint8Array>({
      port,
      generateKey: async () => rawKey(seed),
      randomBytes: () => Uint8Array.from({ length: 8 }, (_, index) => index),
    })
    expect(opened.currentKey()).toBeInstanceOf(Uint8Array)
    expect(opened.currentKey()).toHaveLength(32)
    expect(opened.currentKid).toBe('k1-0001020304050607')
    const firstKey = opened.currentKey()
    const firstKid = opened.currentKid

    // 冷启动：已加载的 state 可同步 restore（不触端口），仍走同一套校验。
    const restored = Keyring.restore<Uint8Array>({ port }, stored!)
    expect(restored.currentKid).toBe(firstKid)
    expect(restored.getKey(firstKid)).toEqual(firstKey)
    expect(restored.getKey('k9-ffffffffffffffff')).toBeUndefined()

    seed = 2
    const rotation = await restored.rotate()
    expect(rotation.rotated).toBe(true)
    expect(rotation.generation).toBe(2)
    expect(restored.currentKid).toBe(rotation.kid)
    expect(restored.getKey(firstKid)).toEqual(firstKey)
    expect(restored.currentKey()).not.toEqual(firstKey)
    const persisted = stored as KeyringState<Uint8Array> | null
    expect(persisted?.keys).toHaveLength(2)
    expect(persisted?.revision).toBe(2)
  })

  it('assertKeyringState accepts raw 32-byte keys but rejects wrong lengths / CryptoKey default still enforced', () => {
    const base = {
      revision: 1,
      currentKid: 'k1-0001020304050607',
      nextGeneration: 2,
      keys: [
        {
          kid: 'k1-0001020304050607',
          generation: 1,
          createdAt: 1,
          key: rawKey(1),
        },
      ],
    }
    expect(assertKeyringState<Uint8Array>(base).keys[0]?.key).toBeInstanceOf(Uint8Array)
    expect(() =>
      assertKeyringState({
        ...base,
        keys: [{ ...base.keys[0]!, key: new Uint8Array(16) }],
      }),
    ).toThrow()
    expect(() =>
      assertKeyringState({
        ...base,
        keys: [{ ...base.keys[0]!, key: { type: 'secret' } }],
      }),
    ).toThrow()
  })

  it('assertKeyringState rejects extractable persisted CryptoKey and nextGeneration gaps', async () => {
    const base = {
      revision: 1,
      currentKid: 'k1-0001020304050607',
      nextGeneration: 2,
      keys: [
        {
          kid: 'k1-0001020304050607',
          generation: 1,
          createdAt: 1,
          key: await generateAes256Key({ extractable: false }),
        },
      ],
    }
    expect(() => assertKeyringState(base)).not.toThrow()

    const extractable = await generateAes256Key({ extractable: true })
    expect(extractable.extractable).toBe(true)
    try {
      assertKeyringState({
        ...base,
        keys: [{ ...base.keys[0]!, key: extractable }],
      })
      throw new Error('expected extractable key to be rejected')
    } catch (error) {
      expect(error).toMatchObject({ code: 'corrupt', reason: 'entry-extractable-key' })
    }

    // 轮换代次必须连续：nextGeneration 只能等于 max(generation)+1。
    for (const [nextGeneration, reason] of [
      [3, 'next-generation-mismatch'],
      [1, 'invalid-next-generation'],
    ] as const) {
      try {
        assertKeyringState({ ...base, nextGeneration })
        throw new Error('expected nextGeneration gap to be rejected')
      } catch (error) {
        expect(error).toMatchObject({ code: 'corrupt', reason })
      }
    }
  })

  it('raw keys are zeroized on retire and clearMemory (best-effort), persisted state untouched', async () => {
    let stored: KeyringState<Uint8Array> | null = null
    const port: KeyringPort<Uint8Array> = {
      load: async () => stored,
      createIfAbsent: async (candidate) => {
        if (stored === null) stored = candidate
        return stored
      },
      replace: async (expectedRevision, next) => {
        if (stored === null || stored.revision !== expectedRevision) return false
        stored = next
        return true
      },
    }
    let seed = 1
    const readStored = (): KeyringState<Uint8Array> | null => stored
    const ring = await Keyring.open<Uint8Array>({
      port,
      generateKey: async () => rawKey(seed++),
      randomBytes: () => Uint8Array.from({ length: 8 }, (_, index) => index),
    })
    const firstKid = ring.currentKid
    const firstKey = ring.currentKey()
    expect(firstKey.some((byte) => byte !== 0)).toBe(true)

    await ring.rotate()
    await ring.retire(firstKid)
    expect(Array.from(firstKey)).toEqual(Array.from({ length: 32 }).fill(0))
    expect(readStored()?.keys).toHaveLength(1)

    const currentKey = ring.currentKey()
    expect(currentKey.some((byte) => byte !== 0)).toBe(true)
    ring.clearMemory()
    expect(Array.from(currentKey)).toEqual(Array.from({ length: 32 }).fill(0))
    expect(readStored()?.keys).toHaveLength(1)
  })
})
