import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWxStorage } from './storage'

/**
 * 适配层的 fail-closed 契约：异常 / 非字符串按无数据处理；写入后回读确认；
 * 删除失败时用 AppService 级 tombstone 遮挡旧值（不能假装删成功）。
 */
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createWxStorage（wx storage fail-closed 适配层）', () => {
  it('读写删走 wx 同步 storage；非字符串 / 空串视为无值', () => {
    const map = new Map<string, unknown>([
      ['normal', 'value'],
      ['object', { a: 1 }],
      ['empty', ''],
    ])
    vi.stubGlobal('wx', {
      getStorageSync: (key: string) => map.get(key) ?? '',
      setStorageSync: (key: string, value: string) => {
        map.set(key, value)
      },
      removeStorageSync: (key: string) => {
        map.delete(key)
      },
    })

    const storage = createWxStorage()

    expect(storage.getItem('normal')).toBe('value')
    expect(storage.getItem('missing')).toBeNull()
    expect(storage.getItem('object')).toBeNull()
    expect(storage.getItem('empty')).toBeNull()

    expect(storage.setItem('next', 'ok')).toBe(true)
    expect(map.get('next')).toBe('ok')
    expect(storage.getItem('next')).toBe('ok')

    storage.removeItem('next')
    expect(map.has('next')).toBe(false)
    expect(storage.getItem('next')).toBeNull()
  })

  it('setStorageSync 抛异常或静默丢弃写入时返回 false（不假装持久化）', () => {
    vi.stubGlobal('wx', {
      getStorageSync: () => '',
      setStorageSync: () => {
        throw new Error('quota exceeded')
      },
      removeStorageSync: () => {},
    })
    expect(createWxStorage().setItem('throw-key', 'v')).toBe(false)

    vi.stubGlobal('wx', {
      getStorageSync: () => '',
      setStorageSync: () => {
        // 宿主静默丢弃：不抛错也不落盘。
      },
      removeStorageSync: () => {},
    })
    expect(createWxStorage().setItem('noop-key', 'v')).toBe(false)
  })

  it('删除失败时 tombstone 遮挡旧值，但不会挡住外部写入的新值', () => {
    const key = 'tombstone:remove-fails'
    const oldValue = 'tombstone-old-value'
    const map = new Map<string, string>([[key, oldValue]])
    vi.stubGlobal('wx', {
      getStorageSync: (k: string) => map.get(k) ?? '',
      // 模拟只读宿主：删除与覆写都失败。
      setStorageSync: () => {
        throw new Error('readonly')
      },
      removeStorageSync: () => {
        throw new Error('denied')
      },
    })

    const storage = createWxStorage()
    expect(storage.getItem(key)).toBe(oldValue)

    storage.removeItem(key)
    // 物理层其实没删掉，但当前 AppService 读不到旧值（fail-closed）。
    expect(map.get(key)).toBe(oldValue)
    expect(storage.getItem(key)).toBeNull()

    // 外部写入不同的新值后立即可见（tombstone 只遮挡被删不掉的旧值）。
    const nextValue = 'tombstone-new-value'
    map.set(key, nextValue)
    expect(storage.getItem(key)).toBe(nextValue)
  })

  it('removeStorageSync 抛异常但覆写空串成功时，也读不到旧值', () => {
    const key = 'tombstone:remove-then-wipe'
    const map = new Map<string, string>([[key, 'old']])
    vi.stubGlobal('wx', {
      getStorageSync: (k: string) => map.get(k) ?? '',
      setStorageSync: (k: string, value: string) => {
        map.set(k, value)
      },
      removeStorageSync: () => {
        throw new Error('denied')
      },
    })

    const storage = createWxStorage()
    storage.removeItem(key)

    expect(map.get(key)).toBe('')
    expect(storage.getItem(key)).toBeNull()
  })
})
