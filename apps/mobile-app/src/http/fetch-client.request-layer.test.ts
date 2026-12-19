import { AuthRoutes } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import {
  accessTokenFor,
  authSuccess,
  bodyOf,
  createRecordingFetch,
  createTestStore,
  failure,
  headerOf,
  jsonResponse,
  success,
  TEST_NOW,
} from './__tests__/test-utils'
import { createFetchHttpClient } from './fetch-client'

const BASE_URL = 'https://api.example/w/v1'
const FIXED_NONCE = 'f'.repeat(32)
const SIGN_KEY = 'e'.repeat(64)

function signKeyPayload(keyId = 'kid-1') {
  return { signKey: SIGN_KEY, signKeyId: keyId, expiresAt: TEST_NOW + 3_600_000 }
}

function nextAccessToken(realm: 'admin' | 'app' = 'admin', expSeconds = 7_200): string {
  return accessTokenFor({
    clientType: 'mobile-app',
    realm,
    userName: 'tester',
    expSeconds: Math.floor(TEST_NOW / 1000) + expSeconds,
  })
}

function createClient(
  store: ReturnType<typeof createTestStore>['store'],
  handler: Parameters<typeof createRecordingFetch>[0],
  extra: {
    onSessionCleared?: (reason: 'duplicate' | 'client-mismatch' | 'expired') => void
    onNotify?: (input: unknown) => void
  } = {},
) {
  const recording = createRecordingFetch(handler)
  const client = createFetchHttpClient({
    baseURL: BASE_URL,
    sessionStore: store,
    fetch: recording.fetch,
    now: () => TEST_NOW,
    nonce: () => FIXED_NONCE,
    language: () => 'zh_CN',
    ...(extra.onSessionCleared === undefined ? {} : { onSessionCleared: extra.onSessionCleared }),
    ...(extra.onNotify === undefined ? {} : { onNotify: extra.onNotify }),
  })
  return { client, calls: recording.calls }
}

