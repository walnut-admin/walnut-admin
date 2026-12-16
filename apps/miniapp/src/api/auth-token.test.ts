import type { AuthStorage } from './auth-token'
import { WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { afterEach, describe, expect, it } from 'vitest'
import { clearKeepAlive, readKeepAlive, writeKeepAlive } from '@/composables/keep-alive'
import {
  clearAuthSession,
  clearDeviceId,
  createAuthCredentialStore,
  createAuthTokenStore,
  decodeAccessTokenPayload,
  DEVICE_ID_STORAGE_KEY,
  getAccessToken,
  getDeviceId,
  getRefreshToken,
  getSignCredentials,
  isCurrentSessionRoot,
  isRootAccessToken,
  setAuthSession,
  setDeviceId,
  setRefreshToken,
  setSignCredentials,
  SIGN_KEY_STORAGE_KEY,
  updateAccessToken,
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

describe('authCredentialStore（RT / deviceId 独立于 AT）', () => {
  afterEach(() => {
    clearAuthSession()
    clearDeviceId()
  })

  it('刷新令牌用 contract 的 REFRESH 键、deviceId 用独立键，互不覆盖 AT', () => {
    const storage = createMemoryStorage()
    const tokenStore = createAuthTokenStore(storage)
    const credentialStore = createAuthCredentialStore(storage)

    tokenStore.set({ accessToken: 'at-1', sessionKey: 'sk-1', userName: 'admin' })
    credentialStore.setRefreshToken('rt-1')
    credentialStore.setDeviceId('d1_device')

    expect(storage.map.get(WalnutAdminConstAppTokenKey.REFRESH)).toBe('rt-1')
    expect(storage.map.get(DEVICE_ID_STORAGE_KEY)).toBe('d1_device')
    expect(tokenStore.getAccessToken()).toBe('at-1')

    credentialStore.clearRefreshToken()
    expect(credentialStore.getRefreshToken()).toBe('')
    expect(tokenStore.getAccessToken()).toBe('at-1')
  })

  it('存储写失败时退化为内存态（当前请求仍可刷新）', () => {
    const store = createAuthCredentialStore({
      getItem: () => null,
      setItem: () => false,
      removeItem: () => {},
    })

    store.setRefreshToken('rt-memory')
    store.setDeviceId('d1_memory')
    expect(store.getRefreshToken()).toBe('rt-memory')
    expect(store.getDeviceId()).toBe('d1_memory')

    store.clearRefreshToken()
    expect(store.getRefreshToken()).toBe('')
  })

  it('clearAuthSession 同时清 AT 与 RT，但保留设备身份（跨会话复用）', () => {
    setAuthSession({ accessToken: 'at', sessionKey: '', userName: 'me' })
    setRefreshToken('rt')
    setDeviceId('d1_keep')

    clearAuthSession()

    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(getDeviceId()).toBe('d1_keep')
  })

  it('signKey 独立成键：写 JSON，且与 RT 互不覆盖', () => {
    const storage = createMemoryStorage()
    const credentialStore = createAuthCredentialStore(storage)

    credentialStore.setRefreshToken('rt-1')
    credentialStore.setSignCredentials({ signKey: 'sk-1', signKeyId: 'kid-1', expiresAt: 42 })

    expect(storage.map.get(SIGN_KEY_STORAGE_KEY)).toBe(
      JSON.stringify({ signKey: 'sk-1', signKeyId: 'kid-1', expiresAt: 42 }),
    )
    expect(storage.map.get(WalnutAdminConstAppTokenKey.REFRESH)).toBe('rt-1')
    expect(credentialStore.getSignCredentials()).toEqual({
      signKey: 'sk-1',
      signKeyId: 'kid-1',
      expiresAt: 42,
    })

    credentialStore.clearSignCredentials()
    expect(credentialStore.getSignCredentials()).toBeNull()
    expect(storage.map.get(SIGN_KEY_STORAGE_KEY)).toBeUndefined()
  })

  it('clearAuthSession 一并清 signKey，deviceId 保留', () => {
    setSignCredentials({ signKey: 'sk', signKeyId: 'kid', expiresAt: 1 })
    setDeviceId('d1_keep')

    clearAuthSession()

    expect(getSignCredentials()).toBeNull()
    expect(getDeviceId()).toBe('d1_keep')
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

describe('isRootAccessToken / isCurrentSessionRoot（AT payload 角色快照）', () => {
  const rootCombineToken =
    'header.eyJ1c2VyTmFtZSI6InJvb3QiLCJ1c2VySWQiOiJyMSIsInJvbGVJZHMiOlsiMSJdLCJyb2xlTmFtZXMiOlsicm9vdCJdLCJjdXJyZW50Um9sZSI6IjEiLCJjdXJyZW50Um9sZU5hbWUiOiJyb290Iiwicm9sZU1vZGUiOiJjb21iaW5hYmxlIiwicmVhbG0iOiJhZG1pbiIsImF2IjoxfQ.signature'
  const adminCombineToken =
    'header.eyJ1c2VyTmFtZSI6InUiLCJ1c2VySWQiOiJ1MSIsInJvbGVJZHMiOlsiMiJdLCJyb2xlTmFtZXMiOlsiYWRtaW4iXSwiY3VycmVudFJvbGUiOiIyIiwiY3VycmVudFJvbGVOYW1lIjoiYWRtaW4iLCJyb2xlTW9kZSI6ImNvbWJpbmFibGUiLCJyZWFsbSI6ImFkbWluIiwiYXYiOjF9.signature'
  const rootSwitchToken =
    'header.eyJ1c2VyTmFtZSI6InUiLCJ1c2VySWQiOiJ1MSIsInJvbGVJZHMiOlsiMSIsIjIiXSwicm9sZU5hbWVzIjpbInJvb3QiLCJhZG1pbiJdLCJjdXJyZW50Um9sZSI6IjEiLCJjdXJyZW50Um9sZU5hbWUiOiJyb290Iiwicm9sZU1vZGUiOiJzd2l0Y2hhYmxlIiwicmVhbG0iOiJhZG1pbiIsImF2IjoxfQ.signature'
  const adminSwitchWithRootBoundToken =
    'header.eyJ1c2VyTmFtZSI6InUiLCJ1c2VySWQiOiJ1MSIsInJvbGVJZHMiOlsiMSIsIjIiXSwicm9sZU5hbWVzIjpbInJvb3QiLCJhZG1pbiJdLCJjdXJyZW50Um9sZSI6IjIiLCJjdXJyZW50Um9sZU5hbWUiOiJhZG1pbiIsInJvbGVNb2RlIjoic3dpdGNoYWJsZSIsInJlYWxtIjoiYWRtaW4iLCJhdiI6MX0.signature'

  it('组合模式 COMBINE 看 roleNames 是否含 root；SWITCH 只看 currentRoleName（与共享 helper 同口径）', () => {
    expect(isRootAccessToken(rootCombineToken)).toBe(true)
    expect(isRootAccessToken(adminCombineToken)).toBe(false)
    expect(isRootAccessToken(rootSwitchToken)).toBe(true)
    // SWITCH 下即使绑定了 root，只要当前角色不是 root 就不算 root。
    expect(isRootAccessToken(adminSwitchWithRootBoundToken)).toBe(false)
    expect(isRootAccessToken('not-a-jwt')).toBe(false)
    expect(isRootAccessToken('')).toBe(false)
  })

  it('当前会话刷新 / 登出后 isRoot 同步变化（storage 唯一真源）', () => {
    expect(isCurrentSessionRoot()).toBe(false)

    setAuthSession({ accessToken: rootCombineToken, sessionKey: '', userName: 'root' })
    expect(isCurrentSessionRoot()).toBe(true)

    updateAccessToken(adminCombineToken)
    expect(isCurrentSessionRoot()).toBe(false)

    updateAccessToken(rootSwitchToken)
    expect(isCurrentSessionRoot()).toBe(true)

    clearAuthSession()
    expect(isCurrentSessionRoot()).toBe(false)
  })
})
