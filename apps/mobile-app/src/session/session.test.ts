import { describe, expect, it, vi } from 'vitest'
import { accessTokenFor, TEST_NOW } from '@/http/__tests__/test-utils'
import {
  applyAuthResponse,
  createSessionStore,
  isSignCredentialsUsable,
  isStoredSessionForIdentity,
  MobileSessionError,
  SESSION_STORAGE_KEYS,
} from './session'
import { createMemoryStorage } from './storage'

const ADMIN_IDENTITY = { clientType: 'admin-mobile', realm: 'admin' } as const
const APP_IDENTITY = { clientType: 'mobile-app', realm: 'app' } as const

describe('createSessionStore：持久化与边界', () => {
  it('会话（AT/RT/sessionKey）写入后可按 storage 重新读出（杀进程恢复）', () => {
    const storage = createMemoryStorage()
    const store = createSessionStore(storage)

    store.setSession({
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      userName: 'alice',
    })

    const reopened = createSessionStore(storage)
    expect(reopened.getSession()).toEqual({
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      userName: 'alice',
    })
    expect(reopened.hasSession()).toBe(true)
  })

  it('clearAuthSession 清 AT/RT/signKey，保留 deviceId / fingerprint', () => {
    const store = createSessionStore(createMemoryStorage())
    store.setDeviceId(`d1_${'a'.repeat(32)}`)
    store.setSession({
      accessToken: 'at',
      refreshToken: 'rt',
      sessionKey: 'sk',
      userName: 'alice',
    })
    store.setSignCredentials({ signKey: 'k', signKeyId: 'kid', expiresAt: TEST_NOW + 10_000 })

    const fingerprint = store.getFingerprint()
    store.clearAuthSession()

    expect(store.getSession()).toBeNull()
    expect(store.getSignCredentials()).toBeNull()
    expect(store.getDeviceId()).toBe(`d1_${'a'.repeat(32)}`)
    expect(store.getFingerprint()).toBe(fingerprint)
    expect(fingerprint).toMatch(/^[0-9a-f]{32}$/)
  })

  it('坏 JSON / 缺字段按「没有」处理，不抛', () => {
    const storage = createMemoryStorage({
      [SESSION_STORAGE_KEYS.SESSION]: '{bad json',
      [SESSION_STORAGE_KEYS.SIGN_CREDENTIALS]: '{"signKey":""}',
    })
    const store = createSessionStore(storage)

    expect(store.getSession()).toBeNull()
    expect(store.getSignCredentials()).toBeNull()
  })

  it('写失败时退化为内存态（当前会话仍可用）', () => {
    const store = createSessionStore({
      getItem: () => null,
      setItem: () => false,
      removeItem: () => undefined,
    })

    store.setSession({
      accessToken: 'at',
      refreshToken: 'rt',
      sessionKey: 'sk',
      userName: 'alice',
    })

    expect(store.getSession()?.accessToken).toBe('at')
  })

  it('flush 委托底层存储（安全存储异步落盘）', async () => {
    const flush = vi.fn(async () => undefined)
    const store = createSessionStore({ ...createMemoryStorage(), flush })

    await store.flush()

    expect(flush).toHaveBeenCalledTimes(1)
  })

  it('signKey 距过期不足 1 分钟视为不可用', () => {
    expect(
      isSignCredentialsUsable(
        { signKey: 'k', signKeyId: 'kid', expiresAt: TEST_NOW + 59_000 },
        TEST_NOW,
      ),
    ).toBe(false)
    expect(
      isSignCredentialsUsable(
        { signKey: 'k', signKeyId: 'kid', expiresAt: TEST_NOW + 61_000 },
        TEST_NOW,
      ),
    ).toBe(true)
  })
})

