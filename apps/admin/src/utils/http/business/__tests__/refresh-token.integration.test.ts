import type {
  AuthEvent,
  AuthResponsePayload,
  AuthSessionRecord,
  AuthSnapshot,
  RefreshLockPort,
  RefreshTransportPort,
  SessionPersistencePort,
} from '@walnut/auth-sdk'
import type { SessionPort } from '@walnut/request/types'
// @vitest-environment node
import type { IncomingMessage, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createServer } from 'node:http'
import { AuthSessionError, createAuthClient } from '@walnut/auth-sdk'
import { AuthRoutes, ClientType, WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { isRotateRaceError, resolveCodePolicy } from '@walnut/request/code-policy'
import { createBusinessFetchClient } from '@walnut/request/fetch'
import { refreshWithPolicy } from '@walnut/request/refresh-policy'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * 三端 Refresh Token 集成：真实 request 层（fetch adapter）+ 真实 auth-sdk + 本地 node:http server。
 * 隔离端口，不接真实后端 / DB / Redis / dev / 生产；覆盖 40101→refresh→重放、40102-rotate、
 * 40109、40122、并发单飞、旧响应不覆盖新登录、退出后刷新失败、5xx/离线保留。
 * 端 app 的实际 adapter（Pinia / wx / Capacitor storage）由既有端测试覆盖；真机 / 真实浏览器多标签
 * / 真实后端 E2E 仍未跑（见 Round6 报告）。
 */

type Profile = 'admin' | 'miniapp' | 'mobile'

const CLIENT_TYPES: Record<Profile, string> = {
  admin: ClientType.ADMIN_WEB,
  miniapp: ClientType.MINIAPP,
  mobile: ClientType.MOBILE_APP,
}

interface Failure {
  code?: number
  msg?: string
  meta?: Record<string, unknown>
  status?: number
  delayMs?: number
}

interface RefreshScript {
  fail?: Failure
  delayMs?: number
  hang?: boolean
  /** 固定成功响应（不轮换服务端 RT / AT；模拟迟到的旧会话刷新结果）。 */
  reply?: Record<string, unknown>
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function makeToken(profile: Profile, n: number, sid = 'sid-shared'): string {
  const encode = (value: unknown): string => {
    const bytes = new TextEncoder().encode(JSON.stringify(value))
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }
  const exp = Math.floor(Date.now() / 1000) + 3600
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    ct: CLIENT_TYPES[profile],
    userName: 'tester',
    userId: 'u1',
    realm: 'admin',
    sid,
    jti: `at-${n}`,
    exp,
  })}.sig`
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = ''
    req.on('data', (chunk: string | Uint8Array) => {
      data += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    })
    req.on('end', () => resolve(data))
  })
}

interface TestServer {
  baseURL: string
  state: {
    at: string
    rt: string
    refreshAttempts: number
    protectedCalls: number
    revokeCalls: number
    offlineRefresh: boolean
    refreshScript: RefreshScript[]
    protectedScript: Array<{ fail?: Failure; delayMs?: number }>
  }
  expireAccessToken: () => void
  close: () => Promise<void>
}

const openServers: TestServer[] = []

async function createTestServer(profile: Profile): Promise<TestServer> {
  const state: TestServer['state'] = {
    at: makeToken(profile, 100),
    rt: `rt-${profile}-1`,
    refreshAttempts: 0,
    protectedCalls: 0,
    revokeCalls: 0,
    offlineRefresh: false,
    refreshScript: [],
    protectedScript: [],
  }
  let atSeq = 100
  let rtSeq = 1

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = req.url ?? '/'
      const rawBody = await readBody(req)
      let body: Record<string, unknown> | null = null
      try {
        body = rawBody === '' ? null : (JSON.parse(rawBody) as Record<string, unknown>)
      } catch {
        body = null
      }
      const send = (
        status: number,
        payload: unknown,
        headers: Record<string, string> = {},
      ): void => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers })
        res.end(JSON.stringify(payload))
      }
      const failure = (script: { fail?: Failure; delayMs?: number } | undefined): boolean => {
        if (script?.fail) {
          const fail = script.fail
          send(fail.status ?? 401, {
            code: fail.code ?? Code.INTERNAL_SERVER_ERROR,
            msg: fail.msg ?? 'failure',
            ...(fail.meta === undefined ? {} : { meta: fail.meta }),
          })
          return true
        }
        return false
      }

      if (url.startsWith(AuthRoutes.REFRESH)) {
        state.refreshAttempts += 1
        const script = state.refreshScript.shift()
        if (script?.delayMs !== undefined) await sleep(script.delayMs)
        if (script?.hang === true) return
        if (failure(script)) return
        if (script?.reply !== undefined) {
          send(200, { code: Code.SUCCESS, msg: 'ok', data: script.reply })
          return
        }
        const cookie = req.headers.cookie ?? ''
        const presented =
          profile === 'admin'
            ? (/RT_JTI=([^;]+)/.exec(cookie)?.[1] ?? '')
            : profile === 'miniapp'
              ? String(req.headers['x-refresh-token'] ?? '')
              : String(body?.refreshToken ?? '')
        if (presented !== state.rt) {
          send(401, {
            code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
            msg: 'refresh token mismatch',
          })
          return
        }
        atSeq += 1
        rtSeq += 1
        state.at = makeToken(profile, atSeq)
        state.rt = `rt-${profile}-${rtSeq}`
        const data: Record<string, unknown> = {
          accessToken: state.at,
          clientType: CLIENT_TYPES[profile],
        }
        if (profile !== 'admin') data.refreshToken = state.rt
        send(
          200,
          { code: Code.SUCCESS, msg: 'ok', data },
          profile === 'admin' ? { 'set-cookie': `RT_JTI=${state.rt}; Path=/; HttpOnly` } : {},
        )
        return
      }

      if (url.startsWith(AuthRoutes.SIGNOUT)) {
        state.revokeCalls += 1
        send(200, { code: Code.SUCCESS, msg: 'ok', data: true })
        return
      }

      state.protectedCalls += 1
      const script = state.protectedScript.shift()
      if (script?.delayMs !== undefined) await sleep(script.delayMs)
      if (failure(script)) return
      if (req.headers.authorization !== `Bearer ${state.at}`) {
        send(401, { code: Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED, msg: 'AT expired' })
        return
      }
      send(200, { code: Code.SUCCESS, msg: 'ok', data: { ok: true } })
    })()
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const handle: TestServer = {
    baseURL: `http://127.0.0.1:${port}`,
    state,
    expireAccessToken: () => {
      atSeq += 1
      state.at = makeToken(profile, atSeq)
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  }
  openServers.push(handle)
  return handle
}

