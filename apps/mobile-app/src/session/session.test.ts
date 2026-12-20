import { Buffer } from 'node:buffer'
import { isExportKey } from '@walnut/crypto-sdk'
import { describe, expect, it, vi } from 'vitest'
import { accessTokenFor, makeJwt, TEST_NOW } from '@/http/__tests__/test-utils'
import {
  applyAuthResponse,
  canUseAdminCapabilities,
  canUseQrConfirm,
  createSessionStore,
  getCurrentSessionRealm,
  getSessionRealm,
  isAdminRealmSession,
  isStoredSessionForIdentity,
  MobileSessionError,
  SESSION_STORAGE_KEYS,
} from './session'
import { createMemoryStorage } from './storage'

const MOBILE_APP_IDENTITY = { clientType: 'mobile-app' } as const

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

  it('clearAuthSession 清 AT/RT/sessionKey，保留 deviceId / fingerprint', () => {
    const store = createSessionStore(createMemoryStorage())
    store.setDeviceId(`d1_${'a'.repeat(32)}`)
    store.setSession({
      accessToken: 'at',
      refreshToken: 'rt',
      sessionKey: 'sk',
      userName: 'alice',
    })
    store.setDeviceRsaKey('device-rsa-record')
    store.setExportKey('data-key-1')

    const fingerprint = store.getFingerprint()
    store.clearAuthSession()

    expect(store.getSession()).toBeNull()
    expect(store.getExportKey()).toBe('')
    // 设备级 RSA 私钥记录跨登出保留（Round6：登出不清设备密钥）。
    expect(store.getDeviceRsaKey()).toBe('device-rsa-record')
    expect(store.getDeviceId()).toBe(`d1_${'a'.repeat(32)}`)
    expect(store.getFingerprint()).toBe(fingerprint)
    expect(fingerprint).toMatch(/^[0-9a-f]{32}$/)
  })

  it('坏 JSON / 缺字段按「没有」处理，不抛', () => {
    const storage = createMemoryStorage({
      [SESSION_STORAGE_KEYS.SESSION]: '{bad json',
      [SESSION_STORAGE_KEYS.DEVICE_RSA_KEY]: '{bad rsa',
    })
    const store = createSessionStore(storage)

    expect(store.getSession()).toBeNull()
    // 安全槽里的原始文本原样返回；解析 / 损坏重建由 device-rsa manager 负责（fail-closed）。
    expect(store.getDeviceRsaKey()).toBe('{bad rsa')
    expect(store.setDeviceRsaKey('rebuilt')).toBe(true)
    expect(store.getDeviceRsaKey()).toBe('rebuilt')
    store.clearDeviceRsaKey()
    expect(store.getDeviceRsaKey()).toBeNull()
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

  it('device RSA 记录：写入后可跨 store 重新读取；写失败退化为内存态；clearDeviceRsaKey 才删', () => {
    const storage = createMemoryStorage()
    const store = createSessionStore(storage)
    expect(store.getDeviceRsaKey()).toBeNull()
    expect(store.setDeviceRsaKey('rsa-record-1')).toBe(true)
    expect(store.getDeviceRsaKey()).toBe('rsa-record-1')
    expect(createSessionStore(storage).getDeviceRsaKey()).toBe('rsa-record-1')

    const memoryOnly = createSessionStore({
      getItem: () => null,
      setItem: () => false,
      removeItem: () => undefined,
    })
    expect(memoryOnly.setDeviceRsaKey('rsa-memory')).toBe(false)
    expect(memoryOnly.getDeviceRsaKey()).toBe('rsa-memory')
    memoryOnly.clearDeviceRsaKey()
    expect(memoryOnly.getDeviceRsaKey()).toBeNull()
  })
})

