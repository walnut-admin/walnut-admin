import type { BusinessRequestError } from './errors'
import type {
  BusinessFetchOptions,
  BusinessFetchRequestConfig,
  FetchLike,
  FetchRequestInitLike,
} from './fetch'
import type { EffectPorts, SessionPort } from './types'
import { AuthRoutes } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { isBusinessRequestError } from './errors'
import { createBusinessFetchClient } from './fetch'

interface RecordedCall {
  url: string
  init: FetchRequestInitLike
}

interface MockResult {
  status: number
  body?: unknown
}

type FetchHandler = (call: RecordedCall, index: number) => MockResult | Promise<MockResult>

function createFetchMock(handler: FetchHandler) {
  const calls: RecordedCall[] = []
  const fetch: FetchLike = async (url, init) => {
    const call: RecordedCall = { url, init }
    calls.push(call)
    const result = await handler(call, calls.length - 1)
    return {
      status: result.status,
      text: async () =>
        result.body === undefined
          ? ''
          : typeof result.body === 'string'
            ? result.body
            : JSON.stringify(result.body),
    }
  }
  return { fetch, calls }
}

function createEffects() {
  const effects = {
    notify: vi.fn(),
    onSessionExpired: vi.fn(),
    onMfaRequired: vi.fn(),
    onMfaVerifyFailed: vi.fn(),
    onAccountLocked: vi.fn(),
    onForbidden: vi.fn(async () => false),
    onCapabilityDenied: vi.fn(),
    onTransportError: vi.fn(),
    telemetry: vi.fn(),
  }
  return effects as unknown as EffectPorts & typeof effects
}

function createFakeSession(init: { token?: string; version?: number } = {}) {
  let token = init.token ?? 'AT1'
  let version = init.version ?? 1
  const counters = { clears: 0, invalidations: 0, ensures: [] as Array<boolean | undefined> }
  const session: SessionPort = {
    getSnapshot: () => ({
      status: token === '' ? 'anonymous' : 'authenticated',
      version,
      session:
        token === ''
          ? null
          : {
              userName: 'u',
              userId: '1',
              realm: null,
              clientType: 'mobile-app',
              sid: null,
              mfaVerified: true,
            },
    }),
    getCredentials: () => ({ accessToken: token, refreshToken: 'rt', deviceId: 'd1', version }),
    refresh: vi.fn(async () => {
      token = 'AT_NEW'
      version += 1
      return 'AT_NEW'
    }),
    ensureSignMaterial: vi.fn(async (force?: boolean) => {
      counters.ensures.push(force)
      return { key: 'k0' }
    }),
    invalidateSignMaterial: vi.fn(async () => {
      counters.invalidations += 1
    }),
    clearSession: vi.fn(async () => {
      counters.clears += 1
      token = ''
      version += 1
    }),
  }
  return {
    session,
    counters,
    setToken(t: string, v: number) {
      token = t
      version = v
    },
  }
}

const FAILURE_40101 = { code: 40101, msg: 'AT expired' }
const FAILURE_40102 = { code: 40102, msg: 'refresh token expired' }
const FAILURE_40121 = { code: 40121, msg: 'client mismatch' }

function createClient(options: {
  handler: FetchHandler
  token?: string
  session?: SessionPort
  runtime?: Partial<BusinessFetchOptions>
}) {
  const mock = createFetchMock(options.handler)
  const effects = createEffects()
  const revoke = vi.fn(async () => undefined)
  const fake = createFakeSession({ token: options.token ?? 'AT1', version: 1 })
  const session = options.session ?? fake.session
  const client = createBusinessFetchClient({
    profile: 'test',
    fetch: mock.fetch,
    session,
    effects,
    revokeServerSession: revoke,
    ...options.runtime,
  })
  return {
    client,
    calls: mock.calls,
    effects,
    revoke,
    session,
    counters: fake.counters,
    setToken: fake.setToken,
  }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected promise to reject')
}

