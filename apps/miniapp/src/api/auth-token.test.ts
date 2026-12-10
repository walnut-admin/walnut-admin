import type { AuthStorage } from './auth-token'
import { WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { afterEach, describe, expect, it } from 'vitest'
import { clearKeepAlive, readKeepAlive, writeKeepAlive } from '@/composables/keep-alive'
import {
  clearAuthSession,
  createAuthTokenStore,
  decodeAccessTokenPayload,
  setAuthSession,
} from './auth-token'

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))

  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
      return true
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

const payloadBase64 = 'eyJ1c2VyTmFtZSI6ImFkbWluIiwidXNlcklkIjoidTEifQ'
const unicodePayloadBase64 = 'eyJ1c2VyTmFtZSI6IueuoeeQhuWRmCIsInVzZXJJZCI6InUxIn0'
const token = `header.${payloadBase64}.signature`

afterEach(() => {
  clearAuthSession()
  clearKeepAlive()
})

describe('authTokenStore（wx storage key 用 contract 常量）', () => {
  it('set / get / updateAccessToken / clear', () => {
    const store = createAuthTokenStore(createMemoryStorage())

    expect(store.get()).toBeNull()
    expect(store.getAccessToken()).toBe('')

    store.set({ accessToken: 'at-1', sessionKey: 'sk-1', userName: 'admin' })
    expect(store.get()).toEqual({ accessToken: 'at-1', sessionKey: 'sk-1', userName: 'admin' })
    expect(store.getAccessToken()).toBe('at-1')

    store.updateAccessToken('at-2')
    expect(store.get()).toEqual({ accessToken: 'at-2', sessionKey: 'sk-1', userName: 'admin' })

    store.clear()
    expect(store.get()).toBeNull()
  })

  it('读取 storage 时键名与 contract 的 ACCESS 一致', () => {
    const storage = createMemoryStorage({
      [WalnutAdminConstAppTokenKey.ACCESS]: JSON.stringify({
        accessToken: 'at',
        sessionKey: 'sk',
        userName: 'admin',
      }),
    })
    const store = createAuthTokenStore(storage)

    expect(store.getAccessToken()).toBe('at')
  })

  it('坏 JSON / 缺字段 / 空 token 一律视为未登录', () => {
    for (const raw of [
      'not-json',
      JSON.stringify({ accessToken: '' }),
      JSON.stringify({ accessToken: 'at' }),
      JSON.stringify(null),
    ]) {
      const store = createAuthTokenStore(
        createMemoryStorage({ [WalnutAdminConstAppTokenKey.ACCESS]: raw }),
      )
      expect(store.get()).toBeNull()
    }
  })

  it('存储写失败时退化为内存态：仍可读，clear 后失效', () => {
    const storage: AuthStorage = {
      getItem: () => null,
      setItem: () => false,
      removeItem: () => {},
    }
    const store = createAuthTokenStore(storage)

    store.set({ accessToken: 'at', sessionKey: '', userName: 'u' })
    expect(store.getAccessToken()).toBe('at')

    store.clear()
    expect(store.get()).toBeNull()
  })

  it('外部清除 storage 后 get 立即返回 null（不做模块级会话缓存）', () => {
    // 模拟「退出登录 / 40102 / DevTools 清缓存」绕过 store.clear()、直接清 storage 的场景：
    // 先读一次让任何潜在 memo 被填满，再从外部删 key。
    const storage = createMemoryStorage()
    const store = createAuthTokenStore(storage)
    store.set({ accessToken: 'at', sessionKey: 'sk', userName: 'admin' })
    expect(store.getAccessToken()).toBe('at')

    storage.map.delete(WalnutAdminConstAppTokenKey.ACCESS)
    expect(store.get()).toBeNull()
    expect(store.getAccessToken()).toBe('')
  })

  it('外部写入 storage 后 get 立即可见（空值不被缓存，e2e 种 token 场景）', () => {
    const storage = createMemoryStorage()
    const store = createAuthTokenStore(storage)
    expect(store.get()).toBeNull()

    storage.map.set(
      WalnutAdminConstAppTokenKey.ACCESS,
      JSON.stringify({ accessToken: 'seeded', sessionKey: '', userName: 'e2e' }),
    )
    expect(store.getAccessToken()).toBe('seeded')
  })

  it('clearAuthSession 是会话边界：同时清 token 与 keep-alive 缓存', () => {
    setAuthSession({ accessToken: 'at', sessionKey: '', userName: 'previous-user' })
    writeKeepAlive('profile:auth-session', { accessToken: 'at', userName: 'previous-user' })

    clearAuthSession()

    expect(readKeepAlive('profile:auth-session')).toBeUndefined()
  })
})

describe('decodeAccessTokenPayload（只解码不验签）', () => {
  it('解出 ASCII payload', () => {
    expect(decodeAccessTokenPayload(token)).toMatchObject({ userName: 'admin', userId: 'u1' })
  })

  it('解出 UTF-8 中文 payload', () => {
    const unicodeToken = `header.${unicodePayloadBase64}.signature`
    expect(decodeAccessTokenPayload(unicodeToken)).toMatchObject({ userName: '管理员' })
  })

  it('非法 token 返回 null 而不抛', () => {
    expect(decodeAccessTokenPayload('')).toBeNull()
    expect(decodeAccessTokenPayload('only-one-segment')).toBeNull()
    expect(decodeAccessTokenPayload('a.!!!.c')).toBeNull()
  })
})