afterEach(async () => {
  for (const server of openServers.splice(0)) await server.close()
})

interface EndHarness {
  profile: Profile
  server: TestServer
  client: ReturnType<typeof createAuthClient>
  port: SessionPort
  events: AuthEvent[]
  expired: Array<{ reason?: string; code?: number }>
  refreshDirect: () => Promise<AuthSnapshot>
  protectedCall: () => Promise<{ ok: boolean }>
  persisted: () => AuthSessionRecord | null
  revokeCalls: number
  dispose: () => void
}

function errorCodeOf(error: unknown): number | undefined {
  if (error === null || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'number' ? code : undefined
}

function errorMetaOf(error: unknown): Record<string, unknown> | undefined {
  if (error === null || typeof error !== 'object') return undefined
  return (error as { meta?: Record<string, unknown> }).meta
}

/** miniapp classifier 的等价实现（app 层读错误码：40122 保留，duplicate/client-mismatch 映射，其余清）。 */
function classifyMiniApp(
  error: unknown,
): 'duplicate-auth' | 'client-mismatch' | 'refresh-expired' | null {
  const code = errorCodeOf(error)
  if (code === Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED) return null
  if (code === Code.UNAUTHORIZED_DUPLICATE_AUTH) return 'duplicate-auth'
  if (code === Code.UNAUTHORIZED_CLIENT_MISMATCH) return 'client-mismatch'
  return 'refresh-expired'
}

/** mobile classifier 的等价实现：AuthSessionError 必清；clearOnFailure 时才按 code policy 保留能力/CAP/rotate。 */
function classifyMobile(
  error: unknown,
  { clearOnFailure }: { clearOnFailure: boolean },
): 'client-mismatch' | 'refresh-expired' | null {
  if (error instanceof AuthSessionError) {
    return error.code === 'CLIENT_MISMATCH' ? 'client-mismatch' : 'refresh-expired'
  }
  if (!clearOnFailure) return null
  const code = errorCodeOf(error)
  if (code !== undefined) {
    const policy = resolveCodePolicy(code, 'mobile-app', undefined, errorMetaOf(error))
    if (
      policy.action === 'capability' ||
      policy.action === 'cap' ||
      policy.action === 'refreshRace'
    ) {
      return null
    }
  }
  return 'refresh-expired'
}

const noop = (): void => undefined

function createEnd(
  profile: Profile,
  server: TestServer,
  options: { timeoutMs?: number; lock?: RefreshLockPort } = {},
): EndHarness {
  const cookieJar: { rt: string | null } = { rt: server.state.rt }
  const wrappedFetch = (offlineFlag: () => boolean): typeof fetch => {
    return async (input, init) => {
      if (offlineFlag()) throw new TypeError('fetch failed: offline')
      const headers = new Headers(init?.headers)
      if (profile === 'admin' && cookieJar.rt !== null) {
        headers.set('cookie', `RT_JTI=${cookieJar.rt}`)
      }
      const response = await fetch(input, { ...init, headers })
      const setCookie = response.headers.get('set-cookie')
      const nextRt = setCookie === null ? null : /RT_JTI=([^;]+)/.exec(setCookie)?.[1]
      if (nextRt !== undefined && nextRt !== null) cookieJar.rt = nextRt
      return response
    }
  }

  const recordRef: { current: AuthSessionRecord | null } = {
    current: {
      accessToken: server.state.at,
      refreshToken: profile === 'admin' ? '' : server.state.rt,
      sessionKey: 'sk-1',
      userName: 'tester',
    },
  }
  const persistence: SessionPersistencePort = {
    readSession: () => (recordRef.current === null ? null : { ...recordRef.current }),
    writeSession: (record) => {
      recordRef.current = { ...record }
    },
    clearSession: () => {
      recordRef.current = null
    },
    flush: async () => undefined,
    getDeviceId: () => 'd1-test',
    isDegraded: () => false,
  }

  const refreshClient = createBusinessFetchClient({
    profile: CLIENT_TYPES[profile],
    baseURL: server.baseURL,
    fetch: wrappedFetch(() => server.state.offlineRefresh),
    effects: { notify: noop },
  })

  const events: AuthEvent[] = []
  const expired: Array<{ reason?: string; code?: number }> = []
  const timeoutMs = options.timeoutMs ?? 5_000
  let revokeCalls = 0

  const refreshTransport: RefreshTransportPort = {
    async issueRefresh({ refreshToken }) {
      // admin：cookie 由 wrappedFetch 从 jar 注入；miniapp：header RT；mobile：body RT。
      const data = await refreshClient.post<AuthResponsePayload>({
        url: AuthRoutes.REFRESH,
        ...(profile === 'miniapp' ? { headers: { 'x-refresh-token': refreshToken } } : {}),
        ...(profile === 'mobile' ? { data: { refreshToken } } : {}),
        _walnut: {
          policy: { auth: 'none', sign: 'none', notify: 'none', endSession: 'none' },
        },
      })
      return data
    },
  }

  const client = createAuthClient({
    clientType: CLIENT_TYPES[profile],
    persistence,
    refreshTransport,
    ...(options.lock === undefined ? {} : { lock: options.lock }),
    ...(profile === 'admin' ? { policy: { allowedClientTypes: [ClientType.ADMIN_DESKTOP] } } : {}),
    clock: { now: () => Date.now() },
    onEvent: (event) => events.push(event),
  })

  const refreshDirect = async (): Promise<AuthSnapshot> => {
    const readGuard = () => ({
      version: client.getSnapshot().version,
      accessToken: client.getAccessToken(),
    })
    const shared = {
      readGuard,
      readSnapshot: () => client.getSnapshot(),
      clearSession: (reason: Parameters<typeof client.clearSession>[0]) =>
        client.clearSession(reason),
    }
    if (profile === 'admin') {
      return refreshWithPolicy({
        refresh: (afterCommit) =>
          client.refresh({
            ...(afterCommit === undefined ? {} : { afterCommit }),
            requireRefreshToken: false,
            timeoutMs,
          }),
        ...shared,
        shouldRetry: isRotateRaceError,
        retryDelayMs: 60,
        clearOnFailure: false,
      })
    }
    if (profile === 'miniapp') {
      return refreshWithPolicy({
        refresh: (afterCommit) =>
          client.refresh({
            ...(afterCommit === undefined ? {} : { afterCommit }),
            requireRefreshToken: true,
            timeoutMs,
          }),
        ...shared,
        classifyFailure: classifyMiniApp,
        clearOnFailure: false,
      })
    }
    return refreshWithPolicy({
      refresh: (afterCommit) =>
        client.refresh({
          ...(afterCommit === undefined ? {} : { afterCommit }),
          requireRefreshToken: true,
          timeoutMs,
        }),
      ...shared,
      classifyFailure: classifyMobile,
      clearOnFailure: false,
    })
  }

  const port: SessionPort = {
    getSnapshot: () => client.getSnapshot(),
    getCredentials: () => {
      const credentials = client.getCredentials()
      return {
        accessToken: credentials.accessToken,
        refreshToken: credentials.refreshToken,
        deviceId: credentials.deviceId === '' ? null : credentials.deviceId,
        version: credentials.version,
      }
    },
    refresh: async () => {
      await refreshDirect()
    },
    ensureSignMaterial: async () => null,
    invalidateSignMaterial: async () => undefined,
    clearSession: async (reason) => {
      await client.clearSession(reason)
    },
    subscribe: (listener) => client.subscribe(listener as (event: AuthEvent) => void),
  }

  const revokeServerSession = async (): Promise<void> => {
    revokeCalls += 1
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    let body: string | undefined
    if (profile === 'admin' && cookieJar.rt !== null) headers.cookie = `RT_JTI=${cookieJar.rt}`
    if (profile === 'miniapp') headers['x-refresh-token'] = recordRef.current?.refreshToken ?? ''
    if (profile === 'mobile')
      body = JSON.stringify({ refreshToken: recordRef.current?.refreshToken ?? '' })
    await fetch(`${server.baseURL}${AuthRoutes.SIGNOUT}`, {
      method: 'POST',
      headers,
      ...(body === undefined ? {} : { body }),
    })
  }

  const apiClient = createBusinessFetchClient({
    profile: CLIENT_TYPES[profile],
    baseURL: server.baseURL,
    fetch: wrappedFetch(() => false),
    session: port,
    effects: {
      notify: noop,
      onSessionExpired: (input) => {
        expired.push({
          reason: input.reason,
          ...(input.code === undefined ? {} : { code: input.code }),
        })
      },
    },
    revokeServerSession,
  })

  const protectedCall = async (): Promise<{ ok: boolean }> =>
    apiClient.get<{ ok: boolean }>({ url: '/protected' })

  return {
    profile,
    server,
    client,
    port,
    events,
    expired,
    refreshDirect,
    protectedCall,
    persisted: () => recordRef.current,
    get revokeCalls() {
      return revokeCalls
    },
    dispose: () => client.dispose(),
  }
}

const PROFILES: Profile[] = ['admin', 'miniapp', 'mobile']

describe.each(PROFILES)('refresh token 集成（%s）：40101 → refresh → 重放', (profile) => {
  it('旧 AT 40101 → 真实 /auth/refresh → 用新 AT 重放成功，单飞一次', async () => {
    const server = await createTestServer(profile)
    const end = createEnd(profile, server)
    const oldAt = end.persisted()!.accessToken
    server.expireAccessToken()

    await expect(end.protectedCall()).resolves.toEqual({ ok: true })

    expect(server.state.protectedCalls).toBe(2)
    expect(server.state.refreshAttempts).toBe(1)
    expect(end.client.getAccessToken()).not.toBe(oldAt)
    expect(end.client.getSnapshot().version).toBe(1)
    expect(end.persisted()?.accessToken).toBe(server.state.at)
    if (profile === 'admin') {
      expect(end.persisted()?.refreshToken).toBe('')
    } else {
      expect(end.persisted()?.refreshToken).toBe(server.state.rt)
    }
    end.dispose()
  })

  it('3 个并发 40101 请求共享一次 refresh（单飞），重放全部成功', async () => {
    const server = await createTestServer(profile)
    const end = createEnd(profile, server)
    server.expireAccessToken()

    const results = await Promise.all([
      end.protectedCall(),
      end.protectedCall(),
      end.protectedCall(),
    ])

    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }])
    expect(server.state.refreshAttempts).toBe(1)
    expect(server.state.protectedCalls).toBe(6)
    expect(end.client.getSnapshot().version).toBe(1)
    end.dispose()
  })

  it('旧刷新响应迟到：刷新期间新登录 → 旧响应不覆盖新会话、不 emit refreshed', async () => {
    const server = await createTestServer(profile)
    const end = createEnd(profile, server)
    server.expireAccessToken()
    const loginAt = makeToken(profile, 900, 'sid-new-login')
    server.state.refreshScript.push({
      delayMs: 100,
      reply: {
        accessToken: makeToken(profile, 901, 'sid-shared'),
        ...(profile === 'admin' ? {} : { refreshToken: 'rt-stale-old' }),
      },
    })

    const pending = end.protectedCall()
    await vi.waitFor(() => expect(server.state.refreshAttempts).toBe(1))
    server.state.at = loginAt
    await end.client.commitAuthResponse(
      {
        accessToken: loginAt,
        ...(profile === 'admin'
          ? { sessionKey: 'sk-login' }
          : { refreshToken: 'rt-login', sessionKey: 'sk-login' }),
      },
      { mode: 'login' },
    )
    await pending

    expect(end.client.getAccessToken()).toBe(loginAt)
    expect(end.persisted()?.accessToken).toBe(loginAt)
    expect(end.events.filter((event) => event.type === 'session:refreshed')).toHaveLength(0)
    expect(end.events.some((event) => event.type === 'session:login')).toBe(true)
    end.dispose()
  })

  it('退出登录后，迟到的 refresh 失败不复活会话、不触发会话过期回调', async () => {
    const server = await createTestServer(profile)
    const end = createEnd(profile, server)
    server.expireAccessToken()
    server.state.refreshScript.push({
      delayMs: 80,
      fail: { code: Code.UNAUTHORIZED_DUPLICATE_AUTH },
    })

    const pending = end.refreshDirect()
    await vi.waitFor(() => expect(server.state.refreshAttempts).toBe(1))
    await end.client.clearSession('logout')
    // 迟到的刷新失败仍向调用方抛出（refresh-policy 的 stale 分支：不清态、不重试），但绝不复活 / 二次清态。
    await expect(pending).rejects.toMatchObject({ code: Code.UNAUTHORIZED_DUPLICATE_AUTH })

    expect(end.persisted()).toBeNull()
    expect(end.client.getAccessToken()).toBe('')
    expect(end.client.getSnapshot().version).toBe(1) // 仅 clear 递增；旧刷新被丢弃不再 bump
    expect(end.expired).toHaveLength(0)
    expect(end.events.filter((event) => event.type === 'session:refreshed')).toHaveLength(0)
    expect(end.events.filter((event) => event.type === 'session:cleared')).toHaveLength(1)
    end.dispose()
  })
})