describe('applyAuthResponse：三层端一致性', () => {
  it('写入 AT/RT/sessionKey，用户名从 AT payload 解出', () => {
    const store = createSessionStore(createMemoryStorage())
    const accessToken = accessTokenFor({
      clientType: 'admin-mobile',
      realm: 'admin',
      userName: '管理员',
    })

    const session = applyAuthResponse(
      store,
      { accessToken, refreshToken: 'rt-1', sessionKey: 'sk-1', clientType: 'admin-mobile' },
      ADMIN_IDENTITY,
      { requireRefreshToken: true, requireSessionKey: true },
    )

    expect(session).toMatchObject({
      accessToken,
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      userName: '管理员',
    })
    expect(store.getSession()).toEqual(session)
  })

  it('响应 clientType 不匹配 → 拒绝', () => {
    const store = createSessionStore(createMemoryStorage())
    const accessToken = accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' })

    expect(() =>
      applyAuthResponse(
        store,
        { accessToken, refreshToken: 'rt', sessionKey: 'sk', clientType: 'mobile-app' },
        ADMIN_IDENTITY,
        { requireRefreshToken: true },
      ),
    ).toThrow(MobileSessionError)
    expect(store.getSession()).toBeNull()
  })

  it('令牌 ct / realm 不匹配 → 拒绝（即使响应 clientType 撒谎）', () => {
    const store = createSessionStore(createMemoryStorage())
    const appAt = accessTokenFor({ clientType: 'mobile-app', realm: 'app' })

    expect(() =>
      applyAuthResponse(
        store,
        { accessToken: appAt, refreshToken: 'rt', sessionKey: 'sk', clientType: 'admin-mobile' },
        ADMIN_IDENTITY,
        { requireRefreshToken: true },
      ),
    ).toThrow(/AT for mobile-app/)
  })

  it('requireRefreshToken / requireSessionKey 缺字段 → 拒绝', () => {
    const store = createSessionStore(createMemoryStorage())
    const at = accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' })

    expect(() =>
      applyAuthResponse(
        store,
        { accessToken: at, sessionKey: 'sk', clientType: 'admin-mobile' },
        ADMIN_IDENTITY,
        { requireRefreshToken: true },
      ),
    ).toThrow(/refreshToken/)

    expect(() =>
      applyAuthResponse(
        store,
        { accessToken: at, refreshToken: 'rt', clientType: 'admin-mobile' },
        ADMIN_IDENTITY,
        { requireSessionKey: true },
      ),
    ).toThrow(/sessionKey/)
  })

  it('login 模式：不沿用旧 RT / sessionKey，并清掉旧 signKey', () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }),
      refreshToken: 'rt-old',
      sessionKey: 'sk-old',
      userName: 'old-user',
    })
    store.setSignCredentials({ signKey: 'sign-old', signKeyId: 'kid-old', expiresAt: 1 })

    const nextAt = accessTokenFor({
      clientType: 'admin-mobile',
      realm: 'admin',
      userName: 'new-user',
    })
    const session = applyAuthResponse(
      store,
      { accessToken: nextAt, refreshToken: 'rt-new', sessionKey: 'sk-new' },
      ADMIN_IDENTITY,
      { requireRefreshToken: true, requireSessionKey: true, mode: 'login' },
    )

    expect(session).toMatchObject({
      accessToken: nextAt,
      refreshToken: 'rt-new',
      sessionKey: 'sk-new',
      userName: 'new-user',
    })
    expect(store.getSession()).toEqual(session)
    expect(store.getSignCredentials()).toBeNull()
  })

  it('login 模式：响应缺 sessionKey 时不能沿用旧会话的 sessionKey', () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }),
      refreshToken: 'rt-old',
      sessionKey: 'sk-old',
      userName: 'old-user',
    })

    expect(() =>
      applyAuthResponse(
        store,
        {
          accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }),
          refreshToken: 'rt-new',
        },
        ADMIN_IDENTITY,
        { requireSessionKey: true, mode: 'login' },
      ),
    ).toThrow(/sessionKey/)
  })

  it('login 模式：响应缺 RT 时不能沿用旧 RT', () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }),
      refreshToken: 'rt-old',
      sessionKey: 'sk-old',
      userName: 'old-user',
    })

    const session = applyAuthResponse(
      store,
      {
        accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }),
        sessionKey: 'sk-new',
      },
      ADMIN_IDENTITY,
      { mode: 'login' },
    )

    expect(session.refreshToken).toBe('')
  })

  it('刷新响应无 sessionKey 时沿用旧值（不能被清空）', () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }),
      refreshToken: 'rt-old',
      sessionKey: 'sk-old',
      userName: 'alice',
    })

    const nextAt = accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' })
    const session = applyAuthResponse(
      store,
      { accessToken: nextAt, refreshToken: 'rt-new', clientType: 'admin-mobile' },
      ADMIN_IDENTITY,
      { requireRefreshToken: true },
    )

    expect(session.sessionKey).toBe('sk-old')
    expect(session.refreshToken).toBe('rt-new')
  })
})

describe('isStoredSessionForIdentity', () => {
  it('识别串端 AT', () => {
    const appSession = {
      accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'app' }),
      refreshToken: 'rt',
      sessionKey: 'sk',
      userName: 'alice',
    }

    expect(isStoredSessionForIdentity(appSession, APP_IDENTITY)).toBe(true)
    expect(isStoredSessionForIdentity(appSession, ADMIN_IDENTITY)).toBe(false)
  })
})