function headerOf(call: RecordedCall, name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(call.init.headers)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

describe('createBusinessFetchClient：装配 / wire', () => {
  it('组装顺序 env → Authorization → beforeSign → signer → afterSign；JSON body/query 落 wire，不写回调用方 config', async () => {
    const order: string[] = []
    const signInputs: Array<Record<string, unknown>> = []
    const mock = createFetchMock(() => ({
      status: 200,
      body: { code: 20000, msg: 'ok', data: { ok: true } },
    }))
    const fake = createFakeSession({ token: 'AT1' })
    const effects = createEffects()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'https://api.example/w/v1',
      fetch: mock.fetch,
      session: fake.session,
      effects,
      credentials: 'omit',
      cache: 'no-store',
      env: {
        profile: 'test',
        clientType: 'mobile-app',
        authTransport: 'bearer',
        requestHeaders: (draft) => {
          order.push('env')
          expect(draft.data).toEqual({ password: 'p@ss' })
          return { 'x-client-type': 'mobile-app', 'X-Fingerprint': 'fp-1' }
        },
      },
      transforms: {
        beforeSign: (draft, state) => {
          order.push('beforeSign')
          state.encrypted = true
          state.plainBody = { ...(draft.data as Record<string, unknown>) }
          draft.data = { password: 'enc:k0:p@ss' }
        },
        afterSign: (draft) => {
          order.push('afterSign')
          draft.params = { ...(draft.params ?? {}), t: 111 }
        },
      },
      signer: {
        sign: (input) => {
          order.push('sign')
          signInputs.push({ ...input })
          return { 'X-Sign': 'sig-1' }
        },
      },
    })

    const request: BusinessFetchRequestConfig = {
      url: '/x?y=1',
      method: 'POST',
      params: { a: 1 },
      data: { password: 'p@ss' },
      headers: { 'X-Custom': 'v' },
    }
    const data = await client.request<{ ok: boolean }>(request)

    expect(data).toEqual({ ok: true })
    expect(order).toEqual(['env', 'beforeSign', 'sign', 'afterSign'])
    expect(signInputs).toHaveLength(1)
    expect(signInputs[0]!.body).toEqual({ password: 'enc:k0:p@ss' })
    expect(signInputs[0]!.params).toEqual({ a: 1 }) // t 不在签名原文里
    // params 在签名前已按 wire 同一 serialization 合并进 query（url 自带 y=1 + params a=1）；afterSign 的 t 不在其中。
    expect(signInputs[0]!.query).toBe('y=1&a=1')
    expect((signInputs[0]!.headers as Record<string, string>).Authorization).toBe('Bearer AT1')
    expect((signInputs[0]!.headers as Record<string, string>)['X-Fingerprint']).toBe('fp-1')
    expect(signInputs[0]!.material).toEqual({ key: 'k0' })

    expect(mock.calls).toHaveLength(1)
    const call = mock.calls[0]!
    expect(call.url).toBe('https://api.example/w/v1/x?y=1&a=1&t=111')
    expect(call.init.method).toBe('POST')
    expect(call.init.body).toBe(JSON.stringify({ password: 'enc:k0:p@ss' }))
    expect(call.init.credentials).toBe('omit')
    expect(call.init.cache).toBe('no-store')
    expect(headerOf(call, 'x-client-type')).toBe('mobile-app')
    expect(headerOf(call, 'Authorization')).toBe('Bearer AT1')
    expect(headerOf(call, 'X-Sign')).toBe('sig-1')
    expect(headerOf(call, 'Content-Type')).toBe('application/json')
    expect(headerOf(call, 'X-Custom')).toBe('v')
    expect(effects.notify).not.toHaveBeenCalled()

    // 调用方 config 不被写入 state / headers（重放只在适配器内部构造新 config）。
    expect(request._walnut).toBeUndefined()
    expect(request.headers).toEqual({ 'X-Custom': 'v' })
    expect(request.data).toEqual({ password: 'p@ss' })
  })

  it('params 签名前合并进 query：与 wire buildUrl 同序列化；支持 url 自带 query / 尾随 ? / undefined 过滤', async () => {
    const signQueries: Array<string | undefined> = []
    const mock = createFetchMock(() => ({ status: 200, body: { code: 20000, data: null } }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'https://api.example/w/v1',
      fetch: mock.fetch,
      signer: {
        sign: (input) => {
          signQueries.push(input.query)
          return {}
        },
      },
    })

    await client.get({ url: '/x?y=1', params: { a: 1, b: 'x y' } })
    expect(signQueries[0]).toBe('y=1&a=1&b=x+y')
    expect(mock.calls[0]!.url).toBe('https://api.example/w/v1/x?y=1&a=1&b=x+y')

    await client.get({ url: '/z?', params: { a: 1 } })
    expect(signQueries[1]).toBe('&a=1')
    expect(mock.calls[1]!.url).toBe('https://api.example/w/v1/z?&a=1')

    await client.get({ url: '/w', params: { a: undefined, b: 'x y' } })
    expect(signQueries[2]).toBe('b=x+y')
    expect(mock.calls[2]!.url).toBe('https://api.example/w/v1/w?b=x+y')

    await client.get({ url: '/plain', params: { a: undefined } })
    expect(signQueries[3]).toBeUndefined()
    expect(mock.calls[3]!.url).toBe('https://api.example/w/v1/plain')
  })

  it('无 data 时不带 body / Content-Type；未注入 fetch 时读取 globalThis.fetch', async () => {
    const mock = createFetchMock(() => ({ status: 200, body: { code: 20000, data: 'ok' } }))
    const client = createBusinessFetchClient({ profile: 'test', fetch: mock.fetch })
    await client.get('/plain')
    expect(mock.calls[0]!.url).toBe('/plain')
    expect(mock.calls[0]!.init.body).toBeUndefined()
    expect(headerOf(mock.calls[0]!, 'Content-Type')).toBeUndefined()

    // 缺省 fetch：未注入时读取 globalThis.fetch（运行时解析，不绑 DOM）。
    const originalFetch = globalThis.fetch
    const seen: string[] = []
    globalThis.fetch = (async (url: string | URL | Request) => {
      seen.push(String(url))
      return new Response(JSON.stringify({ code: 20000, data: 'default-fetch' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch
    try {
      const real = createBusinessFetchClient({
        profile: 'test',
        baseURL: 'https://api.example/w/v1',
      })
      await expect(real.get<string>({ url: '/ping' })).resolves.toBe('default-fetch')
      expect(seen).toEqual(['https://api.example/w/v1/ping'])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('raw 响应 / 信封失败 / 非 JSON 网关错误', async () => {
    const raw = createClient({
      handler: () => ({ status: 200, body: 'pong' }),
    })
    await expect(
      raw.client.get<string>({
        url: '/security/cap/challenge',
        _walnut: { policy: { response: 'raw' } },
      }),
    ).resolves.toBe('pong')

    const gateway = createClient({
      handler: () => ({ status: 502, body: '<html>bad gateway</html>' }),
    })
    const error = (await rejection(gateway.client.get({ url: '/x' }))) as BusinessRequestError
    expect(isBusinessRequestError(error)).toBe(true)
    expect(error.code).toBe(502)
    expect(error.kind).toBe('http')
    expect(error.message).toBe('[502] HTTP 502')
    expect(gateway.effects.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'HTTP 502', code: 502, kind: 'http' }),
    )
    expect(gateway.counters.clears).toBe(0)
  })

  it('支持 Headers 类 / 元组 headers 输入与可注入 resolveUrl / serializeQuery', async () => {
    const mock = createFetchMock(() => ({ status: 200, body: { code: 20000, data: null } }))
    const client = createBusinessFetchClient({
      profile: 'test',
      fetch: mock.fetch,
      resolveUrl: (_base, url) => `custom://${url.replace(/^\//, '')}`,
      serializeQuery: (params) => `q=${encodeURIComponent(JSON.stringify(params))}`,
    })

    await client.post({
      url: '/x',
      params: { a: 1 },
      headers: new Headers({ 'X-From': 'Headers' }),
    })
    await client.post({
      url: '/y',
      headers: [['X-From', 'tuple'] as const],
    })

    expect(mock.calls[0]!.url).toBe('custom://x?q=%7B%22a%22%3A1%7D')
    expect(headerOf(mock.calls[0]!, 'X-From')).toBe('Headers')
    expect(mock.calls[1]!.url).toBe('custom://y')
    expect(headerOf(mock.calls[1]!, 'X-From')).toBe('tuple')
  })
})

describe('fetch 适配器：响应码策略 / 重试预算', () => {
  it('40101 自动 refresh 一次并重放（新 Bearer）；持久 40101 只重放一次 + 末次 notify 一次', async () => {
    const ok = createClient({
      handler: (call) =>
        headerOf(call, 'Authorization') === 'Bearer AT_NEW'
          ? { status: 200, body: { code: 20000, data: 'ok' } }
          : { status: 401, body: FAILURE_40101 },
    })
    await expect(ok.client.get<string>({ url: '/system/user/me' })).resolves.toBe('ok')
    expect(ok.session.refresh).toHaveBeenCalledTimes(1)
    expect(ok.calls).toHaveLength(2)
    expect(headerOf(ok.calls[0]!, 'Authorization')).toBe('Bearer AT1')
    expect(headerOf(ok.calls[1]!, 'Authorization')).toBe('Bearer AT_NEW')
    expect(ok.effects.notify).not.toHaveBeenCalled()
    expect(ok.counters.clears).toBe(0)

    const persistent = createClient({
      handler: () => ({ status: 401, body: FAILURE_40101 }),
    })
    const error = (await rejection(
      persistent.client.get({ url: '/system/user/me' }),
    )) as BusinessRequestError
    expect(error.code).toBe(40101)
    expect(persistent.session.refresh).toHaveBeenCalledTimes(1)
    expect(persistent.calls).toHaveLength(2)
    expect(persistent.effects.notify).toHaveBeenCalledTimes(1)
    expect(persistent.counters.clears).toBe(0)
  })

  it('请求级 retry.refresh=0 收窄：40101 不刷新、不重放', async () => {
    const narrow = createClient({ handler: () => ({ status: 401, body: FAILURE_40101 }) })
    const error = (await rejection(
      narrow.client.get({ url: '/system/user/me', _walnut: { policy: { retry: { refresh: 0 } } } }),
    )) as BusinessRequestError
    expect(error.code).toBe(40101)
    expect(narrow.session.refresh).not.toHaveBeenCalled()
    expect(narrow.calls).toHaveLength(1)
    expect(narrow.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40102-rotate → 不终态/不清/不 revoke/不 notify/不重放；40102 非 rotate → 清态一次 + 回调', async () => {
    const rotate = createClient({
      handler: () => ({
        status: 401,
        body: { code: 40102, msg: 'rotate grace', meta: { revokeReason: 'rotate' } },
      }),
    })
    const rotateError = (await rejection(
      rotate.client.get({ url: '/system/user/me' }),
    )) as BusinessRequestError
    expect(rotateError.code).toBe(40102)
    expect(rotateError.msg).toBe('rotate grace')
    expect(rotate.counters.clears).toBe(0)
    expect(rotate.revoke).not.toHaveBeenCalled()
    expect(rotate.effects.onSessionExpired).not.toHaveBeenCalled()
    expect(rotate.effects.notify).not.toHaveBeenCalled()
    expect(rotate.calls).toHaveLength(1)

    const expired = createClient({
      handler: () => ({ status: 401, body: FAILURE_40102 }),
    })
    const expiredError = (await rejection(
      expired.client.get({ url: '/system/user/me' }),
    )) as BusinessRequestError
    expect(expiredError.code).toBe(40102)
    expect(expired.counters.clears).toBe(1)
    expect(expired.revoke).not.toHaveBeenCalled()
    expect(expired.effects.onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'refresh-expired', code: 40102 }),
    )
    expect(expired.effects.notify).not.toHaveBeenCalled()
  })

  it('40112：失效材料 → ensureSignMaterial(true) → 重放；40113：不失效材料、ensureSignMaterial(false) 重放', async () => {
    let material = 'k1'
    const fake = createFakeSession({ token: 'AT1' })
    fake.session.ensureSignMaterial = vi.fn(async (force?: boolean) => {
      fake.counters.ensures.push(force)
      if (force === true) material = 'k2'
      return { key: material }
    })
    let businessCalls = 0
    const c = createClient({
      session: fake.session,
      handler: () => {
        businessCalls += 1
        return businessCalls === 1
          ? { status: 401, body: { code: 40112, msg: 'invalid signature' } }
          : { status: 200, body: { code: 20000, data: 'ok' } }
      },
      runtime: {
        signer: {
          sign: (input) => ({ 'X-Sign': `sig-${String((input.material as { key: string }).key)}` }),
        },
      },
    })
    await expect(c.client.get({ url: '/system/user/me' })).resolves.toBe('ok')
    expect(fake.counters.invalidations).toBe(1)
    expect(fake.counters.ensures).toEqual([false, true, false])
    expect(headerOf(c.calls[0]!, 'X-Sign')).toBe('sig-k1')
    expect(headerOf(c.calls[1]!, 'X-Sign')).toBe('sig-k2')
    expect(fake.counters.clears).toBe(0)

    const fake2 = createFakeSession({ token: 'AT1' })
    let businessCalls2 = 0
    const c2 = createClient({
      session: fake2.session,
      handler: () => {
        businessCalls2 += 1
        return businessCalls2 === 1
          ? { status: 401, body: { code: 40113, msg: 'expired signature' } }
          : { status: 200, body: { code: 20000, data: 'ok' } }
      },
      runtime: { signer: { sign: () => ({ 'X-Sign': 'sig' }) } },
    })
    await expect(c2.client.get({ url: '/system/user/me' })).resolves.toBe('ok')
    expect(fake2.counters.invalidations).toBe(0)
    expect(fake2.counters.ensures).toEqual([false, false, false])
    expect(c2.calls).toHaveLength(2)
  })

  it('40112 耗尽：canonical 默认终态清态；signRetryExhausted=business 保留会话', async () => {
    const canonical = createClient({
      handler: () => ({ status: 401, body: { code: 40112, msg: 'invalid signature' } }),
    })
    const canonicalError = (await rejection(
      canonical.client.get({ url: '/x' }),
    )) as BusinessRequestError
    expect(canonicalError.code).toBe(40112)
    expect(canonical.calls).toHaveLength(2)
    expect(canonical.counters.invalidations).toBe(1)
    expect(canonical.counters.clears).toBe(1)
    expect(canonical.effects.onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'signature-invalid', code: 40112 }),
    )
    expect(canonical.effects.notify).not.toHaveBeenCalled()

    const exhausted = createClient({
      handler: () => ({ status: 401, body: { code: 40112, msg: 'invalid signature' } }),
      runtime: { signRetryExhausted: 'business' },
    })
    const error = (await rejection(exhausted.client.get({ url: '/x' }))) as BusinessRequestError
    expect(error.code).toBe(40112)
    expect(error.kind).toBe('signature')
    expect(exhausted.counters.clears).toBe(0)
    expect(exhausted.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('40122 能力拒绝保留会话；40114/40115 生命周期信号只回调端口、不清态不 notify', async () => {
    const capability = createClient({
      handler: () => ({ status: 401, body: { code: 40122, msg: 'client not allowed' } }),
    })
    const capError = (await rejection(capability.client.get({ url: '/x' }))) as BusinessRequestError
    expect(capError.code).toBe(40122)
    expect(capability.counters.clears).toBe(0)
    expect(capability.effects.onCapabilityDenied).toHaveBeenCalledTimes(1)
    expect(capability.effects.notify).not.toHaveBeenCalled()

    const mfa = createClient({
      handler: () => ({ status: 401, body: { code: 40114, msg: 'mfa required' } }),
    })
    const mfaError = (await rejection(mfa.client.get({ url: '/x' }))) as BusinessRequestError
    expect(mfaError.code).toBe(40114)
    expect(mfa.effects.onMfaRequired).toHaveBeenCalledTimes(1)
    expect(mfa.counters.clears).toBe(0)
    expect(mfa.effects.notify).not.toHaveBeenCalled()
  })

  it('cap：40111 求解一次 → 重放带新 token；无 cap 端口不重试；CAP 端点自身不重试', async () => {
    let token: string | null = null
    const cap = {
      getToken: () => token,
      solve: vi.fn(async () => {
        token = 'cap:new'
        return true
      }),
    }
    let calls = 0
    const solved = createClient({
      handler: (call) => {
        calls += 1
        if (headerOf(call, 'X-Cap-Token') === 'cap:new') {
          return { status: 200, body: { code: 20000, data: true } }
        }
        return { status: 401, body: { code: 40111, msg: 'cap required' } }
      },
      runtime: {
        cap,
        env: {
          profile: 'test',
          requestHeaders: (): Record<string, string> => {
            const current = cap.getToken()
            return current === null ? {} : { 'X-Cap-Token': current }
          },
        },
      },
    })
    await expect(solved.client.get({ url: '/auth/otp/send' })).resolves.toBe(true)
    expect(cap.solve).toHaveBeenCalledTimes(1)
    expect(cap.solve).toHaveBeenCalledWith(
      expect.objectContaining({ code: 40111, usedToken: null }),
    )
    expect(calls).toBe(2)
    expect(headerOf(solved.calls[0]!, 'X-Cap-Token')).toBeUndefined()
    expect(headerOf(solved.calls[1]!, 'X-Cap-Token')).toBe('cap:new')

    const noPort = createClient({
      handler: () => ({ status: 401, body: { code: 40111, msg: 'cap required' } }),
    })
    const noPortError = (await rejection(
      noPort.client.get({ url: '/auth/otp/send' }),
    )) as BusinessRequestError
    expect(noPortError.code).toBe(40111)
    expect(noPort.calls).toHaveLength(1)
    expect(noPort.effects.notify).toHaveBeenCalledTimes(1)

    const bypass = createClient({
      handler: () => ({ status: 401, body: { code: 40111, msg: 'cap required' } }),
      runtime: { cap },
    })
    await expect(bypass.client.get({ url: '/security/cap/challenge' })).rejects.toMatchObject({
      code: 401,
    })
    expect(bypass.calls).toHaveLength(1)
    expect(cap.solve).toHaveBeenCalledTimes(1)
  })

  it('40109 并发：endSession 单飞 revoke once / clear once / onSessionExpired once；heal=false 可 opt-out', async () => {
    let releaseRevoke!: () => void
    const c = createClient({
      handler: () => ({ status: 401, body: { code: 40109, msg: 'duplicate' } }),
    })
    c.revoke.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseRevoke = resolve
      })
      return undefined
    })
    const pending = [
      rejection(c.client.get({ url: '/a' })),
      rejection(c.client.get({ url: '/b' })),
      rejection(c.client.get({ url: '/c' })),
    ]
    await vi.waitFor(() => expect(c.revoke).toHaveBeenCalledTimes(1))
    releaseRevoke()
    const errors = await Promise.all(pending)
    expect(errors.every((e) => (e as BusinessRequestError).code === 40109)).toBe(true)
    expect(errors.every((e) => (e as BusinessRequestError).kind === 'duplicate-auth')).toBe(true)
    expect(c.revoke).toHaveBeenCalledTimes(1)
    expect(c.revoke).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'duplicate-auth', revoke: true, code: 40109 }),
    )
    expect(c.counters.clears).toBe(1)
    expect(c.effects.onSessionExpired).toHaveBeenCalledTimes(1)

    const optOut = createClient({
      handler: () => ({ status: 401, body: { code: 40109, msg: 'duplicate' } }),
    })
    const error = (await rejection(
      optOut.client.post({
        url: '/auth/qr/exchange',
        _walnut: { policy: { heal: { duplicateAuth: false } } },
      }),
    )) as BusinessRequestError
    expect(error.code).toBe(40109)
    expect(optOut.revoke).not.toHaveBeenCalled()
    expect(optOut.counters.clears).toBe(0)
    expect(optOut.effects.notify).toHaveBeenCalledTimes(1)
  })

  it('陈旧会话守卫：迟到 401 不二次清态 / 不二次回调，错误标记 stale-session', async () => {
    let releaseSlow!: () => void
    const c = createClient({
      handler: async (call) => {
        if (call.url === '/slow') {
          await new Promise<void>((resolve) => {
            releaseSlow = resolve
          })
          return { status: 401, body: FAILURE_40102 }
        }
        return { status: 401, body: FAILURE_40121 }
      },
    })
    const slow = rejection(c.client.get({ url: '/slow' }))
    await vi.waitFor(() => expect(typeof releaseSlow).toBe('function'))
    const fast = rejection(c.client.get({ url: '/fast' }))
    await vi.waitFor(() => expect(c.counters.clears).toBe(1))
    releaseSlow()
    const slowError = (await slow) as BusinessRequestError
    await fast
    expect(slowError.kind).toBe('stale-session')
    expect(slowError.code).toBe(40102)
    expect(c.counters.clears).toBe(1)
    expect(c.effects.onSessionExpired).toHaveBeenCalledTimes(1)
    expect(c.effects.notify).not.toHaveBeenCalled()
  })

  it('refresh / signout 生命周期端点：40101 不递归刷新，40109 不自愈、静默', async () => {
    const refresh = createClient({
      handler: () => ({ status: 401, body: FAILURE_40101 }),
    })
    const refreshError = (await rejection(
      refresh.client.post({ url: AuthRoutes.REFRESH, data: { refreshToken: 'rt' } }),
    )) as BusinessRequestError
    expect(refreshError.code).toBe(40101)
    expect(refresh.session.refresh).not.toHaveBeenCalled()
    expect(refresh.effects.notify).not.toHaveBeenCalled()

    const signout = createClient({
      handler: () => ({ status: 401, body: { code: 40109, msg: 'duplicate' } }),
    })
    const signoutError = (await rejection(
      signout.client.post({ url: AuthRoutes.SIGNOUT, data: { refreshToken: 'rt' } }),
    )) as BusinessRequestError
    expect(signoutError.code).toBe(40109)
    expect(signout.revoke).not.toHaveBeenCalled()
    expect(signout.counters.clears).toBe(0)
    expect(signout.effects.notify).not.toHaveBeenCalled()
  })
})

