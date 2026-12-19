import { Buffer } from 'node:buffer'
import {
  AuthRoutes,
  ClientType,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAuthSession,
  clearDeviceId,
  getAccessToken,
  getAuthSession,
  getRefreshToken,
  getSignCredentials,
  setAuthSession,
  setRefreshToken,
  setSignCredentials,
} from '@/api/auth-token'
import { subscribeAuthSessionChange } from '@/api/session-events'
import { axiosInstance } from '@/http/axios-client'
import { MiniAppHttpError, MiniAppSignChannelUnavailableError } from '@/http/http-client'
import { getMiniAppAuthClient, resetMiniAppAuthClientForTests } from '../auth-client'

/**
 * miniapp 的 auth-sdk 接入回归（`business/auth-client.ts` + `business/session.ts`）：
 * refresh 单飞 / 40102-rotate 单端终态 / 40122 保留 / signKey 单飞与 force / version 陈旧守卫 /
 * 清理（AT/RT/signKey/keep-alive/logout/路由）/ 冷启动恢复。存储用真实 wx 适配层的内存兜底
 * （Node 无 wx → `@/utils/storage` 自动退内存），HTTP 用 `axiosInstance.post` 替身。
 */

const NOW_SEC = Math.floor(Date.now() / 1000)

function makeToken(overrides: Record<string, unknown> = {}): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    userName: 'alice',
    userId: 'u1',
    realm: 'app',
    ct: ClientType.MINIAPP,
    sid: 'sid-1',
    mfaVerified: false,
    exp: NOW_SEC + 3600,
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

async function login(
  options: { accessToken?: string; refreshToken?: string; sessionKey?: string; sid?: string } = {},
) {
  const client = getMiniAppAuthClient()
  const accessToken = options.accessToken ?? makeToken({ sid: options.sid ?? 'sid-1' })
  await client.commitAuthResponse(
    {
      accessToken,
      refreshToken: options.refreshToken ?? 'rt-1',
      sessionKey: options.sessionKey ?? 'sk-1',
      clientType: ClientType.MINIAPP,
    },
    { mode: 'login', requireRefreshToken: true },
  )
  return { client, accessToken }
}

