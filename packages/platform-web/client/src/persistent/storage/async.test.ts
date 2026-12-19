import { StorageError } from '@walnut/storage-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStorageAsync } from './async'

/**
 * 加密存储读取阶段的单条损坏/缺 key 必须按字段隔离为“缺失”，
 * 不能把整个 hydration 变成 blocking fatal；基础设施错误仍保持 fail-closed 上抛。
 */

function createAsyncStorage() {
  const data = new Map<string, string>()
  const storage = {
    get length() {
      return data.size
    },
    clear: vi.fn(async () => {
      data.clear()
    }),
    getItem: vi.fn(async (key: string) => data.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      data.set(key, value)
    }),
    removeItem: vi.fn(async (key: string) => {
      data.delete(key)
    }),
    key: vi.fn((index: number) => [...data.keys()][index] ?? null),
  }
  return { storage, data }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('useAppStorageAsync：损坏字段隔离（P1-1）', () => {
  it.each(['corrupt', 'missing-key', 'unsupported', 'version'] as const)(
    '%s 读错误 → 返回初始值、移除坏值、重建默认记录，不 reject',
    async (code) => {
      const { storage, data } = createAsyncStorage()
      data.set('broken', 'stale-value')
      const error = new StorageError(code, {
        operation: 'vault-get',
        reason: 'audit-test',
        recordKey: 'broken',
      })
      vi.mocked(storage.getItem).mockRejectedValueOnce(error)

      const state = await useAppStorageAsync('broken', 'initial', {
        usePresetKey: false,
        storage,
      })

      expect(state.value).toBe('initial')
      expect(storage.removeItem).toHaveBeenCalledWith('broken')
      expect(storage.setItem).toHaveBeenCalledTimes(1)
      expect(storage.setItem.mock.calls[0]?.[0]).toBe('broken')
      expect(data.has('broken')).toBe(true)
    },
  )

  it('unavailable 等基础设施错误仍上抛，不删数据、不覆盖', async () => {
    const { storage, data } = createAsyncStorage()
    data.set('k', 'keep-me')
    vi.mocked(storage.getItem).mockRejectedValueOnce(
      new StorageError('unavailable', { operation: 'vault-get', reason: 'storage-read-failed' }),
    )

    await expect(
      useAppStorageAsync('k', 'initial', { usePresetKey: false, storage }),
    ).rejects.toMatchObject({ code: 'unavailable' })
    expect(storage.removeItem).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(data.get('k')).toBe('keep-me')
  })

  it('普通非 StorageError 仍上抛（不把未知 bug 当损坏吞掉）', async () => {
    const { storage } = createAsyncStorage()
    vi.mocked(storage.getItem).mockRejectedValueOnce(new TypeError('boom'))

    await expect(
      useAppStorageAsync('k', 'initial', { usePresetKey: false, storage }),
    ).rejects.toThrow('boom')
    expect(storage.removeItem).not.toHaveBeenCalled()
  })

  it('坏 JSON 仍走原有“按缺失处理”路径', async () => {
    const { storage, data } = createAsyncStorage()
    data.set('k', '{not-json')
    const state = await useAppStorageAsync('k', 'initial', {
      usePresetKey: false,
      storage,
    })
    expect(state.value).toBe('initial')
    expect(storage.removeItem).toHaveBeenCalledWith('k')
  })
})