describe('applyAuthResponse：只校验 clientType，不写死 realm', () => {
  it('写入 AT/RT/sessionKey，用户名从 AT payload 解出（admin realm 也接受）', async () => {
    const store = createSessionStore(createMemoryStorage())
    const accessToken = accessTokenFor({
      clientType: 'mobile-app',
      realm: 'admin',
      userName: '管理员',
    })

    const session = await applyAuthResponse(
      store,
      { accessToken, refreshToken: 'rt-1', sessionKey: 'sk-1', clientType: 'mobile-app' },
      MOBILE_APP_IDENTITY,
      { requireRefreshToken: true, requireSessionKey: true },
    )

    expect(session).toMatchObject({
      accessToken,
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      userName: '管理员',
    })
    expect(getSessionRealm(session)).toBe('admin')
    expect(store.getSession()).toEqual(session)
  })

  it('app realm 的 AT 同样接受（realm 由账号决定）', async () => {
    const store = createSessionStore(createMemoryStorage())
    const accessToken = accessTokenFor({
      clientType: 'mobile-app',
      realm: 'app',
      userName: '普通用户',
    })

    const session = await applyAuthResponse(
      store,
      { accessToken, refreshToken: 'rt-1', sessionKey: 'sk-1', clientType: 'mobile-app' },
      MOBILE_APP_IDENTITY,
      { requireRefreshToken: true, requireSessionKey: true },
    )

    expect(getSessionRealm(session)).toBe('app')
  })

  it('响应 clientType 不是 mobile-app → 拒绝', async () => {
    const store = createSessionStore(createMemoryStorage())
    const accessToken = accessTokenFor({ clientType: 'mobile-app', realm: 'admin' })

    await expect(
      applyAuthResponse(
        store,
        { accessToken, refreshToken: 'rt', sessionKey: 'sk', clientType: 'admin-mobile' },
        MOBILE_APP_IDENTITY,
        { requireRefreshToken: true },
      ),
    ).rejects.toBeInstanceOf(MobileSessionError)
    expect(store.getSession()).toBeNull()
  })

  it('令牌 ct 不是 mobile-app → 拒绝（即使响应 clientType 撒谎）', async () => {
    const store = createSessionStore(createMemoryStorage())
    const adminMobileAt = accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' })

    await expect(
      applyAuthResponse(
        store,
        {
          accessToken: adminMobileAt,
          refreshToken: 'rt',
          sessionKey: 'sk',
          clientType: 'mobile-app',
        },
        MOBILE_APP_IDENTITY,
        { requireRefreshToken: true },
      ),
    ).rejects.toThrow(/AT for admin-mobile/)
  })

  it('requireRefreshToken / requireSessionKey 缺字段 → 拒绝', async () => {
    const store = createSessionStore(createMemoryStorage())
    const at = accessTokenFor({ clientType: 'mobile-app', realm: 'admin' })

    await expect(
      applyAuthResponse(
        store,
        { accessToken: at, sessionKey: 'sk', clientType: 'mobile-app' },
        MOBILE_APP_IDENTITY,
        { requireRefreshToken: true },
      ),
    ).rejects.toThrow(/refreshToken/)

    await expect(
      applyAuthResponse(
        store,
        { accessToken: at, refreshToken: 'rt', clientType: 'mobile-app' },
        MOBILE_APP_IDENTITY,
        { requireSessionKey: true },
      ),
    ).rejects.toThrow(/sessionKey/)
  })

  it('login 模式：不沿用旧 RT / sessionKey；设备 RSA 私钥保留（登出 / 换登录不清设备密钥）', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'app' }),
      refreshToken: 'rt-old',
      sessionKey: 'sk-old',
      userName: 'old-user',
    })
    store.setDeviceRsaKey('device-rsa-old')

    const nextAt = accessTokenFor({
      clientType: 'mobile-app',
      realm: 'admin',
      userName: 'new-user',
    })
    const session = await applyAuthResponse(
      store,
      { accessToken: nextAt, refreshToken: 'rt-new', sessionKey: 'sk-new' },
      MOBILE_APP_IDENTITY,
      { requireRefreshToken: true, requireSessionKey: true, mode: 'login' },
    )

    expect(session).toMatchObject({
      accessToken: nextAt,
      refreshToken: 'rt-new',
      sessionKey: 'sk-new',
      userName: 'new-user',
    })
    expect(store.getSession()).toEqual(session)
    expect(store.getDeviceRsaKey()).toBe('device-rsa-old')
  })

  it('login 模式：响应缺 sessionKey 时不能沿用旧会话的 sessionKey', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'admin' }),
      refreshToken: 'rt-old',
      sessionKey: 'sk-old',
      userName: 'old-user',
    })

    await expect(
      applyAuthResponse(
        store,
        {
          accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'app' }),
          refreshToken: 'rt-new',
        },
        MOBILE_APP_IDENTITY,
        { requireSessionKey: true, mode: 'login' },
      ),
    ).rejects.toThrow(/sessionKey/)
  })

  it('login 模式：响应缺 RT 时不能沿用旧 RT', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'admin' }),
      refreshToken: 'rt-old',
      sessionKey: 'sk-old',
      userName: 'old-user',
    })

    const session = await applyAuthResponse(
      store,
      {
        accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'app' }),
        sessionKey: 'sk-new',
      },
      MOBILE_APP_IDENTITY,
      { mode: 'login' },
    )

    expect(session.refreshToken).toBe('')
  })

  it('刷新响应无 sessionKey 时沿用旧值（不能被清空）', async () => {
    const store = createSessionStore(createMemoryStorage())
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'admin' }),
      refreshToken: 'rt-old',
      sessionKey: 'sk-old',
      userName: 'alice',
    })

    const nextAt = accessTokenFor({ clientType: 'mobile-app', realm: 'admin' })
    const session = await applyAuthResponse(
      store,
      { accessToken: nextAt, refreshToken: 'rt-new', clientType: 'mobile-app' },
      MOBILE_APP_IDENTITY,
      { requireRefreshToken: true },
    )

    expect(session.sessionKey).toBe('sk-old')
    expect(session.refreshToken).toBe('rt-new')
  })
})