function createFlushStore(realm: 'admin' | 'app' = 'admin') {
  const flush = vi.fn(async () => undefined)
  const store = createSessionStore({ ...createMemoryStorage(), flush })
  store.setDeviceId(`d1_${'a'.repeat(32)}`)
  store.setSession({
    accessToken: accessTokenFor({ clientType: 'mobile-app', realm, userName: 'tester' }),
    refreshToken: 'rt-1',
    sessionKey: 'session-key-1',
    userName: 'tester',
  })
  return { store, flush }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function isSignKey(call: { url: string }): boolean {
  return call.url.includes('/security/sign/miniapp/key')
}

describe('fetch-client × @walnut/request：响应码策略对齐', () => {
  it('40102 + meta.revokeReason=rotate → 保留会话、不回调、不 notify（共享层收紧，多端宽限语义）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const cleared = vi.fn()
    const { client, calls } = createClient(
      store,
      ({ url }) =>
        isSignKey({ url })
          ? jsonResponse(success(signKeyPayload()))
          : jsonResponse(
              { code: 40102, msg: 'rotate grace', data: null, meta: { revokeReason: 'rotate' } },
              401,
            ),
      { onSessionCleared: cleared },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40102,
      kind: 'refresh-race',
    })

    expect(store.getSession()).not.toBeNull()
    expect(cleared).not.toHaveBeenCalled()
    expect(calls.filter((call) => !isSignKey(call))).toHaveLength(1)
  })

  it('40100 保留 mobile legacy：只抛错、不清态（canonical terminal 被 override 为 business）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const cleared = vi.fn()
    const notify = vi.fn()
    const { client } = createClient(
      store,
      () => jsonResponse(failure(40100, 'unauthenticated'), 401),
      { onSessionCleared: cleared, onNotify: notify },
    )

    await expect(
      client.post({ url: AuthRoutes.OPAQUE_LOGIN_START, data: { identifier: 'x' } }),
    ).rejects.toMatchObject({ code: 40100, kind: 'business' })

    expect(store.getSession()).not.toBeNull()
    expect(cleared).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it.each([40114, 40115, 40118])(
    '%s 生命周期信号：不清态、不自动 notify、保留原码',
    async (code) => {
      const { store } = createTestStore({ realm: 'admin', withSession: true })
      const cleared = vi.fn()
      const notify = vi.fn()
      const { client } = createClient(
        store,
        ({ url }) =>
          isSignKey({ url })
            ? jsonResponse(success(signKeyPayload()))
            : jsonResponse(failure(code, `signal ${code}`), 401),
        { onSessionCleared: cleared, onNotify: notify },
      )

      const error = await client.get({ url: '/system/user/me' }).catch((e: unknown) => e)

      expect(error).toMatchObject({ code })
      expect(store.getSession()).not.toBeNull()
      expect(cleared).not.toHaveBeenCalled()
      expect(notify).not.toHaveBeenCalled()
    },
  )

  it.each([40123, 40124])(
    '%s 终态：清 AT/RT/signKey + 清 MFA 标记 + await flush + 回调 expired',
    async (code) => {
      const { store, flush } = createFlushStore()
      const cleared = vi.fn()
      const { client } = createClient(
        store,
        ({ url }) =>
          isSignKey({ url })
            ? jsonResponse(success(signKeyPayload()))
            : jsonResponse(failure(code, 'session ended'), 401),
        { onSessionCleared: cleared },
      )

      await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code })

      expect(store.getSession()).toBeNull()
      expect(store.getSignCredentials()).toBeNull()
      expect(flush).toHaveBeenCalled()
      expect(cleared).toHaveBeenCalledWith('expired')
    },
  )

  it('40112 耗尽：mobile legacy signRetryExhausted=business → 保留会话、notify 一次、不再重签', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const cleared = vi.fn()
    const notify = vi.fn()
    let keyIssues = 0
    let businessCalls = 0
    const { client, calls } = createClient(
      store,
      ({ url }) => {
        if (isSignKey({ url })) {
          keyIssues += 1
          return jsonResponse(success(signKeyPayload(`kid-${keyIssues}`)))
        }
        businessCalls += 1
        return jsonResponse(failure(40112, 'invalid signature'), 401)
      },
      { onSessionCleared: cleared, onNotify: notify },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40112 })

    expect(businessCalls).toBe(2) // 首次 + 一次重签重放
    expect(keyIssues).toBe(2) // 初始 + 40112 强制重签
    expect(calls.filter((call) => !isSignKey(call))).toHaveLength(2)
    expect(store.getSession()).not.toBeNull()
    expect(cleared).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(1)
  })
})