describe('rotate-race（40102）三端行为差异（真实 refresh 两次响应）', () => {
  const rotateFailure = {
    code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    meta: { revokeReason: 'rotate' },
  }

  it('admin：60ms 宽限重试一次成功后重放成功（共 2 次 refresh）', async () => {
    const server = await createTestServer('admin')
    const end = createEnd('admin', server)
    server.expireAccessToken()
    server.state.refreshScript.push({ fail: rotateFailure })

    await expect(end.protectedCall()).resolves.toEqual({ ok: true })
    expect(server.state.refreshAttempts).toBe(2)
    expect(server.state.protectedCalls).toBe(2)
    expect(end.client.getSnapshot().status).toBe('authenticated')
    end.dispose()
  })

  it('miniapp：不重试，40102-rotate 按端 classifier 清态', async () => {
    const server = await createTestServer('miniapp')
    const end = createEnd('miniapp', server)
    server.expireAccessToken()
    server.state.refreshScript.push({ fail: rotateFailure })

    await expect(end.protectedCall()).rejects.toMatchObject({
      code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    })
    expect(server.state.refreshAttempts).toBe(1)
    expect(end.client.getSnapshot().status).toBe('anonymous')
    expect(end.persisted()).toBeNull()
    expect(end.expired).toHaveLength(0) // 清态在 refresh 外壳，不走 request endSession
    end.dispose()
  })

  it('mobile：不重试，request 触发的刷新保留会话（40102-rotate 不终态）', async () => {
    const server = await createTestServer('mobile')
    const end = createEnd('mobile', server)
    server.expireAccessToken()
    server.state.refreshScript.push({ fail: rotateFailure })

    await expect(end.protectedCall()).rejects.toMatchObject({
      code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    })
    expect(server.state.refreshAttempts).toBe(1)
    expect(end.client.getSnapshot().status).toBe('authenticated')
    expect(end.persisted()).not.toBeNull()
    expect(end.expired).toHaveLength(0)
    end.dispose()
  })
})