describe('isStoredSessionForIdentity', () => {
  it('mobile-app 的 admin / app 会话都有效（realm 不参与身份校验）', () => {
    for (const realm of ['admin', 'app'] as const) {
      const session = {
        accessToken: accessTokenFor({ clientType: 'mobile-app', realm }),
        refreshToken: 'rt',
        sessionKey: 'sk',
        userName: 'alice',
      }

      expect(isStoredSessionForIdentity(session, MOBILE_APP_IDENTITY)).toBe(true)
    }
  })

  it('识别另一个 clientType 的 AT', () => {
    const legacyAdminMobile = {
      accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }),
      refreshToken: 'rt',
      sessionKey: 'sk',
      userName: 'alice',
    }

    expect(isStoredSessionForIdentity(legacyAdminMobile, MOBILE_APP_IDENTITY)).toBe(false)
  })

  it('令牌缺 ct 时放行（滚动发布窗口交给服务端 40121）', () => {
    const legacyToken = makeJwt({
      userId: 'user-1',
      userName: 'alice',
      realm: 'admin',
      exp: Math.floor(TEST_NOW / 1000) + 3_600,
    })

    expect(
      isStoredSessionForIdentity(
        {
          accessToken: legacyToken,
          refreshToken: 'rt',
          sessionKey: 'sk',
          userName: 'alice',
        },
        MOBILE_APP_IDENTITY,
      ),
    ).toBe(true)
  })
})

