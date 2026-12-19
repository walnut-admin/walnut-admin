import type { SignerPort } from '@walnut/request/types'
import type { AxiosAdapter, AxiosResponse } from 'axios'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAdminAuthClient, resetAdminAuthClientForTests } from '../auth-client'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'
import { createAdminSessionPort } from '../session'

/**
 * admin 的 auth-sdk 接入回归（`business/session.ts` + `business/auth-client.ts`）：登录提交 / 并发 refresh
 * 单飞（`AppCoreFn1` 只跑一次）/ 40102-rotate 重试 / 陈旧守卫 / clearSession / 设备级 AES 材料边界。
 * 全部依赖都用 mock store（不启动 Pinia / 真实 store / 路由）。
 */
const mocks = vi.hoisted(() => {
  const state = {
    accessToken: '',
    sessionKey: '',
    sessionExportKey: '',
    signAesKey: 'aes-device-1',
    userName: 'admin',
    deviceId: 'd1_test',
  }
  return {
    state,
    refreshTokenAPI: vi.fn(),
    appCore: vi.fn(async () => true),
    singletonSign: vi.fn(async () => 'aes-reissued'),
    setSessionMarker: vi.fn(),
    publishSessionKey: vi.fn(),
    signout: vi.fn(async () => undefined),
    touchSessionKey: vi.fn(),
    clearSignAesKey: vi.fn(() => {
      state.signAesKey = ''
    }),
    clearSessionKey: vi.fn(() => {
      state.sessionKey = ''
    }),
    setSessionKey: vi.fn((value: string) => {
      state.sessionKey = value
    }),
    clearSessionExportKey: vi.fn(() => {
      state.sessionExportKey = ''
    }),
    setSessionExportKey: vi.fn((value: string) => {
      state.sessionExportKey = value
    }),
    clearTokens: vi.fn(() => {
      state.accessToken = ''
    }),
    setAccessToken: vi.fn((value: string) => {
      state.accessToken = value
    }),
  }
})

vi.mock('@/store/modules/user/user-auth', () => ({
  useAppStoreUserAuth: () => ({
    get getAccessToken() {
      return mocks.state.accessToken
    },
    setAccessToken: mocks.setAccessToken,
    clearTokens: mocks.clearTokens,
    Signout: mocks.signout,
    GetNewATWithRT: vi.fn(async () => mocks.state.accessToken),
  }),
}))

vi.mock('@/store/modules/app/app-security', () => ({
  useAppStoreSecurity: () => ({
    get getSignAesSecretKey() {
      return mocks.state.signAesKey
    },
    get getSessionKey() {
      return mocks.state.sessionKey
    },
    get getSessionExportKey() {
      return mocks.state.sessionExportKey
    },
    setSessionKey: mocks.setSessionKey,
    clearSessionKey: mocks.clearSessionKey,
    setSessionExportKey: mocks.setSessionExportKey,
    clearSessionExportKey: mocks.clearSessionExportKey,
    touchSessionKey: mocks.touchSessionKey,
    clearSignAesKey: mocks.clearSignAesKey,
  }),
}))

vi.mock('@/store/modules/user/user-profile', () => ({
  useAppStoreUserProfile: () => ({
    get getUserId() {
      return 'u1'
    },
    get getUserName() {
      return mocks.state.userName
    },
  }),
}))

vi.mock('@/store/modules/app/app-geo-ip', () => ({
  useAppStoreGeoIP: () => ({
    get getDeviceId() {
      return mocks.state.deviceId
    },
  }),
}))

vi.mock('@/store/modules/user/session-marker', () => ({
  setSessionMarker: mocks.setSessionMarker,
}))

vi.mock('@/store/modules/user/session-key-sync', () => ({
  publishSessionKey: mocks.publishSessionKey,
}))

vi.mock('@/api/auth', () => ({
  refreshTokenAPI: () => mocks.refreshTokenAPI(),
  signoutAPI: vi.fn(async () => undefined),
}))

vi.mock('@/core', () => ({
  AppCoreFn1: () => mocks.appCore(),
}))

vi.mock('@/utils/http/interceptors/response/sign', () => ({
  SingletonPromiseSign: () => mocks.singletonSign(),
}))

