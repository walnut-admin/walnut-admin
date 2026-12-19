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
  setAuthSession,
  setRefreshToken,
} from '@/api/auth-token'
import { subscribeAuthSessionChange } from '@/api/session-events'
import {
  configureMiniAppSignHandshake,
  getCachedSigningCredentials,
  resetMiniAppSignHandshakeForTests,
} from '@/api/sign-handshake'
import { axiosInstance } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import { getMiniAppAuthClient, resetMiniAppAuthClientForTests } from '../auth-client'

/**
 * miniapp 的 auth-sdk 接入回归（`business/auth-client.ts` + `business/session.ts`）：
 * refresh 单飞 / 40102-rotate 单端终态 / 40122 保留 / 浏览器式签名材料单飞与 force / version 陈旧守卫 /
 * 清理（AT/RT/sessionKey/keep-alive/logout/路由）/ 冷启动恢复。存储用真实 wx 适配层的内存兜底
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
    resetMiniAppSignHandshakeForTests()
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

  it('登录提交：AT/RT/sessionKey 落 wx 存储、旧签名材料清掉、version 1、发 login 事件', async () => {
    configureFakeHandshake()
    const { client, accessToken } = await login({ sessionKey: 'sk-login' })

    expect(getAccessToken()).toBe(accessToken)
    expect(getRefreshToken()).toBe('rt-1')
    expect(getAuthSession()).toMatchObject({ sessionKey: 'sk-login', userName: 'alice' })
    expect(getCachedSigningCredentials()).toBeNull()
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

  it('40102 + revokeReason=rotate：miniapp 单端终态 —— 不宽限重试、清 AT/RT/sessionKey、logout 事件、reLaunch', async () => {
    const wx = setStubWx()
    const { client } = await login()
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
    expect(getAuthSession()).toBeNull()
    expect(events).toEqual(['login', 'logout'])
    expect(client.getSnapshot()).toMatchObject({ status: 'anonymous', version: 2 })
    expect(wx.reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
  })

  it('40122 能力拒绝：保留 AT/RT/sessionKey，不清态、不 reLaunch、不 logout', async () => {
    const { client } = await login()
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
    expect(getAuthSession()?.sessionKey).toBe('sk-1')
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

  it('浏览器式签名材料：ensure(false) 单飞握手（challenge→initial→aes-key），命中内存缓存不再请求；force 重新握手', async () => {
    const { client } = await login()
    const calls = configureFakeHandshake({ aesKey: 'aes-key-from-server' })

    const pending = [client.ensureSignMaterial(false), client.ensureSignMaterial(false)]
    const [m1, m2] = await Promise.all(pending)
    expect(m1).toMatchObject({
      kind: 'miniapp-browser-sign',
      aesKey: 'aes-key-from-server',
      hkdfInfo: 'walnut-admin-api-sign-v1',
      sessionKey: 'sk-1',
    })
    expect(m2).toEqual(m1)
    expect(calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
    expect(calls[0]?.data).toEqual({
      rsaPubKey: '-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----',
      force: true,
    })
    expect(calls[1]?.data).toMatchObject({
      force: true,
      challengeId: 'challenge-id-1',
      nonce: 'nonce-from-challenge',
    })
    expect(getCachedSigningCredentials()).toEqual({
      aesKey: 'aes-key-from-server',
      hkdfInfo: 'walnut-admin-api-sign-v1',
    })
    expect(JSON.stringify(getCachedSigningCredentials())).not.toContain('sk-1')

    // 缓存命中：非 force 直接复用（不再请求）。
    await client.ensureSignMaterial(false)
    expect(calls).toHaveLength(3)

    // force：重新走一遍握手（40112/40113 自愈），覆盖内存 aesKey。
    const forced = await client.ensureSignMaterial(true)
    expect(forced).toMatchObject({ kind: 'miniapp-browser-sign', sessionKey: 'sk-1' })
    expect(calls).toHaveLength(6)
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_CHALLENGE)).toHaveLength(2)
  })

  it('握手被 40122 能力拒绝 ⇒ 原样抛错、保留会话（不落 signKey / 不清态）', async () => {
    const { client } = await login()
    configureFakeHandshake({
      challengeError: new MiniAppHttpError(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'not allowed', {
        kind: 'capability',
      }),
    })

    const error = await client.ensureSignMaterial(false).catch((reason: unknown) => reason)

    expect(error).toMatchObject({ code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED })
    expect(getAccessToken()).not.toBe('')
    expect(getCachedSigningCredentials()).toBeNull()
    expect(getAuthSession()?.sessionKey).toBe('sk-1')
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

  it('clearSession：清 AT/RT/sessionKey + 内存签名材料 + logout 事件 + reLaunch；幂等且 version 递增', async () => {
    const wx = setStubWx()
    configureFakeHandshake()
    const { client } = await login()
    await client.ensureSignMaterial(false)
    expect(getCachedSigningCredentials()).not.toBeNull()

    await client.clearSession('unauthenticated')

    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(getAuthSession()).toBeNull()
    expect(getCachedSigningCredentials()).toBeNull()
    expect(events).toEqual(['login', 'logout'])
    expect(client.getSnapshot()).toMatchObject({ status: 'anonymous', version: 2 })
    expect(wx.reLaunch).toHaveBeenCalledTimes(1)

    await client.clearSession('manual')
    expect(client.getSnapshot().version).toBe(3)
  })

  it('冷启动：重建单例后从 wx 存储读回会话；过期 AT 由端请求链 40101 → refresh（SDK 不再有 restore）', async () => {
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
    expect('restore' in restored).toBe(false)

    // 过期 AT：生产恢复由请求层 40101 触发 refresh（body RT / 本端 header RT）换新 AT。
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
    await fresh.refresh()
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

interface FakeHandshakeOptions {
  aesKey?: string
  hkdfInfo?: string
  challengeError?: unknown
}

/** 假设备端口（不做 keygen）+ 假握手服务端：记录 challenge→initial→aes-key 调用顺序。 */
function configureFakeHandshake(options: FakeHandshakeOptions = {}) {
  const calls: Array<{ url: string; data?: unknown }> = []
  configureMiniAppSignHandshake({
    post: async (config) => {
      calls.push(config)
      if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
        if (options.challengeError !== undefined) throw options.challengeError
        return {
          challengeId: 'challenge-id-1',
          challenge: 'Y2hhbGxlbmdl',
          expiresAt: Date.now() + 120_000,
        }
      }
      if (config.url === SecurityRoutes.SIGN_INITIAL) return true
      if (config.url === SecurityRoutes.SIGN_AES_KEY) {
        return {
          aesKey: 'ZW5jcnlwdGVk',
          hkdfInfo: options.hkdfInfo ?? 'walnut-admin-api-sign-v1',
        }
      }
      throw new Error(`unexpected handshake url: ${config.url}`)
    },
    devicePort: {
      ensure: async () => ({
        publicKeyPem: '-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----',
        decryptChallenge: async () => 'nonce-from-challenge',
        decryptResponseField: async () => options.aesKey ?? 'aes-key-from-server',
      }),
    },
  })
  return calls
}