describe('miniapp auth-sdk 会话接入', () => {
  const events: string[] = []
  let unsubscribe: (() => void) | undefined

  beforeEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
    clearDeviceId()
    resetMiniAppAuthClientForTests()
    events.length = 0
    unsubscribe = subscribeAuthSessionChange((reason) => events.push(reason))
  })

  afterEach(() => {
    unsubscribe?.()
    unsubscribe = undefined
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    clearAuthSession()
    resetMiniAppAuthClientForTests()
  })

  it('登录提交：AT/RT/sessionKey 落 wx 存储、旧 signKey 清掉、version 1、发 login 事件', async () => {
    setSignCredentials({
      signKey: 'old-key',
      signKeyId: 'old-id',
      expiresAt: NOW_SEC * 1000 + 1000,
    })
    const { client, accessToken } = await login({ sessionKey: 'sk-login' })

    expect(getAccessToken()).toBe(accessToken)
    expect(getRefreshToken()).toBe('rt-1')
    expect(getAuthSession()).toMatchObject({ sessionKey: 'sk-login', userName: 'alice' })
    expect(getSignCredentials()).toBeNull()
    expect(events).toEqual(['login'])

    const snapshot = client.getSnapshot()
    expect(snapshot).toMatchObject({
      status: 'authenticated',
      version: 1,
      session: {
        userName: 'alice',
        userId: 'u1',
        realm: 'app',
        clientType: 'miniapp',
        sid: 'sid-1',
        mfaVerified: false,
      },
    })
    expect(JSON.stringify(snapshot)).not.toContain(accessToken)
    expect(JSON.stringify(snapshot)).not.toContain('rt-1')
  })

  it('并发 refresh 单飞：只发一次 /auth/refresh，写回 AT/RT（保留 sessionKey），version 递增，事件 refresh', async () => {
    const { client, accessToken } = await login()
    const nextAt = makeToken({ sid: 'sid-1', jti: 'rotated' })
    const pending = deferred<{ accessToken: string; refreshToken: string; clientType: string }>()
    const postSpy = vi.spyOn(axiosInstance, 'post').mockReturnValue(pending.promise as never)

    const first = client.refresh()
    const second = client.refresh()
    await Promise.resolve()
    expect(postSpy).toHaveBeenCalledTimes(1)
    expect(postSpy).toHaveBeenCalledWith({ url: AuthRoutes.REFRESH })

    pending.resolve({ accessToken: nextAt, refreshToken: 'rt-2', clientType: 'miniapp' })
    await Promise.all([first, second])

    expect(postSpy).toHaveBeenCalledTimes(1)
    expect(getAccessToken()).toBe(nextAt)
    expect(getRefreshToken()).toBe('rt-2')
    expect(getAuthSession()?.sessionKey).toBe('sk-1')
    expect(getAccessToken()).not.toBe(accessToken)
    expect(client.getSnapshot().version).toBe(2)
    expect(events).toEqual(['login', 'refresh'])
  })

  it('刷新后角色 / 授权版本变化 → 发 role-change 事件（不是 refresh）', async () => {
    await login()
    const nextAt = makeToken({ roleNames: ['super'], currentRole: 'super', av: 2 })
    vi.spyOn(axiosInstance, 'post').mockResolvedValue({
      accessToken: nextAt,
      refreshToken: 'rt-2',
      clientType: 'miniapp',
    })

    await getMiniAppAuthClient().refresh()

    expect(events).toEqual(['login', 'role-change'])
  })

  it('40102 + revokeReason=rotate：miniapp 单端终态 —— 不宽限重试、清 AT/RT/signKey、logout 事件、reLaunch', async () => {
    const wx = setStubWx()
    const { client } = await login()
    setSignCredentials({ signKey: 'k', signKeyId: 'kid', expiresAt: NOW_SEC * 1000 + 3_600_000 })
    const postSpy = vi.spyOn(axiosInstance, 'post').mockRejectedValue(
      new MiniAppHttpError(Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, 'rotate grace', {
        meta: { revokeReason: 'rotate' },
      }),
    )

    await expect(client.refresh()).rejects.toMatchObject({
      code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    })

    expect(postSpy).toHaveBeenCalledTimes(1)
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(getSignCredentials()).toBeNull()
    expect(events).toEqual(['login', 'logout'])
    expect(client.getSnapshot()).toMatchObject({ status: 'anonymous', version: 2 })
    expect(wx.reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('40122 能力拒绝：保留 AT/RT/signKey，不清态、不 reLaunch、不 logout', async () => {
    const { client } = await login()
    setSignCredentials({ signKey: 'k', signKeyId: 'kid', expiresAt: NOW_SEC * 1000 + 3_600_000 })
    vi.spyOn(axiosInstance, 'post').mockRejectedValue(
      new MiniAppHttpError(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'not allowed', {
        kind: 'capability',
      }),
    )

    await expect(client.refresh()).rejects.toMatchObject({
      code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    })

    expect(getAccessToken()).not.toBe('')
    expect(getRefreshToken()).toBe('rt-1')
    expect(getSignCredentials()?.signKey).toBe('k')
    expect(events).toEqual(['login'])
  })

  it('刷新响应缺新 RT ⇒ 拒绝并清态（native 轮换必须回新 jti）', async () => {
    const { client } = await login()
    vi.spyOn(axiosInstance, 'post').mockResolvedValue({
      accessToken: makeToken({ sid: 'sid-1' }),
      clientType: 'miniapp',
    })

    await expect(client.refresh()).rejects.toMatchObject({ code: 'MISSING_REFRESH_TOKEN' })

    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(client.getSnapshot().status).toBe('anonymous')
  })

  it('signKey：ensure(false) 单飞签发并落盘，命中缓存不再签发；force 重新签发', async () => {
    const { client } = await login()
    const first = deferred<{ signKey: string; signKeyId: string; expiresAt: number }>()
    const postSpy = vi.spyOn(axiosInstance, 'post').mockReturnValue(first.promise as never)

    const pending = [client.ensureSignMaterial(false), client.ensureSignMaterial(false)]
    await Promise.resolve()
    expect(postSpy).toHaveBeenCalledTimes(1)
    expect(postSpy).toHaveBeenCalledWith({ url: SecurityRoutes.SIGN_MINIAPP_KEY })

    const expiresAt = NOW_SEC * 1000 + 3_600_000
    first.resolve({ signKey: 'k1', signKeyId: 'kid1', expiresAt })
    const [m1, m2] = await Promise.all(pending)
    expect(m1).toMatchObject({ signKey: 'k1', signKeyId: 'kid1', expiresAt })
    expect(m2).toMatchObject({ signKey: 'k1', signKeyId: 'kid1', expiresAt })
    expect(getSignCredentials()).toEqual({ signKey: 'k1', signKeyId: 'kid1', expiresAt })

    // 取消缓存命中：非 force 直接复用（不再发签发请求）。
    await client.ensureSignMaterial(false)
    expect(postSpy).toHaveBeenCalledTimes(1)

    // force：重新签发并覆盖存储。
    postSpy.mockResolvedValueOnce({ signKey: 'k2', signKeyId: 'kid2', expiresAt })
    const forced = await client.ensureSignMaterial(true)
    expect(forced).toMatchObject({ signKey: 'k2', signKeyId: 'kid2' })
    expect(postSpy).toHaveBeenCalledTimes(2)
    expect(getSignCredentials()?.signKeyId).toBe('kid2')
  })

  it('signKey 签发 40122（缓存过期后的常规签发）⇒ 包装为能力错误、保留会话与旧 signKey', async () => {
    const { client } = await login()
    // 旧 signKey 已过期（不是 force：force 按协调器语义先 clear 旧材料再签）。
    const old = { signKey: 'old-key', signKeyId: 'old-id', expiresAt: 1 }
    setSignCredentials(old)
    vi.spyOn(axiosInstance, 'post').mockRejectedValue(
      new MiniAppHttpError(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'not allowed', {
        kind: 'capability',
      }),
    )

    const error = await client.ensureSignMaterial(false).catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(MiniAppSignChannelUnavailableError)
    expect(error).toMatchObject({ code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED })
    expect(getAccessToken()).not.toBe('')
    expect(getSignCredentials()).toEqual(old)
  })

  it('version 陈旧：刷新在途时重新登录，旧刷新响应被丢弃，不覆盖新会话、不跑 version++', async () => {
    const { client } = await login({ accessToken: makeToken({ sid: 'sid-1' }) })
    const pending = deferred<{ accessToken: string; refreshToken: string }>()
    vi.spyOn(axiosInstance, 'post').mockReturnValue(pending.promise as never)

    const refreshing = client.refresh()
    await Promise.resolve()

    const loginToken = makeToken({ sid: 'sid-2' })
    await client.commitAuthResponse(
      {
        accessToken: loginToken,
        refreshToken: 'rt-new',
        sessionKey: 'sk-new',
        clientType: ClientType.MINIAPP,
      },
      { mode: 'login', requireRefreshToken: true },
    )
    expect(client.getSnapshot().version).toBe(2)

    pending.resolve({
      accessToken: makeToken({ sid: 'sid-1', jti: 'stale' }),
      refreshToken: 'rt-stale',
    })
    await refreshing

    expect(getAccessToken()).toBe(loginToken)
    expect(getRefreshToken()).toBe('rt-new')
    expect(getAuthSession()?.sessionKey).toBe('sk-new')
    expect(client.getSnapshot().version).toBe(2)
    expect(events).toEqual(['login', 'login'])
  })

  it('clearSession：清 AT/RT/signKey + logout 事件 + reLaunch；幂等且 version 递增', async () => {
    const wx = setStubWx()
    const { client } = await login()
    setSignCredentials({ signKey: 'k', signKeyId: 'kid', expiresAt: NOW_SEC * 1000 + 3_600_000 })

    await client.clearSession('unauthenticated')

    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(getSignCredentials()).toBeNull()
    expect(events).toEqual(['login', 'logout'])
    expect(client.getSnapshot()).toMatchObject({ status: 'anonymous', version: 2 })
    expect(wx.reLaunch).toHaveBeenCalledTimes(1)

    await client.clearSession('manual')
    expect(client.getSnapshot().version).toBe(3)
  })

  it('冷启动恢复：重建单例后从 wx 存储读回会话；AT 过期 → refresh → restored', async () => {
    const first = getMiniAppAuthClient()
    const at = makeToken({ sid: 'sid-1' })
    await first.commitAuthResponse(
      { accessToken: at, refreshToken: 'rt-1', sessionKey: 'sk-1', clientType: ClientType.MINIAPP },
      { mode: 'login', requireRefreshToken: true },
    )
    resetMiniAppAuthClientForTests()

    const restored = getMiniAppAuthClient()
    // 新实例 version 从 0 开始，但会话记录 / status 来自持久化端口。
    expect(restored.getSnapshot()).toMatchObject({ status: 'authenticated', version: 0 })
    await expect(restored.restore()).resolves.toBe('restored')
    expect(restored.getSnapshot().version).toBe(1)

    // 过期 AT：重建后 restore 走 SDK refresh（body RT / 本端 header RT）换新 AT。
    setAuthSession({
      accessToken: makeToken({ exp: NOW_SEC - 10 }),
      sessionKey: '',
      userName: 'alice',
    })
    setRefreshToken('rt-1')
    resetMiniAppAuthClientForTests()
    const nextAt = makeToken({ sid: 'sid-1' })
    const postSpy = vi.spyOn(axiosInstance, 'post').mockResolvedValue({
      accessToken: nextAt,
      refreshToken: 'rt-2',
      clientType: ClientType.MINIAPP,
    })

    const fresh = getMiniAppAuthClient()
    await expect(fresh.restore()).resolves.toBe('restored')
    expect(postSpy).toHaveBeenCalledWith({ url: AuthRoutes.REFRESH })
    expect(getAccessToken()).toBe(nextAt)
    expect(getRefreshToken()).toBe('rt-2')
  })
})

function setStubWx(): { reLaunch: ReturnType<typeof vi.fn> } {
  const reLaunch = vi.fn()
  vi.stubGlobal('wx', { reLaunch })
  return { reLaunch }
}