/** 构造 admin-web 端 AT（只 base64url 编码，不签名；SDK 只解码 / 校验 ct）。 */
function makeAccessToken(overrides: Record<string, unknown> = {}): string {
  const encode = (value: unknown): string => {
    const bytes = new TextEncoder().encode(JSON.stringify(value))
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    ct: 'admin-web',
    userName: 'admin',
    realm: 'admin',
    userId: 'u1',
    sid: 'sid-1',
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...overrides,
  })}.sig`
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('admin auth-sdk 会话接入', () => {
  beforeEach(() => {
    resetAdminAuthClientForTests()
    mocks.state.accessToken = ''
    mocks.state.sessionKey = ''
    mocks.state.signAesKey = 'aes-device-1'
    mocks.state.userName = 'admin'
    mocks.state.deviceId = 'd1_test'
    vi.clearAllMocks()
  })

  it('登录提交：AT / sessionKey 写回 store，置 HAS_SESSION、滑动 TTL、广播，version 递增', async () => {
    const token = makeAccessToken()
    const client = getAdminAuthClient()
    const snapshot = await client.commitAuthResponse(
      { accessToken: token, sessionKey: 'sk-login' },
      { mode: 'login' },
    )

    expect(mocks.state.accessToken).toBe(token)
    expect(mocks.state.sessionKey).toBe('sk-login')
    expect(mocks.setAccessToken).toHaveBeenCalledWith(token)
    expect(mocks.setSessionKey).toHaveBeenCalledWith('sk-login')
    expect(mocks.touchSessionKey).toHaveBeenCalledTimes(1)
    expect(mocks.setSessionMarker).toHaveBeenCalledWith(true)
    expect(mocks.publishSessionKey).toHaveBeenCalledWith('sk-login')
    expect(snapshot).toMatchObject({ status: 'authenticated', version: 1 })
    expect(snapshot.session).toMatchObject({
      userName: 'admin',
      clientType: 'admin-web',
      userId: 'u1',
      sid: 'sid-1',
    })
    // 设备级 AES 材料不因登录换会话而清。
    expect(mocks.clearSignAesKey).not.toHaveBeenCalled()
    expect(mocks.state.signAesKey).toBe('aes-device-1')
  })

  it('getCredentials 只暴露 request 需要的四字段（不含 sessionKey）；snapshot 不带凭据', async () => {
    const token = makeAccessToken()
    const port = createAdminSessionPort()
    await getAdminAuthClient().commitAuthResponse(
      { accessToken: token, sessionKey: 'sk-login' },
      { mode: 'login' },
    )

    const credentials = port.getCredentials()
    expect(credentials).toEqual({
      accessToken: token,
      refreshToken: '',
      deviceId: 'd1_test',
      version: 1,
    })
    expect('sessionKey' in credentials).toBe(false)
    const snapshot = port.getSnapshot()
    expect(JSON.stringify(snapshot)).not.toContain(token)
    expect(JSON.stringify(snapshot)).not.toContain('sk-login')
    expect(snapshot.signMaterialExpiresAt).toBeNull()
    expect(snapshot.storageDegraded).toBe(false)
  })

  it('桌面壳 admin-desktop AT 可登录（同一份 admin 产物）；其它端 AT 仍被拒且不清现有会话', async () => {
    const desktopAt = makeAccessToken({ ct: 'admin-desktop', sid: 'sid-desktop' })
    const client = getAdminAuthClient()
    const snapshot = await client.commitAuthResponse(
      { accessToken: desktopAt, sessionKey: 'sk-desktop' },
      { mode: 'login' },
    )
    expect(snapshot.session?.clientType).toBe('admin-desktop')
    expect(mocks.state.accessToken).toBe(desktopAt)
    expect(mocks.state.sessionKey).toBe('sk-desktop')

    const mobileAt = makeAccessToken({ ct: 'mobile-app' })
    await expect(
      client.commitAuthResponse({ accessToken: mobileAt }, { mode: 'refresh' }),
    ).rejects.toMatchObject({ code: 'CLIENT_MISMATCH' })
    expect(mocks.state.accessToken).toBe(desktopAt)
    expect(mocks.state.sessionKey).toBe('sk-desktop')
  })

  it('并发 port.refresh() 单飞：只发一次 /auth/refresh，AppCoreFn1 只跑一次，AT 更新且 sessionKey 保留', async () => {
    const first = makeAccessToken({ sid: 'sid-1' })
    await getAdminAuthClient().commitAuthResponse(
      { accessToken: first, sessionKey: 'sk-session' },
      { mode: 'login' },
    )
    const next = makeAccessToken({ sid: 'sid-1', jti: 'rotated' })
    const pending = deferred<{ accessToken: string }>()
    mocks.refreshTokenAPI.mockReturnValue(pending.promise)

    const port = createAdminSessionPort()
    const p1 = port.refresh()
    const p2 = port.refresh()
    await Promise.resolve()
    expect(mocks.refreshTokenAPI).toHaveBeenCalledTimes(1)

    pending.resolve({ accessToken: next })
    await Promise.all([p1, p2])

    expect(mocks.refreshTokenAPI).toHaveBeenCalledTimes(1)
    expect(mocks.appCore).toHaveBeenCalledTimes(1)
    expect(mocks.state.accessToken).toBe(next)
    expect(mocks.state.sessionKey).toBe('sk-session')
    expect(mocks.state.signAesKey).toBe('aes-device-1')
    expect(mocks.setSessionMarker).toHaveBeenCalledWith(true)
    expect(mocks.publishSessionKey).toHaveBeenCalledWith('sk-session')
    expect(port.getSnapshot().version).toBe(2)
  })

  it('40102 + revokeReason=rotate：宽限期后重试一次成功（旧 admin 语义）', async () => {
    const first = makeAccessToken()
    await getAdminAuthClient().commitAuthResponse(
      { accessToken: first, sessionKey: 'sk-session' },
      { mode: 'login' },
    )
    const next = makeAccessToken({ jti: 'rotated' })
    mocks.refreshTokenAPI
      .mockRejectedValueOnce(
        Object.assign(new Error('rotate race'), { code: 40102, meta: { revokeReason: 'rotate' } }),
      )
      .mockResolvedValueOnce({ accessToken: next })

    await createAdminSessionPort().refresh()

    expect(mocks.refreshTokenAPI).toHaveBeenCalledTimes(2)
    expect(mocks.state.accessToken).toBe(next)
    expect(mocks.signout).not.toHaveBeenCalled()
    expect(mocks.appCore).toHaveBeenCalledTimes(1)
  })

  it('40102-rotate 连续两次：只重试一次、原样抛、不清态（清态由 request 码表决定）', async () => {
    const first = makeAccessToken()
    await getAdminAuthClient().commitAuthResponse(
      { accessToken: first, sessionKey: 'sk-session' },
      { mode: 'login' },
    )
    const rotate = () =>
      Object.assign(new Error('rotate race'), { code: 40102, meta: { revokeReason: 'rotate' } })
    mocks.refreshTokenAPI.mockRejectedValueOnce(rotate()).mockRejectedValueOnce(rotate())

    await expect(createAdminSessionPort().refresh()).rejects.toMatchObject({ code: 40102 })

    expect(mocks.refreshTokenAPI).toHaveBeenCalledTimes(2)
    expect(mocks.state.accessToken).toBe(first)
    expect(mocks.signout).not.toHaveBeenCalled()
    expect(mocks.appCore).not.toHaveBeenCalled()
    expect(createAdminSessionPort().getSnapshot().status).toBe('authenticated')
  })

  it('刷新期间重新登录：旧刷新响应被陈旧守卫丢弃，不覆盖新会话、不跑 post-refresh 效果', async () => {
    const first = makeAccessToken()
    await getAdminAuthClient().commitAuthResponse(
      { accessToken: first, sessionKey: 'sk-old' },
      { mode: 'login' },
    )
    const pending = deferred<{ accessToken: string }>()
    mocks.refreshTokenAPI.mockReturnValue(pending.promise)

    const port = createAdminSessionPort()
    const refreshing = port.refresh()
    await Promise.resolve()

    const loginToken = makeAccessToken({ sid: 'sid-2', jti: 'login' })
    await getAdminAuthClient().commitAuthResponse(
      { accessToken: loginToken, sessionKey: 'sk-new' },
      { mode: 'login' },
    )

    pending.resolve({ accessToken: makeAccessToken({ sid: 'sid-1', jti: 'stale' }) })
    await refreshing

    expect(mocks.state.accessToken).toBe(loginToken)
    expect(mocks.state.sessionKey).toBe('sk-new')
    expect(mocks.appCore).not.toHaveBeenCalled()
    expect(port.getSnapshot().version).toBe(2)
  })

  it('clearSession：SDK 清本地凭据 → 旧 Signout(false) 收尾；设备级 AES 材料保留', async () => {
    const token = makeAccessToken()
    mocks.state.sessionExportKey = 'export-key-session'
    await getAdminAuthClient().commitAuthResponse(
      { accessToken: token, sessionKey: 'sk-login' },
      { mode: 'login' },
    )

    const port = createAdminSessionPort()
    await port.clearSession('unauthenticated')

    expect(mocks.state.accessToken).toBe('')
    expect(mocks.state.sessionKey).toBe('')
    // 会话加密 key（内存态）随会话一起清；设备级 AES 材料保留
    expect(mocks.state.sessionExportKey).toBe('')
    expect(mocks.clearSessionExportKey).toHaveBeenCalled()
    expect(mocks.signout).toHaveBeenCalledWith(false)
    expect(mocks.clearSignAesKey).not.toHaveBeenCalled()
    expect(mocks.state.signAesKey).toBe('aes-device-1')
    expect(port.getSnapshot()).toMatchObject({ status: 'anonymous', session: null, version: 2 })
    expect(mocks.refreshTokenAPI).not.toHaveBeenCalled()
  })

  it('invalidateSignMaterial 清设备级 AES 材料；ensureSignMaterial(true) 仍走旧 SingletonPromiseSign', async () => {
    const port = createAdminSessionPort()
    expect(await port.ensureSignMaterial()).toBe('aes-device-1')
    expect(mocks.singletonSign).not.toHaveBeenCalled()

    await port.invalidateSignMaterial()
    expect(mocks.clearSignAesKey).toHaveBeenCalledTimes(1)
    expect(mocks.state.signAesKey).toBe('')

    mocks.singletonSign.mockResolvedValueOnce('aes-reissued')
    await expect(port.ensureSignMaterial(true)).resolves.toBe('aes-reissued')
    expect(mocks.singletonSign).toHaveBeenCalledTimes(1)
  })

  it('无 AES key 时 ensureSignMaterial(false) 返回 null，不在请求准备阶段隐式取 key', async () => {
    mocks.state.signAesKey = ''
    const port = createAdminSessionPort()
    await expect(port.ensureSignMaterial(false)).resolves.toBeNull()
    expect(mocks.singletonSign).not.toHaveBeenCalled()
  })

  it('signed 请求的 prepare 只读 AES key，不重取、不递归、不挂起', async () => {
    const adapter: AxiosAdapter = async (config) =>
      ({
        data: { code: 20000, msg: 'ok', data: { ok: true } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }) as AxiosResponse
    let signInputHeaders: Record<string, string> | undefined
    const signer: SignerPort = {
      sign: vi.fn((input) => {
        signInputHeaders = input.headers
        return { 'X-Sign': 'browser-64hex', 'X-Nonce': 'n', 'X-Timestamp': '1' }
      }),
    }
    const accessToken = makeAccessToken()
    await getAdminAuthClient().commitAuthResponse(
      { accessToken, sessionKey: 'sk-login' },
      { mode: 'login' },
    )
    const client = createBusinessAxiosClient({
      profile: 'admin-web',
      originalConfig: { adapter },
      session: createAdminSessionPort(),
      signer,
      codeOverrides: ADMIN_CODE_OVERRIDES,
      endpoints: ADMIN_ENDPOINTS,
      effects: {},
    })

    await expect(client.get({ url: '/system/locale/message/zh_CN' })).resolves.toEqual({ ok: true })
    expect(signer.sign).toHaveBeenCalledTimes(1)
    expect(signInputHeaders?.Authorization).toBe(`Bearer ${accessToken}`)
    expect(mocks.singletonSign).not.toHaveBeenCalled()
  })
})