describe('fetch 适配器：传输错误 / 取消 / 超时', () => {
  it('网络错误 → transport/network + onTransportError；不清态、不 notify', async () => {
    const network = createClient({
      handler: () => {
        throw new TypeError('Network Error')
      },
    })
    const error = (await rejection(network.client.get({ url: '/x' }))) as BusinessRequestError
    expect(error.kind).toBe('transport')
    expect(error.code).toBe(0)
    expect(network.effects.onTransportError).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'network', message: 'Network Error' }),
    )
    expect(network.effects.notify).not.toHaveBeenCalled()
    expect(network.counters.clears).toBe(0)
  })

  it('取消（AbortError）原样透传：不通知、不清态、不重放', async () => {
    const canceled = Object.assign(new Error('canceled'), { name: 'AbortError' })
    const c = createClient({
      handler: () => {
        throw canceled
      },
    })
    const error = await rejection(c.client.get({ url: '/slow' }))
    expect(error).toBe(canceled)
    expect(c.calls).toHaveLength(1)
    expect(c.effects.onTransportError).not.toHaveBeenCalled()
    expect(c.effects.notify).not.toHaveBeenCalled()
    expect(c.counters.clears).toBe(0)
  })

  it('timeoutMs → AbortController 中止并归一为 timeout；AbortController 可注入', async () => {
    const aborted = vi.fn()
    const c = createClient({
      handler: (call) =>
        new Promise((_resolve, reject) => {
          call.init.signal?.addEventListener('abort', () => {
            aborted()
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
        }),
      runtime: { timeoutMs: 20 },
    })
    const error = (await rejection(c.client.get({ url: '/slow' }))) as BusinessRequestError
    expect(aborted).toHaveBeenCalledTimes(1)
    expect(error.kind).toBe('transport')
    expect(c.effects.onTransportError).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'timeout' }),
    )
    expect(c.counters.clears).toBe(0)
  })
})
