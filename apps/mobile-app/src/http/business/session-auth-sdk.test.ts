import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type { SessionClearedReason } from './session'
import { AuthRoutes, SecurityRoutes } from '@walnut/contract'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { accessTokenFor, authSuccess, makeJwt, TEST_NOW } from '@/http/__tests__/test-utils'
import { FetchHttpError, SignChannelUnavailableError } from '@/http/errors'
import { mfaStepUpTracker } from '@/session/mfa-step-up'
import { applyAuthResponse, createSessionStore, SESSION_STORAGE_KEYS } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { createMobileSessionBridge } from './session'

/**
 * mobile-app 的 auth-sdk 接入回归（`session/auth-client.ts` + `business/session.ts`）：
 * refresh 单飞 / 陈旧守卫 / 40102-rotate 保留 / 直接 refresh 失败矩阵 / signKey 单飞与 force /
 * 清理 + step-up 标记 / 登录提交通过往返。request 用路由替身（不启动 fetch / 网络）。
 */

const IDENTITY = { clientType: 'mobile-app' } as const
const SIGN_KEY = 'e'.repeat(64)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function signKeyPayload(kid = 'kid-1') {
  return { signKey: SIGN_KEY, signKeyId: kid, expiresAt: TEST_NOW + 3_600_000 }
}

/** 带 `sid` / `exp` 的 mobile-app AT（step-up 标记需要 sid）。 */
function sessionToken(overrides: Record<string, unknown> = {}): string {
  return makeJwt({
    userName: 'admin',
    userId: 'u1',
    realm: 'admin',
    ct: 'mobile-app',
    sid: 'sid-1',
    mfaSetup: true,
    mfaVerified: false,
    exp: Math.floor(TEST_NOW / 1000) + 3600,
    ...overrides,
  })
}

/** step-up 标记按真实时钟（`Date.now`）判过期：用真实 exp 的 AT 测 step-up 路径。 */
function liveSessionToken(overrides: Record<string, unknown> = {}): string {
  return sessionToken({ exp: Math.floor(Date.now() / 1000) + 3600, ...overrides })
}

function createBridge(
  options: {
    onCleared?: (reason: SessionClearedReason) => void
  } = {},
) {
  const flush = vi.fn(async () => undefined)
  const store = createSessionStore({ ...createMemoryStorage(), flush })
  store.setDeviceId(`d1_${'a'.repeat(32)}`)
  const request = vi.fn(async (_config: BusinessFetchRequestConfig): Promise<unknown> => {
    throw new Error('unexpected request in test')
  })
  const bridge = createMobileSessionBridge({
    store,
    now: () => TEST_NOW,
    request: request as never,
    ...(options.onCleared === undefined ? {} : { onCleared: options.onCleared }),
  })
  return { store, flush, request, bridge }
}

async function login(
  store: ReturnType<typeof createSessionStore>,
  at: string,
  extra: { refreshToken?: string; sessionKey?: string } = {},
) {
  return applyAuthResponse(
    store,
    {
      accessToken: at,
      refreshToken: extra.refreshToken ?? 'rt-1',
      sessionKey: extra.sessionKey ?? 'sk-1',
      clientType: 'mobile-app',
    },
    IDENTITY,
    { requireRefreshToken: true, requireSessionKey: true, mode: 'login' },
  )
}

beforeEach(() => {
  mfaStepUpTracker.clear()
  vi.restoreAllMocks()
})

