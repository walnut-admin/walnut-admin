import type { AuthStorage } from './auth-token'
import { WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { isEncodedRecord } from '@walnut/storage-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearKeepAlive, readKeepAlive, writeKeepAlive } from '@/composables/keep-alive'
import { prepareStorageVault } from '@/utils/storage-crypto'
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
  getRememberedUserName,
  getSignCredentials,
  isCurrentSessionRoot,
  isRootAccessToken,
  REMEMBER_USERNAME_KEY,
  setAuthSession,
  setDeviceId,
  setRefreshToken,
  setRememberedUserName,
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

/** 写失败但保留旧 storage 值：验证内存兜底优先于 storage 残余会话。 */
function createFailingWriteStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))

  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: () => false,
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

  it('sessionKey 只放内存：落盘 JSON 不含密钥，同进程可读、冷启动回落为空', () => {
    const storage = createMemoryStorage()
    const store = createAuthTokenStore(storage)

    store.set({ accessToken: 'at-1', sessionKey: 'root-session-key', userName: 'admin' })

    const persisted = storage.map.get(WalnutAdminConstAppTokenKey.ACCESS) ?? ''
    expect(persisted).not.toContain('root-session-key')
    expect(JSON.parse(persisted)).toEqual({
      accessToken: 'at-1',
      sessionKey: '',
      userName: 'admin',
    })
    expect(store.get()).toEqual({
      accessToken: 'at-1',
      sessionKey: 'root-session-key',
      userName: 'admin',
    })

    // 模拟冷启动：新 store 读同一 storage，AT 仍在但 sessionKey 不再恢复。
    expect(createAuthTokenStore(storage).get()).toEqual({
      accessToken: 'at-1',
      sessionKey: '',
      userName: 'admin',
    })
  })

  it('旧版本明文落盘的 sessionKey 读取时迁到内存并从 storage 抹掉', () => {
    const storage = createMemoryStorage({
      [WalnutAdminConstAppTokenKey.ACCESS]: JSON.stringify({
        accessToken: 'at-legacy',
        sessionKey: 'legacy-root-key',
        userName: 'admin',
      }),
    })
    const store = createAuthTokenStore(storage)

    expect(store.get()).toEqual({
      accessToken: 'at-legacy',
      sessionKey: 'legacy-root-key',
      userName: 'admin',
    })
    expect(storage.map.get(WalnutAdminConstAppTokenKey.ACCESS)).not.toContain('legacy-root-key')
    expect(createAuthTokenStore(storage).get()?.sessionKey).toBe('')
  })

  it('clear 同时清掉内存 sessionKey 副本（外部再写同 AT 不会串回旧密钥）', () => {
    const storage = createMemoryStorage()
    const store = createAuthTokenStore(storage)
    store.set({ accessToken: 'at', sessionKey: 'old-memory-key', userName: 'admin' })

    store.clear()
    storage.map.set(
      WalnutAdminConstAppTokenKey.ACCESS,
      JSON.stringify({ accessToken: 'at', sessionKey: '', userName: 'admin' }),
    )

    expect(store.get()?.sessionKey).toBe('')
  })

  it('写失败时内存态优先，且显式清掉旧持久化会话（重启后不复活旧账号）', () => {
    const storage = createFailingWriteStorage({
      [WalnutAdminConstAppTokenKey.ACCESS]: JSON.stringify({
        accessToken: 'old-at',
        sessionKey: '',
        userName: 'old-user',
      }),
    })
    const store = createAuthTokenStore(storage)

    store.set({ accessToken: 'new-at', sessionKey: 'new-sk', userName: 'new-user' })

    expect(store.get()).toEqual({
      accessToken: 'new-at',
      sessionKey: 'new-sk',
      userName: 'new-user',
    })
    // 写失败没有物理覆盖新值，但旧持久化会话必须被显式清掉。
    expect(storage.map.has(WalnutAdminConstAppTokenKey.ACCESS)).toBe(false)
    expect(createAuthTokenStore(storage).get()).toBeNull()
  })

  it('login 模式 replacePersisted：写失败前先清旧 ACCESS / RT / signKey，模拟重启读不到旧会话', () => {
    const storage = createFailingWriteStorage({
      [WalnutAdminConstAppTokenKey.ACCESS]: JSON.stringify({
        accessToken: 'old-at',
        sessionKey: '',
        userName: 'old-user',
      }),
      [WalnutAdminConstAppTokenKey.REFRESH]: 'old-rt',
      [SIGN_KEY_STORAGE_KEY]: JSON.stringify({
        signKey: 'old-key',
        signKeyId: 'old-id',
        expiresAt: 1,
      }),
    })
    const tokenStore = createAuthTokenStore(storage)
    const credentialStore = createAuthCredentialStore(storage)

    credentialStore.clearRefreshToken()
    credentialStore.clearSignCredentials()
    tokenStore.set(
      { accessToken: 'new-at', sessionKey: 'new-sk', userName: 'new-user' },
      { replacePersisted: true },
    )

    expect(tokenStore.get()?.accessToken).toBe('new-at')
    expect(storage.map.has(WalnutAdminConstAppTokenKey.ACCESS)).toBe(false)
    expect(storage.map.has(WalnutAdminConstAppTokenKey.REFRESH)).toBe(false)
    expect(storage.map.has(SIGN_KEY_STORAGE_KEY)).toBe(false)

    // 模拟重启：内存态丢失，新 store 从同一 storage 读不到旧会话。
    expect(createAuthTokenStore(storage).get()).toBeNull()
    expect(createAuthCredentialStore(storage).getRefreshToken()).toBe('')
    expect(createAuthCredentialStore(storage).getSignCredentials()).toBeNull()
  })

  it('脏条目（坏形状 / 控制字符 / 超长）视为未登录并清掉', () => {
    const malformed = [
      JSON.stringify({ accessToken: 'at\nbad', sessionKey: '', userName: 'u' }),
      JSON.stringify({ accessToken: 'at', sessionKey: 'sk\r\n', userName: 'u' }),
      JSON.stringify({ accessToken: 'at', sessionKey: 1, userName: 'u' }),
      JSON.stringify({ accessToken: 'at', sessionKey: '', userName: 'u'.repeat(600) }),
      JSON.stringify(['at', 'sk', 'u']),
    ]

    for (const raw of malformed) {
      const storage = createMemoryStorage({ [WalnutAdminConstAppTokenKey.ACCESS]: raw })
      const store = createAuthTokenStore(storage)

      expect(store.get(), raw).toBeNull()
      expect(storage.map.has(WalnutAdminConstAppTokenKey.ACCESS), raw).toBe(false)
    }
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

  it('写失败时 RT / signKey 内存值优先，且旧持久化值被清除（重启不复活）', () => {
    const storage = createFailingWriteStorage({
      [WalnutAdminConstAppTokenKey.REFRESH]: 'old-rt',
      [SIGN_KEY_STORAGE_KEY]: JSON.stringify({
        signKey: 'old-key',
        signKeyId: 'old-id',
        expiresAt: 1,
      }),
    })
    const store = createAuthCredentialStore(storage)

    store.setRefreshToken('new-rt')
    store.setSignCredentials({ signKey: 'new-key', signKeyId: 'new-id', expiresAt: 2 })

    expect(store.getRefreshToken()).toBe('new-rt')
    expect(store.getSignCredentials()).toEqual({
      signKey: 'new-key',
      signKeyId: 'new-id',
      expiresAt: 2,
    })
    expect(storage.map.has(WalnutAdminConstAppTokenKey.REFRESH)).toBe(false)
    expect(storage.map.has(SIGN_KEY_STORAGE_KEY)).toBe(false)

    const restarted = createAuthCredentialStore(storage)
    expect(restarted.getRefreshToken()).toBe('')
    expect(restarted.getSignCredentials()).toBeNull()
  })

  it('写失败但 storage 残留坏 JSON / 旧值时，内存兜底 signKey 仍优先（P2-9）', () => {
    const map = new Map<string, string>([[SIGN_KEY_STORAGE_KEY, 'not-json']])
    const storage = {
      map,
      getItem: (key: string) => map.get(key) ?? null,
      setItem: () => false,
      // 模拟删除未生效：旧脏值仍留在 storage，但内存兜底必须优先于 storage 读取
      removeItem: () => undefined,
    }
    const store = createAuthCredentialStore(storage)

    store.setSignCredentials({ signKey: 'new-key', signKeyId: 'new-id', expiresAt: 2 })

    expect(store.getSignCredentials()).toEqual({
      signKey: 'new-key',
      signKeyId: 'new-id',
      expiresAt: 2,
    })
  })

  it('坏 signKey / 控制字符凭据视为无值并清掉脏条目', () => {
    const malformedSign = [
      'not-json',
      JSON.stringify({ signKey: '', signKeyId: 'id', expiresAt: 1 }),
      JSON.stringify({ signKey: 'k\n', signKeyId: 'id', expiresAt: 1 }),
      JSON.stringify({ signKey: 'k', signKeyId: 'id', expiresAt: Number.NaN }),
      JSON.stringify(['k', 'id', 1]),
    ]

    for (const raw of malformedSign) {
      const storage = createMemoryStorage({ [SIGN_KEY_STORAGE_KEY]: raw })
      const store = createAuthCredentialStore(storage)

      expect(store.getSignCredentials(), raw).toBeNull()
      expect(storage.map.has(SIGN_KEY_STORAGE_KEY), raw).toBe(false)
    }

    for (const raw of ['rt\r\n', 'x'.repeat(5000)]) {
      const storage = createMemoryStorage({ [WalnutAdminConstAppTokenKey.REFRESH]: raw })
      const store = createAuthCredentialStore(storage)

      expect(store.getRefreshToken(), raw).toBe('')
      expect(storage.map.has(WalnutAdminConstAppTokenKey.REFRESH), raw).toBe(false)
    }
  })
})

