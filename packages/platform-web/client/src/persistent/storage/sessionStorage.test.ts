import { beforeEach, describe, expect, it, vi } from 'vitest'
import { asyncSessionStorage, createAsyncSessionStorage } from './sessionStorage'

describe('asyncSessionStorage', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  it('get / set / remove / key / length / clear 委托给 sessionStorage', async () => {
    await asyncSessionStorage.setItem('a', '1')
    await asyncSessionStorage.setItem('b', '2')

    expect(asyncSessionStorage.length).toBe(2)
    expect(asyncSessionStorage.key(0)).not.toBeNull()
    expect(asyncSessionStorage.getItem('a')).toBe('1')

    asyncSessionStorage.removeItem('a')
    expect(asyncSessionStorage.getItem('a')).toBeNull()
    expect(asyncSessionStorage.length).toBe(1)

    asyncSessionStorage.clear()
    expect(asyncSessionStorage.length).toBe(0)
  })

  it('sessionStorage 不可用时退化为内存存储，读写不抛错', async () => {
    const unavailable = createAsyncSessionStorage(() => {
      throw new Error('sessionStorage blocked')
    })

    expect(unavailable.getItem('missing')).toBeNull()

    await unavailable.setItem('key', 'value')
    expect(unavailable.getItem('key')).toBe('value')
    expect(unavailable.length).toBe(1)

    unavailable.removeItem('key')
    expect(unavailable.getItem('key')).toBeNull()
    expect(unavailable.length).toBe(0)
  })

  it('sessionStorage 读写抛错时也走内存兜底', async () => {
    const accessor = vi.fn(
      () =>
        ({
          get length() {
            throw new Error('blocked')
          },
          getItem: () => {
            throw new Error('blocked')
          },
          setItem: () => {
            throw new Error('blocked')
          },
          removeItem: () => {
            throw new Error('blocked')
          },
          clear: () => {
            throw new Error('blocked')
          },
          key: () => {
            throw new Error('blocked')
          },
        }) as unknown as Storage,
    )

    const fallback = createAsyncSessionStorage(accessor)

    await fallback.setItem('k', 'v')
    expect(fallback.getItem('k')).toBe('v')
    expect(fallback.length).toBe(1)
  })
})