describe.each(PROFILES)('capability 40122 保留会话（%s）', (profile) => {
  it('业务请求 40122：不 refresh、不 revoke、不清态，只抛错', async () => {
    const server = await createTestServer(profile)
    const end = createEnd(profile, server)
    server.state.protectedScript.push({ fail: { code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED } })

    await expect(end.protectedCall()).rejects.toMatchObject({
      code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    })
    expect(server.state.refreshAttempts).toBe(0)
    expect(end.revokeCalls).toBe(0)
    expect(end.expired).toHaveLength(0)
    expect(end.client.getSnapshot().status).toBe('authenticated')
    end.dispose()
  })

  it('刷新接口 40122：三端都保留会话（不重试、不清态）', async () => {
    const server = await createTestServer(profile)
    const end = createEnd(profile, server)
    server.expireAccessToken()
    server.state.refreshScript.push({ fail: { code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED } })

    await expect(end.protectedCall()).rejects.toMatchObject({
      code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    })
    expect(server.state.refreshAttempts).toBe(1)
    expect(end.revokeCalls).toBe(0)
    expect(end.expired).toHaveLength(0)
    expect(end.client.getSnapshot().status).toBe('authenticated')
    expect(end.persisted()).not.toBeNull()
    end.dispose()
  })
})