describe('会话 realm 驱动的能力', () => {
  it('从 AT 解出 admin / app realm；未知或缺 realm → null', () => {
    expect(
      getSessionRealm({
        accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'admin' }),
        refreshToken: 'rt',
        sessionKey: 'sk',
        userName: 'admin',
      }),
    ).toBe('admin')

    expect(
      getSessionRealm({
        accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'app' }),
        refreshToken: 'rt',
        sessionKey: 'sk',
        userName: 'app',
      }),
    ).toBe('app')

    expect(getSessionRealm(null)).toBeNull()
    expect(
      getSessionRealm({
        accessToken: makeJwt({ userName: 'legacy' }),
        refreshToken: 'rt',
        sessionKey: 'sk',
        userName: 'legacy',
      }),
    ).toBeNull()
  })

  it('mfa 等管理员能力只对 admin realm 会话开放；扫码确认对 admin / app 双域开放', () => {
    expect(canUseAdminCapabilities('admin')).toBe(true)
    expect(canUseAdminCapabilities('app')).toBe(false)
    expect(canUseAdminCapabilities(null)).toBe(false)

    expect(canUseQrConfirm('admin')).toBe(true)
    expect(canUseQrConfirm('app')).toBe(true)
    expect(canUseQrConfirm(null)).toBe(false)

    const store = createSessionStore(createMemoryStorage())
    expect(getCurrentSessionRealm(store)).toBeNull()
    expect(isAdminRealmSession(store)).toBe(false)

    store.setSession({
      accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'app' }),
      refreshToken: 'rt',
      sessionKey: 'sk',
      userName: 'app',
    })
    expect(getCurrentSessionRealm(store)).toBe('app')
    expect(isAdminRealmSession(store)).toBe(false)

    store.setSession({
      accessToken: accessTokenFor({ clientType: 'mobile-app', realm: 'admin' }),
      refreshToken: 'rt',
      sessionKey: 'sk',
      userName: 'admin',
    })
    expect(getCurrentSessionRealm(store)).toBe('admin')
    expect(isAdminRealmSession(store)).toBe(true)
  })
})

describe('exportKey（客户端加密根：安全存储槽，与 AT/RT/sessionKey 分键）', () => {
  const EXPORT_KEY = Buffer.from(new Uint8Array(64).fill(5)).toString('base64url')

  it('设置 → 重新打开可读；clearSession / clearAuthSession 清除', () => {
    const storage = createMemoryStorage()
    const store = createSessionStore(storage)
    store.setSession({
      accessToken: 'at',
      refreshToken: 'rt',
      sessionKey: 'sk',
      userName: 'alice',
    })
    store.setExportKey(EXPORT_KEY)

    const reopened = createSessionStore(storage)
    expect(reopened.getExportKey()).toBe(EXPORT_KEY)
    // 会话记录本身不混入派生 key
    expect(JSON.stringify(reopened.getSession())).not.toContain(EXPORT_KEY)

    reopened.clearAuthSession()
    expect(reopened.getExportKey()).toBe('')
    expect(createSessionStore(storage).getExportKey()).toBe('')
  })

  it('applyAuthResponse(login)：OPAQUE 传 options.exportKey 原样写入；refresh 保留；新 login 未传 → 本地 CSPRNG 生成', async () => {
    const store = createSessionStore(createMemoryStorage())
    const at1 = accessTokenFor({ clientType: 'mobile-app', realm: 'app' })
    const at2 = accessTokenFor({ clientType: 'mobile-app', realm: 'app' })
    const at3 = accessTokenFor({ clientType: 'mobile-app', realm: 'app' })

    await applyAuthResponse(
      store,
      { accessToken: at1, refreshToken: 'rt-1', sessionKey: 'sk-1' },
      MOBILE_APP_IDENTITY,
      { mode: 'login', requireRefreshToken: true, requireSessionKey: true, exportKey: EXPORT_KEY },
    )
    expect(store.getExportKey()).toBe(EXPORT_KEY)

    await applyAuthResponse(
      store,
      { accessToken: at2, refreshToken: 'rt-2' },
      MOBILE_APP_IDENTITY,
      { mode: 'refresh', requireRefreshToken: true },
    )
    expect(store.getExportKey()).toBe(EXPORT_KEY)

    await applyAuthResponse(
      store,
      { accessToken: at3, refreshToken: 'rt-3', sessionKey: 'sk-3' },
      MOBILE_APP_IDENTITY,
      { mode: 'login', requireRefreshToken: true, requireSessionKey: true },
    )
    const generated = store.getExportKey()
    expect(isExportKey(generated)).toBe(true)
    expect(generated).toHaveLength(86)
    expect(generated).not.toBe(EXPORT_KEY)
  })
})