describe('fetch-client × @walnut/request：单飞 refresh / 陈旧守卫 / 预热点', () => {
  it('并发 40101（40120 同类）只 refresh 一次、只签一次 signKey，全部用新 AT 重放成功', async () => {
    const realm = 'admin'
    const { store } = createTestStore({ realm, withSession: true, refreshToken: 'rt-1' })
    const nextAt = nextAccessToken(realm)
    const cleared = vi.fn()
    let refreshCalls = 0
    let signKeyCalls = 0
    let initialFailures = 0
    const refreshGate = deferred()
    const { client, calls } = createClient(
      store,
      async ({ url, init }) => {
        if (url.endsWith('/auth/refresh')) {
          refreshCalls += 1
          // 等两个并发请求的 40101 都进入单飞刷新后再放行，避免“刷新先完成 → 另一笔被陈旧守卫判 stale”的时序。
          await refreshGate.promise
          return jsonResponse(success(authSuccess(nextAt, 'rt-2')))
        }
        if (isSignKey({ url })) {
          signKeyCalls += 1
          return jsonResponse(success(signKeyPayload()))
        }
        const auth = headerOf({ url, init }, 'Authorization')
        if (auth === `Bearer ${nextAt}`) {
          return jsonResponse(success({ path: url, at: 'new' }))
        }
        initialFailures += 1
        return jsonResponse(failure(40101, 'AT expired'), 401)
      },
      { onSessionCleared: cleared },
    )

    const pending = [
      client.get<{ path: string; at: string }>({ url: '/system/user/me' }),
      client.get<{ path: string; at: string }>({ url: '/system/locale/message/zh_CN' }),
    ] as const
    await vi.waitFor(() => expect(initialFailures).toBe(2))
    // 给两笔 40101 的 interpret 足够时间挂到同一个 pendingRefresh 上，再放行 refresh 响应。
    await new Promise((resolve) => setTimeout(resolve, 10))
    refreshGate.resolve()
    const [first, second] = await Promise.all(pending)

    expect(first.at).toBe('new')
    expect(second.at).toBe('new')
    expect(refreshCalls).toBe(1)
    expect(signKeyCalls).toBe(1)
    expect(store.getSession()?.refreshToken).toBe('rt-2')
    expect(store.getSession()?.accessToken).toBe(nextAt)
    expect(cleared).not.toHaveBeenCalled()

    const refreshCallsRecorded = calls.filter((call) => call.url.endsWith('/auth/refresh'))
    expect(refreshCallsRecorded).toHaveLength(1)
    expect(bodyOf(refreshCallsRecorded[0]!)).toEqual({ refreshToken: 'rt-1' })
    expect(headerOf(refreshCallsRecorded[0]!, 'Authorization')).toBeUndefined()
    const businessCalls = calls.filter(
      (call) =>
        call.url.endsWith('/system/user/me') || call.url.endsWith('/system/locale/message/zh_CN'),
    )
    expect(businessCalls).toHaveLength(4)
    expect(headerOf(businessCalls[0]!, 'Authorization')).toContain('Bearer ')
  })

  it('40101 后 refresh 5xx：保留会话（canonical 收紧；旧实现会清态）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const cleared = vi.fn()
    let refreshCalls = 0
    const { client } = createClient(
      store,
      ({ url }) => {
        if (isSignKey({ url })) return jsonResponse(success(signKeyPayload()))
        if (url.endsWith('/auth/refresh')) {
          refreshCalls += 1
          return jsonResponse(failure(50301, 'refresh backend down'), 500)
        }
        return jsonResponse(failure(40101, 'AT expired'), 401)
      },
      { onSessionCleared: cleared },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 50301 })

    expect(refreshCalls).toBe(1)
    expect(store.getSession()).not.toBeNull()
    expect(cleared).not.toHaveBeenCalled()
  })

  it('陈旧守卫：刷新换 AT 后，旧会话的迟到 401 标记 stale-session，不清新会话、不回调', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true, refreshToken: 'rt-1' })
    const nextAt = nextAccessToken('admin')
    const cleared = vi.fn()
    const slowStarted = deferred()
    const releaseSlow = deferred()
    const { client } = createClient(
      store,
      async ({ url }) => {
        if (isSignKey({ url })) return jsonResponse(success(signKeyPayload()))
        if (url.endsWith('/auth/refresh')) {
          return jsonResponse(success(authSuccess(nextAt, 'rt-2')))
        }
        slowStarted.resolve()
        await releaseSlow.promise
        return jsonResponse(failure(40102, 'refresh token expired'), 401)
      },
      { onSessionCleared: cleared },
    )

    const slow = client.get({ url: '/slow' }).catch((error: unknown) => error)
    await slowStarted.promise
    await client.refresh()
    releaseSlow.resolve()
    const error = await slow

    expect(error).toMatchObject({ code: 40102, kind: 'stale-session' })
    expect(store.getSession()?.accessToken).toBe(nextAt)
    expect(cleared).not.toHaveBeenCalled()
  })

  it('signKey 签发本身 40101：先 refresh 再重签，外层业务请求直接带新 AT（不被陈旧守卫误伤）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true, refreshToken: 'rt-1' })
    const nextAt = nextAccessToken('admin')
    let refreshCalls = 0
    const signKeyAuth: Array<string | undefined> = []
    let businessAuth: string | undefined
    const { client } = createClient(store, ({ url, init }) => {
      if (url.endsWith('/auth/refresh')) {
        refreshCalls += 1
        return jsonResponse(success(authSuccess(nextAt, 'rt-2')))
      }
      const auth = headerOf({ url, init }, 'Authorization')
      if (isSignKey({ url })) {
        signKeyAuth.push(auth)
        return auth === `Bearer ${nextAt}`
          ? jsonResponse(success(signKeyPayload('kid-new')))
          : jsonResponse(failure(40101, 'AT expired'), 401)
      }
      businessAuth = auth
      return jsonResponse(success({ ok: true }))
    })

    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({ ok: true })

    expect(refreshCalls).toBe(1)
    expect(signKeyAuth).toHaveLength(2)
    expect(signKeyAuth[0]).not.toBe(`Bearer ${nextAt}`)
    expect(signKeyAuth[1]).toBe(`Bearer ${nextAt}`)
    expect(businessAuth).toBe(`Bearer ${nextAt}`)
    expect(store.getSession()?.accessToken).toBe(nextAt)
  })

  it('直接 client.refresh：网络错误按 clearOnFailure 决定清态/保留（旧失败矩阵保留）', async () => {
    const kept = createFlushStore()
    const keptCleared = vi.fn()
    const keptClient = createClient(
      kept.store,
      () => {
        throw new TypeError('offline')
      },
      { onSessionCleared: keptCleared },
    )
    await expect(keptClient.client.refresh({ clearOnFailure: false })).rejects.toMatchObject({
      code: 0,
      kind: 'transport',
    })
    expect(kept.store.getSession()).not.toBeNull()
    expect(keptCleared).not.toHaveBeenCalled()

    const cleared = createFlushStore()
    const clearedCb = vi.fn()
    const clearedClient = createClient(
      cleared.store,
      () => {
        throw new TypeError('offline')
      },
      { onSessionCleared: clearedCb },
    )
    await expect(clearedClient.client.refresh()).rejects.toMatchObject({
      code: 0,
      kind: 'transport',
    })
    expect(cleared.store.getSession()).toBeNull()
    expect(cleared.flush).toHaveBeenCalled()
    expect(clearedCb).toHaveBeenCalledWith('expired')
  })
})