describe('mobile auth-sdk 会话接入', () => {
  it('登录提交走 SDK：写会话、清旧 signKey、version 1、snapshot 无密', async () => {
    const { store, bridge } = createBridge()
    store.setSignCredentials({ signKey: 'old', signKeyId: 'old-kid', expiresAt: 1 })
    const at = sessionToken()

    const session = await login(store, at)

    expect(session).toMatchObject({ accessToken: at, refreshToken: 'rt-1', sessionKey: 'sk-1' })
    expect(store.getSession()).toEqual(session)
    expect(store.getSignCredentials()).toBeNull()
    expect(bridge.authClient.getSnapshot()).toMatchObject({
      status: 'authenticated',
      version: 1,
      session: { userName: 'admin', realm: 'admin', sid: 'sid-1', clientType: 'mobile-app' },
    })
    expect(JSON.stringify(bridge.authClient.getSnapshot())).not.toContain(at)
  })

  it('并发 refresh 单飞：只发一次 body RT /auth/refresh，写回 AT/RT（保留 sessionKey），await flush', async () => {
    const { store, bridge, request, flush } = createBridge()
    const firstAt = sessionToken()
    await login(store, firstAt)
    const nextAt = sessionToken({ jti: 'next' })
    const pending = deferred<unknown>()
    request.mockImplementation(async (config: BusinessFetchRequestConfig) => {
      if (config.url === AuthRoutes.REFRESH) return pending.promise
      throw new Error(`unexpected ${config.url}`)
    })
    flush.mockClear()

    const p1 = bridge.port.refresh()
    const p2 = bridge.authClient.refresh()
    const p3 = bridge.refresh({ clearOnFailure: false })
    await Promise.resolve()
    expect(request).toHaveBeenCalledTimes(1)

    pending.resolve(authSuccess(nextAt, 'rt-2', 'sk-1'))
    await Promise.all([p1, p2, p3])

    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith({
      url: AuthRoutes.REFRESH,
      method: 'POST',
      data: { refreshToken: 'rt-1' },
      _walnut: { policy: { auth: 'none', sign: 'none', endSession: 'none', notify: 'none' } },
    })
    expect(store.getSession()).toMatchObject({
      accessToken: nextAt,
      refreshToken: 'rt-2',
      sessionKey: 'sk-1',
    })
    expect(bridge.authClient.getSnapshot().version).toBe(2)
    expect(flush).toHaveBeenCalled()
  })

  it('刷新 40102-rotate：保留会话、不重试（单端）、不回调 onCleared', async () => {
    const { store, bridge, request } = createBridge({ onCleared: vi.fn() })
    await login(store, sessionToken())
    request.mockImplementation(async () => {
      throw new FetchHttpError(40102, 'rotate grace', { meta: { revokeReason: 'rotate' } })
    })

    await expect(bridge.refresh()).rejects.toMatchObject({ code: 40102 })
    await expect(bridge.refresh({ clearOnFailure: false })).rejects.toMatchObject({ code: 40102 })

    expect(request).toHaveBeenCalledTimes(2)
    expect(store.getSession()).not.toBeNull()
    expect(bridge.authClient.getSnapshot().status).toBe('authenticated')
  })

  it('version 陈旧：刷新在途时重新登录（applyAuthResponse），旧刷新响应被丢弃', async () => {
    const { store, bridge, request } = createBridge()
    const firstAt = sessionToken()
    await login(store, firstAt)
    const pending = deferred<unknown>()
    request.mockImplementation(async () => pending.promise)

    const refreshing = bridge.port.refresh()
    await Promise.resolve()

    const loginAt = sessionToken({ sid: 'sid-2' })
    await login(store, loginAt, { refreshToken: 'rt-new', sessionKey: 'sk-new' })
    expect(bridge.authClient.getSnapshot().version).toBe(2)

    pending.resolve(authSuccess(sessionToken({ jti: 'stale' }), 'rt-stale', 'sk-old'))
    await refreshing

    expect(store.getSession()).toMatchObject({
      accessToken: loginAt,
      refreshToken: 'rt-new',
      sessionKey: 'sk-new',
    })
    expect(bridge.authClient.getSnapshot().version).toBe(2)
  })

  it('直接 refresh 网络错误：clearOnFailure 决定清态 / 保留（旧失败矩阵保留）', async () => {
    const keptCb = vi.fn()
    const kept = createBridge({ onCleared: keptCb })
    await login(kept.store, sessionToken())
    kept.request.mockRejectedValue(new FetchHttpError(0, 'offline', { kind: 'transport' }))

    await expect(kept.bridge.refresh({ clearOnFailure: false })).rejects.toMatchObject({
      code: 0,
      kind: 'transport',
    })
    expect(kept.store.getSession()).not.toBeNull()
    expect(keptCb).not.toHaveBeenCalled()

    const clearedCb = vi.fn()
    const cleared = createBridge({ onCleared: clearedCb })
    await login(cleared.store, sessionToken())
    cleared.store.setSignCredentials(signKeyPayload())
    cleared.request.mockRejectedValue(new FetchHttpError(0, 'offline', { kind: 'transport' }))

    await expect(cleared.bridge.refresh()).rejects.toMatchObject({ code: 0, kind: 'transport' })
    expect(cleared.store.getSession()).toBeNull()
    expect(cleared.store.getSignCredentials()).toBeNull()
    expect(clearedCb).toHaveBeenCalledWith('expired')
  })

  it('直接 refresh 终态：clearOnFailure:false 仍然清态（恢复路径旧语义），onCleared(expired)', async () => {
    const onCleared = vi.fn()
    const { store, bridge, request } = createBridge({ onCleared })
    await login(store, sessionToken())
    request.mockRejectedValue(new FetchHttpError(40121, 'client mismatch'))

    await expect(bridge.refresh({ clearOnFailure: false })).rejects.toMatchObject({ code: 40121 })

    expect(store.getSession()).toBeNull()
    expect(onCleared).toHaveBeenCalledTimes(1)
    expect(onCleared).toHaveBeenCalledWith('expired')
  })

  it('40101 触发的 port.refresh 遇到 40109/40121 等终态：由 request 层收口（adapter 不重复清）', async () => {
    const onCleared = vi.fn()
    const { store, bridge, request } = createBridge({ onCleared })
    await login(store, sessionToken())
    request.mockRejectedValue(new FetchHttpError(40121, 'client mismatch'))

    // port.refresh 默认 clearOnFailure=false：SDK 不自动清；error 交给 handleRefreshFailure。
    await expect(bridge.port.refresh()).rejects.toMatchObject({ code: 40121 })
    expect(store.getSession()).not.toBeNull()

    // request 层 endSession → port.clearSession(reason) → SDK 清 + 事件 → onCleared。
    await bridge.port.clearSession('client-mismatch')
    expect(store.getSession()).toBeNull()
    expect(onCleared).toHaveBeenCalledWith('client-mismatch')
  })

  it('signKey：ensure(false) 并发单飞，落安全存储 + flush；force 重签；40122 保留会话', async () => {
    const { store, bridge, request, flush } = createBridge()
    await login(store, sessionToken())
    const pending = deferred<unknown>()
    request.mockImplementation(async (config: BusinessFetchRequestConfig) => {
      if (config.url === SecurityRoutes.SIGN_MINIAPP_KEY) return pending.promise
      throw new Error(`unexpected ${config.url}`)
    })

    const both = [bridge.ensureSignKey(), bridge.port.ensureSignMaterial(false)]
    await Promise.resolve()
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith({
      url: SecurityRoutes.SIGN_MINIAPP_KEY,
      method: 'POST',
      _walnut: { policy: { auth: 'auto', sign: 'none', notify: 'none' } },
    })
    flush.mockClear()
    pending.resolve(signKeyPayload('kid-1'))
    const [first, second] = await Promise.all(both)
    expect(first).toMatchObject({ signKey: SIGN_KEY, signKeyId: 'kid-1' })
    expect(second).toMatchObject({ signKeyId: 'kid-1' })
    expect(store.getSignCredentials()).toEqual(signKeyPayload('kid-1'))
    expect(flush).toHaveBeenCalled()

    // 缓存命中不再签发。
    await bridge.ensureSignKey()
    expect(request).toHaveBeenCalledTimes(1)

    // force 重签并覆盖。
    request.mockResolvedValueOnce(signKeyPayload('kid-2'))
    await expect(bridge.port.ensureSignMaterial(true)).resolves.toMatchObject({
      signKeyId: 'kid-2',
    })
    expect(store.getSignCredentials()?.signKeyId).toBe('kid-2')

    // 40122 → SignChannelUnavailableError，会话与已有 signKey 保留（缓存已过期的常规签发，非 force：
    // force 按协调器语义会先 clear 旧材料）。
    const stale = { signKey: 'keep', signKeyId: 'keep-kid', expiresAt: TEST_NOW - 1 }
    store.setSignCredentials(stale)
    request.mockRejectedValueOnce(new FetchHttpError(40122, 'not allowed', { kind: 'capability' }))
    await expect(bridge.ensureSignKey()).rejects.toBeInstanceOf(SignChannelUnavailableError)
    expect(store.getSession()).not.toBeNull()
    expect(store.getSignCredentials()).toEqual(stale)
  })

  it('无会话 / 无 AT 时 ensureSignMaterial(false) 返回 null，不签发 signKey', async () => {
    const { store, bridge, request } = createBridge()
    expect(await bridge.port.ensureSignMaterial(false)).toBeNull()
    expect(request).not.toHaveBeenCalled()

    store.setSession({
      accessToken: '',
      refreshToken: 'rt-only',
      sessionKey: '',
      userName: '',
    })
    expect(await bridge.port.ensureSignMaterial(false)).toBeNull()
    expect(request).not.toHaveBeenCalled()
  })

  it('clearSession：清会话 / signKey / step-up 标记 + flush + onCleared（映射 client-mismatch）', async () => {
    const onCleared = vi.fn()
    const { store, bridge, flush } = createBridge({ onCleared })
    await login(store, liveSessionToken())
    store.setSignCredentials(signKeyPayload())
    expect(mfaStepUpTracker.markVerified(store.getSession())).toBe(true)
    expect(bridge.authClient.isStepUpVerified()).toBe(true)
    flush.mockClear()

    await bridge.port.clearSession('client-mismatch')

    expect(store.getSession()).toBeNull()
    expect(store.getSignCredentials()).toBeNull()
    expect(mfaStepUpTracker.isVerified(store.getSession())).toBe(false)
    expect(bridge.authClient.isStepUpVerified()).toBe(false)
    expect(flush).toHaveBeenCalled()
    expect(onCleared).toHaveBeenCalledTimes(1)
    expect(onCleared).toHaveBeenCalledWith('client-mismatch')
    expect(bridge.authClient.getSnapshot()).toMatchObject({ status: 'anonymous', version: 2 })
  })

  it('step-up：markStepUpVerified 走 SDK / mfaStepUpTracker；登录提交清旧标记', async () => {
    const { store, bridge } = createBridge()
    await login(store, liveSessionToken({ sid: 'sid-1' }))

    expect(bridge.authClient.markStepUpVerified()).toBe(true)
    expect(bridge.authClient.isStepUpVerified()).toBe(true)
    expect(mfaStepUpTracker.isVerified(store.getSession())).toBe(true)

    // 同 sid 的刷新保留标记；新登录（新 sid）清旧标记。
    await login(store, liveSessionToken({ sid: 'sid-2' }), {
      refreshToken: 'rt-2',
      sessionKey: 'sk-2',
    })
    expect(mfaStepUpTracker.isVerified(store.getSession())).toBe(false)
    expect(bridge.authClient.isStepUpVerified()).toBe(false)
  })

  it('signout：body RT 撤会话（best-effort）→ SDK 清态 + flush；不回调 onCleared', async () => {
    const onCleared = vi.fn()
    const { store, bridge, request } = createBridge({ onCleared })
    await login(store, sessionToken())
    mfaStepUpTracker.markVerified(store.getSession())
    request.mockImplementation(async (config: BusinessFetchRequestConfig) => {
      if (config.url === AuthRoutes.SIGNOUT) return true
      throw new Error(`unexpected ${config.url}`)
    })

    await bridge.signout()

    expect(request).toHaveBeenCalledWith({
      url: AuthRoutes.SIGNOUT,
      method: 'POST',
      data: { refreshToken: 'rt-1' },
      _walnut: { policy: { auth: 'none', sign: 'none', endSession: 'none', notify: 'none' } },
    })
    expect(store.getSession()).toBeNull()
    expect(store.getSignCredentials()).toBeNull()
    expect(mfaStepUpTracker.isVerified(store.getSession())).toBe(false)
    expect(onCleared).not.toHaveBeenCalled()
  })

  it('applyAuthResponse 失败（串端）：抛 MobileSessionError，不清已存会话', async () => {
    const { store, bridge } = createBridge()
    await login(store, sessionToken())
    const before = store.getSession()

    await expect(
      applyAuthResponse(
        store,
        { accessToken: accessTokenFor({ clientType: 'admin-mobile', realm: 'admin' }) },
        IDENTITY,
      ),
    ).rejects.toMatchObject({ code: 'CLIENT_MISMATCH' })
    expect(store.getSession()).toEqual(before)
    expect(bridge.authClient.getSnapshot().version).toBe(1)
  })

  it('登录提交清旧持久化 AT 的语义：login 先清旧会话，坏响应不留下半截会话', async () => {
    const { store, flush } = createBridge()
    await login(store, sessionToken())
    const before = store.getSession()

    // 缺 sessionKey（requireSessionKey）→ 校验失败先于清理：旧会话不动。
    await expect(
      applyAuthResponse(store, { accessToken: sessionToken(), refreshToken: 'rt-2' }, IDENTITY, {
        requireSessionKey: true,
        mode: 'login',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_TOKEN_PAYLOAD' })
    expect(store.getSession()).toEqual(before)

    // 写入后读不到（安全存储异步 flush 把记录删了）→ INVALID_TOKEN_PAYLOAD，且不复活旧会话。
    store.clearSession()
    const raw = createMemoryStorage()
    const broken = createSessionStore({
      ...raw,
      flush: async () => {
        raw.removeItem(SESSION_STORAGE_KEYS.SESSION)
      },
    })
    const bridge = createMobileSessionBridge({
      store: broken,
      now: () => TEST_NOW,
      request: (async () => {
        throw new Error('unused')
      }) as never,
    })
    await expect(
      login(broken, sessionToken(), { refreshToken: 'rt-x', sessionKey: 'sk-x' }),
    ).rejects.toMatchObject({ code: 'INVALID_TOKEN_PAYLOAD' })
    expect(broken.getSession()).toBeNull()
    expect(bridge.authClient.getSnapshot().status).toBe('anonymous')
    expect(flush).toBeDefined()
  })
})
