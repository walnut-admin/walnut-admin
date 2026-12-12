import type { ISessionKeyStorage } from '@/store/modules/app/session-key-storage'
import { describe, expect, it, vi } from 'vitest'
import { migrateLegacySessionKeyStorage } from '@/store/modules/app/session-key-storage'

const KEY = 'WA__AUTH_SESSION_KEY'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))

  const storage: ISessionKeyStorage = {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, value)
    }),
    removeItem: vi.fn((key: string) => {
      data.delete(key)
    }),
  }

  return { storage, data }
}

describe('sessionKey 从 localStorage 迁到 sessionStorage', () => {
  it('同一标签页刷新可恢复：legacy 值复制到 sessionStorage 后删除 localStorage', () => {
    const local = memoryStorage({ [KEY]: '{"v":"legacy-key","_v":"0.0.0","e":null}' })
    const session = memoryStorage()
    const onMigrated = vi.fn()
    const legacyValue = local.storage.getItem(KEY)

    const migrated = migrateLegacySessionKeyStorage({
      local: local.storage,
      session: session.storage,
      key: KEY,
      onMigrated,
    })

    expect(migrated).toBe(true)
    expect(session.data.get(KEY)).toBe(legacyValue)
    expect(local.data.has(KEY), 'legacy localStorage 必须删除').toBe(false)
    expect(onMigrated).toHaveBeenCalledTimes(1)
  })

  it('sessionStorage 已有值时只清理 legacy，不覆盖新值（新标签页优先本标签页状态）', () => {
    const local = memoryStorage({ [KEY]: 'legacy' })
    const session = memoryStorage({ [KEY]: 'current' })

    const migrated = migrateLegacySessionKeyStorage({
      local: local.storage,
      session: session.storage,
      key: KEY,
    })

    expect(migrated).toBe(true)
    expect(session.data.get(KEY)).toBe('current')
    expect(local.data.has(KEY)).toBe(false)
  })

  it('没有 legacy 值时不动 sessionStorage', () => {
    const local = memoryStorage()
    const session = memoryStorage()

    expect(
      migrateLegacySessionKeyStorage({
        local: local.storage,
        session: session.storage,
        key: KEY,
      }),
    ).toBe(false)
  })

  it('sessionStorage 不可用时仍删除 legacy（失败方向是要求重登，不是把凭据留在磁盘）', () => {
    const local = memoryStorage({ [KEY]: 'legacy' })
    const session: ISessionKeyStorage = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    }
    const onMigrated = vi.fn()

    const migrated = migrateLegacySessionKeyStorage({
      local: local.storage,
      session,
      key: KEY,
      onMigrated,
    })

    expect(migrated).toBe(true)
    expect(local.data.has(KEY), '即使无法写入 sessionStorage 也不能留下 legacy 凭据').toBe(false)
    expect(onMigrated).toHaveBeenCalledTimes(1)
  })
})