describe('fetch-client × @walnut/request：端点策略 / wire 保真', () => {
  it('已有会话时 unsigned 端点（OTP send）仍带 Authorization，但不签 X-Sign、不签发 signKey', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const { client, calls } = createClient(store, () => jsonResponse(success(true)))

    await expect(
      client.post({
        url: AuthRoutes.OTP_SEND,
        data: { type: 'email', identifier: 'admin@example.com' },
      }),
    ).resolves.toBe(true)

    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.url).toBe(`${BASE_URL}${AuthRoutes.OTP_SEND}`)
    expect(headerOf(call, 'Authorization')).toMatch(/^Bearer /)
    expect(headerOf(call, 'X-Sign')).toBeUndefined()
    expect(headerOf(call, 'x-client-type')).toBe('mobile-app')
  })

  it('40113 只重放（不失效 signKey）：两次请求都用同一 kid；不额外签发 signKey', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    let businessCalls = 0
    let keyIssues = 0
    const { client, calls } = createClient(store, ({ url }) => {
      if (isSignKey({ url })) {
        keyIssues += 1
        return jsonResponse(success(signKeyPayload('kid-1')))
      }
      businessCalls += 1
      return businessCalls === 1
        ? jsonResponse(failure(40113, 'expired signature'), 401)
        : jsonResponse(success({ ok: true }))
    })

    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({ ok: true })

    expect(keyIssues).toBe(1)
    const business = calls.filter((call) => !isSignKey(call))
    expect(business).toHaveLength(2)
    expect(headerOf(business[0]!, 'X-Sign')).toMatch(/^v1\.kid-1\.[0-9a-f]{64}$/)
    expect(headerOf(business[1]!, 'X-Sign')).toMatch(/^v1\.kid-1\.[0-9a-f]{64}$/)
    expect(store.getSession()).not.toBeNull()
  })

  it('cAP challenge 自身不签 X-Sign、不自动求解；有会话时仍带 Authorization（旧 wire 行为）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const cleared = vi.fn()
    const { client, calls } = createClient(
      store,
      () => jsonResponse(failure(40117, 'cap stale'), 401),
      { onSessionCleared: cleared },
    )

    await expect(client.post({ url: '/security/cap/challenge', data: {} })).rejects.toMatchObject({
      code: 40117,
    })

    expect(calls).toHaveLength(1)
    expect(headerOf(calls[0]!, 'Authorization')).toMatch(/^Bearer /)
    expect(headerOf(calls[0]!, 'X-Sign')).toBeUndefined()
    expect(headerOf(calls[0]!, 'X-Timestamp')).toBeUndefined()
    expect(store.getSession()).not.toBeNull()
    expect(cleared).not.toHaveBeenCalled()
  })
})