describe.each(['admin', 'mobile'] as const)('duplicate-auth 40109（%s）', (profile) => {
  it('业务请求 40109 → revoke 一次 + clearSession + onSessionExpired(duplicate-auth)', async () => {
    const server = await createTestServer(profile)
    const end = createEnd(profile, server)
    server.state.protectedScript.push({ fail: { code: Code.UNAUTHORIZED_DUPLICATE_AUTH } })

    await expect(end.protectedCall()).rejects.toMatchObject({
      code: Code.UNAUTHORIZED_DUPLICATE_AUTH,
    })
    expect(server.state.revokeCalls).toBe(1)
    expect(end.revokeCalls).toBe(1)
    expect(end.client.getSnapshot().status).toBe('anonymous')
    expect(end.persisted()).toBeNull()
    expect(end.expired).toEqual([
      { reason: 'duplicate-auth', code: Code.UNAUTHORIZED_DUPLICATE_AUTH },
    ])
    end.dispose()
  })
})

describe('刷新失败 5xx / 离线保留策略（三端差异）', () => {
  it.each(PROFILES)('%s：刷新返回 50000（HTTP 500）时的清态/保留行为', async (profile) => {
    const server = await createTestServer(profile)
    const end = createEnd(profile, server)
    server.expireAccessToken()
    server.state.refreshScript.push({
      fail: { code: Code.INTERNAL_SERVER_ERROR, msg: 'upstream down', status: 500 },
    })

    await expect(end.protectedCall()).rejects.toBeTruthy()
    expect(server.state.refreshAttempts).toBe(1)
    expect(end.revokeCalls).toBe(0)
    if (profile === 'miniapp') {
      // 记录在案的端语义（ADR 0053）：miniapp 除 40122 外一律清态，网络 / 5xx 也清。
      expect(end.client.getSnapshot().status).toBe('anonymous')
      expect(end.persisted()).toBeNull()
    } else {
      expect(end.client.getSnapshot().status).toBe('authenticated')
      expect(end.persisted()).not.toBeNull()
    }
    end.dispose()
  })

  it.each(['admin', 'mobile'] as const)(
    '%s：刷新请求离线（fetch 抛错）保留会话',
    async (profile) => {
      const server = await createTestServer(profile)
      const end = createEnd(profile, server)
      server.expireAccessToken()
      server.state.offlineRefresh = true

      await expect(end.protectedCall()).rejects.toBeTruthy()
      expect(server.state.refreshAttempts).toBe(0)
      expect(end.client.getSnapshot().status).toBe('authenticated')
      expect(end.persisted()).not.toBeNull()
      end.dispose()
    },
  )
})