describe('clearAuthSession 与 wx 适配层集成（fail-closed / 会话边界）', () => {
  it('登出清 AT/RT/signKey（密文落盘），保留 deviceId 与记住的用户名', async () => {
    const map = new Map<string, string>()
    const files = new Map<string, string>()
    vi.stubGlobal('wx', {
      env: { USER_DATA_PATH: '/test-user' },
      getFileSystemManager: () => ({
        readFileSync: (path: string) => {
          const value = files.get(path)
          if (value === undefined) throw new Error('no such file')
          return value
        },
        writeFileSync: (path: string, value: string) => {
          files.set(path, value)
        },
      }),
      getRandomValues: (options: {
        length: number
        success: (result: { randomValues: ArrayBuffer }) => void
      }) => {
        const bytes = new Uint8Array(options.length)
        for (let index = 0; index < options.length; index += 1) bytes[index] = (index + 5) & 0xff
        options.success({ randomValues: bytes.buffer })
      },
      getStorageSync: (key: string) => map.get(key) ?? '',
      setStorageSync: (key: string, value: string) => {
        map.set(key, value)
      },
      removeStorageSync: (key: string) => {
        map.delete(key)
      },
    })

    try {
      await expect(prepareStorageVault()).resolves.toBe(true)

      setAuthSession({ accessToken: 'at-logout', sessionKey: 'sk-only-memory', userName: 'admin' })
      setRefreshToken('rt-logout')
      setSignCredentials({ signKey: 'sign-key', signKeyId: 'kid', expiresAt: 2 })
      setDeviceId('d1_keep')
      setRememberedUserName('admin')

      // 凭据落盘为 storage-sdk v2 记录（AAD + kid），不含明文 / sessionKey；设备与偏好保持明文。
      const accessRaw = map.get(WalnutAdminConstAppTokenKey.ACCESS) ?? ''
      expect(isEncodedRecord(accessRaw)).toBe(true)
      expect(accessRaw).not.toContain('at-logout')
      expect(accessRaw).not.toContain('sk-only-memory')
      expect(isEncodedRecord(map.get(WalnutAdminConstAppTokenKey.REFRESH) ?? '')).toBe(true)
      expect(isEncodedRecord(map.get(SIGN_KEY_STORAGE_KEY) ?? '')).toBe(true)
      expect(map.has(WalnutAdminConstAppTokenKey.REFRESH)).toBe(true)
      expect(map.has(SIGN_KEY_STORAGE_KEY)).toBe(true)
      expect(getAccessToken()).toBe('at-logout')
      expect(getRefreshToken()).toBe('rt-logout')
      expect(getSignCredentials()?.signKey).toBe('sign-key')

      clearAuthSession()

      expect(map.has(WalnutAdminConstAppTokenKey.ACCESS)).toBe(false)
      expect(map.has(WalnutAdminConstAppTokenKey.REFRESH)).toBe(false)
      expect(map.has(SIGN_KEY_STORAGE_KEY)).toBe(false)
      expect(getAccessToken()).toBe('')
      expect(getRefreshToken()).toBe('')
      expect(getSignCredentials()).toBeNull()
      expect(map.get(DEVICE_ID_STORAGE_KEY)).toBe('d1_keep')
      expect(getRememberedUserName()).toBe('admin')
      expect(map.get(REMEMBER_USERNAME_KEY)).toBe('admin')
    } finally {
      clearAuthSession()
      clearDeviceId()
      vi.unstubAllGlobals()
    }
  })

  it('vault 不可用且 wx 删除 / 覆写都失败时：旧明文 fail-closed（不返回、不丢旧值），clearAuthSession 后仍为空', () => {
    const oldAccess = JSON.stringify({
      accessToken: 'failclosed-old-at',
      sessionKey: '',
      userName: 'old',
    })
    const oldSign = JSON.stringify({
      signKey: 'failclosed-old-sign-key',
      signKeyId: 'failclosed-old-id',
      expiresAt: 1,
    })
    const map = new Map<string, string>([
      [WalnutAdminConstAppTokenKey.ACCESS, oldAccess],
      [WalnutAdminConstAppTokenKey.REFRESH, 'failclosed-old-rt'],
      [SIGN_KEY_STORAGE_KEY, oldSign],
    ])
    vi.stubGlobal('wx', {
      getStorageSync: (key: string) => map.get(key) ?? '',
      setStorageSync: () => {
        throw new Error('readonly')
      },
      removeStorageSync: () => {
        throw new Error('denied')
      },
    })

    try {
      // 旧明文迁移路径不再因 vault 不可用而长期返回明文（计划 §6.2）：fail-closed 且不删除旧值。
      expect(getAccessToken()).toBe('')
      expect(getRefreshToken()).toBe('')
      expect(getSignCredentials()).toBeNull()
      expect(map.get(WalnutAdminConstAppTokenKey.ACCESS)).toBe(oldAccess)
      expect(map.get(WalnutAdminConstAppTokenKey.REFRESH)).toBe('failclosed-old-rt')
      expect(map.get(SIGN_KEY_STORAGE_KEY)).toBe(oldSign)

      clearAuthSession()

      // 物理层仍留着旧值（宿主异常），但当前 AppService 必须 fail-closed 视为空。
      expect(map.get(WalnutAdminConstAppTokenKey.ACCESS)).toBe(oldAccess)
      expect(map.get(WalnutAdminConstAppTokenKey.REFRESH)).toBe('failclosed-old-rt')
      expect(map.get(SIGN_KEY_STORAGE_KEY)).toBe(oldSign)
      expect(getAccessToken()).toBe('')
      expect(getRefreshToken()).toBe('')
      expect(getSignCredentials()).toBeNull()
    } finally {
      clearAuthSession()
      vi.unstubAllGlobals()
    }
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
