import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import type { BusinessRequestError } from './errors'
import type {
  BusinessRuntimeOptions,
  CodePolicyOverride,
  EffectPorts,
  RequestTransforms,
  SessionPort,
} from './types'
import { AuthRoutes, WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { AxiosError } from 'axios'
import { describe, expect, it, vi } from 'vitest'
import { createBusinessAxiosClient } from './axios'
import { isSuccessEnvelope } from './code-policy'
import { isBusinessRequestError } from './errors'
// 带入 @walnut/http 的 axios 模块增强（_carryToken / _duplicateAuthRetried 等旧调用点字段）。
import '@walnut/http/types'

function headerOf(config: InternalAxiosRequestConfig, name: string): string | undefined {
  const headers = config.headers as unknown as {
    get?: (key: string) => unknown
    toJSON?: () => Record<string, unknown>
  } & Record<string, unknown>
  const viaGet = typeof headers.get === 'function' ? headers.get(name) : undefined
  if (viaGet !== undefined && viaGet !== null) return String(viaGet)
  const plain = typeof headers.toJSON === 'function' ? headers.toJSON() : headers
  for (const [key, value] of Object.entries(plain)) {
    if (key.toLowerCase() === name.toLowerCase() && value !== undefined && value !== null)
      return String(value)
  }
  return undefined
}

interface AdapterResult {
  status: number
  data: unknown
}
type AdapterHandler = (
  config: InternalAxiosRequestConfig,
  call: number,
) => AdapterResult | Promise<AdapterResult>

function createMockAdapter(handler: AdapterHandler) {
  const calls: InternalAxiosRequestConfig[] = []
  const adapter: AxiosAdapter = async (config) => {
    calls.push(config)
    const result = await handler(config, calls.length)
    return {
      data: result.data,
      status: result.status,
      statusText: 'OK',
      headers: {},
      config,
    } as AxiosResponse
  }
  return { adapter, calls }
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
              clientType: 'admin-web',
              sid: null,
              mfaVerified: true,
            },
    }),
    getCredentials: () => ({ accessToken: token, refreshToken: '', deviceId: null, version }),
    refresh: vi.fn(async () => {
      token = 'AT_NEW'
      version += 1
      return 'AT_NEW'
    }),
    ensureSignMaterial: vi.fn(async (force?: boolean) => {
      counters.ensures.push(force)
      return null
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

const ADMIN_LIKE: readonly CodePolicyOverride[] = [
  {
    code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    class: 'auth-session-terminal',
    action: 'terminal',
    endReason: 'client-not-allowed',
    revoke: true,
    notify: 'never',
    message: 'Session Ended',
  },
  { code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, message: 'Refresh Token Expired' },
]

interface ClientOptions {
  handler: AdapterHandler
  token?: string
  session?: SessionPort
  runtime?: Partial<BusinessRuntimeOptions>
  withAdminOverrides?: boolean
}

function createClient(options: ClientOptions) {
  const mock = createMockAdapter(options.handler)
  const effects = createEffects()
  const revoke = vi.fn(async () => undefined)
  const fake = createFakeSession({ token: options.token ?? 'AT1', version: 1 })
  const session = options.session ?? fake.session
  const client = createBusinessAxiosClient({
    profile: 'test',
    originalConfig: { baseURL: '', adapter: mock.adapter },
    session,
    effects,
    revokeServerSession: revoke,
    ...(options.withAdminOverrides ? { codeOverrides: ADMIN_LIKE } : {}),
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

function wireBody(config: InternalAxiosRequestConfig): Record<string, unknown> {
  const raw = config.data
  return typeof raw === 'string'
    ? (JSON.parse(raw) as Record<string, unknown>)
    : (raw as Record<string, unknown>)
}

function createCryptoTransforms() {
  let keyVersion = 0
  const calls = { recover: 0, encrypt: 0 }
  const transforms: RequestTransforms = {
    beforeSign(draft, state) {
      if (state.encrypted === true) return
      state.encrypted = true
      state.plainBody = { ...(draft.data as Record<string, unknown>) }
      calls.encrypt += 1
      const plain = (draft.data as { secret: string }).secret
      draft.data = { secret: `enc:k${keyVersion}:${plain}` }
    },
    recoverCrypto({ state, error }) {
      if (error.code !== 40011) return false
      calls.recover += 1
      if (state.plainBody === undefined) return false
      keyVersion += 1
      state.encrypted = false
      return true
    },
  }
  return { transforms, calls }
}

describe('createBusinessAxiosClient：装配与 @walnut/http 机制兼容', () => {
  it('返回 @walnut/http 的 Axios 实例（get/post/request/isCancel 形状 + 默认接受所有 HTTP 状态）', () => {
    const { client } = createClient({
      handler: () => ({ status: 200, data: { code: 20000, data: null } }),
    })
    expect(typeof client.get).toBe('function')
    expect(typeof client.post).toBe('function')
    expect(typeof client.request).toBe('function')
    expect(typeof client.isCancel).toBe('function')
  })

  it('请求拦截器组装顺序：env 头 → Bearer → 加密 → 签名（加密后的 body、未补 t 的 params）→ afterSign 补 t；响应 20000 直接返回 data', async () => {
    const order: string[] = []
    const signInputs: Array<Record<string, unknown>> = []
    const { adapter, calls } = createMockAdapter(() => ({
      status: 200,
      data: { code: 20000, data: { ok: true } },
    }))
    const fake = createFakeSession({ token: 'AT1' })
    const effects = createEffects()
    const client = createBusinessAxiosClient({
      profile: 'test',
      originalConfig: { adapter },
      session: fake.session,
      effects,
      env: {
        profile: 'test',
        clientType: 'admin-web',
        authTransport: 'bearer',
        requestHeaders: () => {
          order.push('env')
          return { 'x-client-type': 'admin-web' }
        },
      },
      transforms: {
        beforeSign: (draft, state) => {
          order.push('beforeSign')
          state.encrypted = true
          state.plainBody = { ...(draft.data as Record<string, unknown>) }
          draft.data = { secret: 'enc' }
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
          return { 'x-sign': 'sig-1', 'x-timestamp': '111' }
        },
      },
    })

    const data = await client.post<{ ok: boolean }>({
      url: '/x?y=1',
      params: { a: 1 },
      data: { password: 'p' },
    })

    expect(data).toEqual({ ok: true })
    expect(order).toEqual(['env', 'beforeSign', 'sign', 'afterSign'])
    expect(signInputs).toHaveLength(1)
    expect(signInputs[0]!.body).toEqual({ secret: 'enc' })
    expect(signInputs[0]!.params).toEqual({ a: 1 }) // t 不在签名原文里
    expect((signInputs[0]!.headers as Record<string, string>).Authorization).toBe('Bearer AT1')

    expect(calls).toHaveLength(1)
    const config = calls[0]!
    expect(wireBody(config)).toEqual({ secret: 'enc' })
    expect(config.params).toEqual({ a: 1, t: 111 })
    expect(headerOf(config, 'x-client-type')).toBe('admin-web')
    expect(headerOf(config, 'Authorization')).toBe('Bearer AT1')
    expect(headerOf(config, 'x-sign')).toBe('sig-1')
    expect(config._cache_force_update).toBeUndefined() // 首次请求不绕过去重
    expect(effects.notify).not.toHaveBeenCalled()
  })

  it('_carryToken:false → 不发 Authorization；policy.heal.duplicateAuth=false → 跳过 40109 自愈（QR / 桌面登录 opt-out）', async () => {
    const { client, calls, revoke, counters, effects } = createClient({
      handler: () => ({ status: 200, data: { code: 40109, msg: 'duplicate' } }),
    })
    const error = await rejection(
      client.post({
        url: '/auth/qr/exchange',
        _carryToken: false,
        _walnut: { policy: { heal: { duplicateAuth: false } } },
      }),
    )
    expect(calls).toHaveLength(1)
    expect(headerOf(calls[0]!, 'Authorization')).toBeUndefined()
    expect(revoke).not.toHaveBeenCalled()
    expect(counters.clears).toBe(0)
    expect(effects.notify).toHaveBeenCalledTimes(1)
    expect((error as BusinessRequestError).code).toBe(40109)
  })

  it('cancel 原样透传（CanceledError / ERR_CANCELED），不通知、不清态、不重放', async () => {
    const canceled = Object.assign(new Error('canceled'), {
      name: 'CanceledError',
      code: 'ERR_CANCELED',
    })
    const { adapter, calls } = createMockAdapter(() => {
      throw canceled
    })
    const fake = createFakeSession({ token: 'AT1' })
    const effects = createEffects()
    const client = createBusinessAxiosClient({
      profile: 'test',
      originalConfig: { adapter },
      session: fake.session,
      effects,
    })
    const error = await rejection(client.get({ url: '/slow' }))
    expect(error).toBe(canceled)
    expect(calls).toHaveLength(1)
    expect(effects.onTransportError).not.toHaveBeenCalled()
    expect(effects.notify).not.toHaveBeenCalled()
    expect(fake.counters.clears).toBe(0)
  })

  it('network Error / 超时 → onTransportError + transport 错误；不清态、不 notify', async () => {
    const network = createClient({
      handler: () => {
        throw new Error('Network Error')
      },
    })
    const networkError = await rejection(network.client.get({ url: '/x' }))
    expect(isBusinessRequestError(networkError)).toBe(true)
    expect((networkError as BusinessRequestError).kind).toBe('transport')
    expect(network.effects.onTransportError).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'network' }),
    )
    expect(network.effects.notify).not.toHaveBeenCalled()
    expect(network.counters.clears).toBe(0)

    const timeout = createClient({
      handler: () => {
        throw new AxiosError('timeout of 10000ms exceeded', 'ECONNABORTED')
      },
    })
    const timeoutError = await rejection(timeout.client.get({ url: '/x' }))
    expect((timeoutError as BusinessRequestError).kind).toBe('transport')
    expect(timeout.effects.onTransportError).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'timeout' }),
    )
    expect(timeout.counters.clears).toBe(0)
  })
})

describe('axios 适配器：40011 自愈回归（重放用 state 恢复明文 + 重新加密 + 预算 1）', () => {
  it('40011 → 重放请求是**新信封**（新公钥 k1、只包一层），重放走 replayWithoutDedup；成功返回 data', async () => {
    const crypto = createCryptoTransforms()
    const { client, calls, effects, counters } = createClient({
      token: 'AT1',
      runtime: { transforms: crypto.transforms },
      handler: (_config, call) => {
        if (call === 1) return { status: 200, data: { code: 40011, msg: 'RSA decrypt failed' } }
        return { status: 200, data: { code: 20000, data: { saved: true } } }
      },
    })

    const data = await client.post<{ saved: boolean }>({
      url: '/system/user/lock/preference',
      data: { secret: 'p@ss' },
    })

    expect(data).toEqual({ saved: true })
    expect(calls).toHaveLength(2)
    // 首次请求：k0 信封
    expect(wireBody(calls[0]!)).toEqual({ secret: 'enc:k0:p@ss' })
    // 重放请求：k1 新信封、只包一层（不是旧密文原样重放，也不是双层加密）
    expect(wireBody(calls[1]!)).toEqual({ secret: 'enc:k1:p@ss' })
    expect(JSON.stringify(wireBody(calls[1]!))).not.toContain('enc:k1:enc:')
    expect(JSON.stringify(wireBody(calls[1]!))).not.toContain('k0')
    // 重放走 @walnut/http/replay 的 replayWithoutDedup（绕开 cache / throttle 去重）
    expect(calls[1]!._cache_force_update).toBe(true)
    expect(calls[1]!._throttle).toBe(0)
    // 只重放一次、不 notify、不清态
    expect(crypto.calls.recover).toBe(1)
    expect(crypto.calls.encrypt).toBe(2)
    expect(effects.notify).not.toHaveBeenCalled()
    expect(counters.clears).toBe(0)
  })

  it('持久 40011：最多重放一次；二次仍 40011 抛错 + notify 一次（不无限循环）', async () => {
    const crypto = createCryptoTransforms()
    const { client, calls, effects, counters } = createClient({
      token: 'AT1',
      runtime: { transforms: crypto.transforms },
      handler: () => ({ status: 200, data: { code: 40011, msg: 'RSA decrypt failed' } }),
    })

    const error = await rejection(
      client.post({ url: '/system/user/lock/preference', data: { secret: 'p@ss' } }),
    )
    expect(isBusinessRequestError(error)).toBe(true)
    expect((error as BusinessRequestError).code).toBe(40011)
    expect(calls).toHaveLength(2) // 首次 + 一次重放，仅此而已
    expect(crypto.calls.recover).toBe(1)
    expect(crypto.calls.encrypt).toBe(2)
    expect(wireBody(calls[1]!)).toEqual({ secret: 'enc:k1:p@ss' })
    expect(effects.notify).toHaveBeenCalledTimes(1)
    expect(counters.clears).toBe(0)
  })

  it('40011 预算耗尽后不再请求（无下一次 adapter 调用）', async () => {
    const crypto = createCryptoTransforms()
    const { client, calls } = createClient({
      token: 'AT1',
      runtime: { transforms: crypto.transforms },
      handler: () => ({ status: 200, data: { code: 40011, msg: 'still failing' } }),
    })
    await rejection(client.post({ url: '/x', data: { secret: 'p@ss' } }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toHaveLength(2)
  })
})

describe('axios 适配器：40101 刷新重放 / 40102-rotate / 单飞清态', () => {
  it('40101 → refresh 一次 → 重放带新 Bearer（replayWithoutDedup）→ 成功；持久 40101 只重放一次', async () => {
    const { client, calls, session, effects, counters } = createClient({
      handler: (config) => {
        if (headerOf(config, 'Authorization') === 'Bearer AT_NEW') {
          return { status: 200, data: { code: 20000, data: 'ok' } }
        }
        return { status: 200, data: { code: 40101, msg: 'AT expired' } }
      },
    })

    const data = await client.get<string>({ url: '/system/user/me/profile' })
    expect(data).toBe('ok')
    expect(session.refresh).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(2)
    expect(headerOf(calls[0]!, 'Authorization')).toBe('Bearer AT1')
    expect(headerOf(calls[1]!, 'Authorization')).toBe('Bearer AT_NEW')
    expect(calls[1]!._cache_force_update).toBe(true)
    expect(calls[1]!._throttle).toBe(0)
    expect(effects.notify).not.toHaveBeenCalled()
    expect(counters.clears).toBe(0)

    const persistent = createClient({
      handler: () => ({ status: 200, data: { code: 40101, msg: 'AT expired' } }),
    })
    const error = await rejection(persistent.client.get({ url: '/system/user/me/profile' }))
    expect((error as BusinessRequestError).code).toBe(40101)
    expect(persistent.session.refresh).toHaveBeenCalledTimes(1)
    expect(persistent.calls).toHaveLength(2)
    expect(persistent.effects.notify).toHaveBeenCalledTimes(1)
    expect(persistent.counters.clears).toBe(0)
  })

  it('40102 + revokeReason=rotate → 不终态、不清态、不 notify、不重放（持久失败直接抛）', async () => {
    const { client, calls, effects, counters, revoke } = createClient({
      handler: () => ({
        status: 200,
        data: { code: 40102, msg: 'rotate grace', meta: { revokeReason: 'rotate' } },
      }),
      withAdminOverrides: true,
    })
    const error = await rejection(client.get({ url: '/system/user/me/profile' }))
    expect((error as BusinessRequestError).code).toBe(40102)
    expect((error as BusinessRequestError).message).toBe('Refresh Token Expired')
    expect(counters.clears).toBe(0)
    expect(revoke).not.toHaveBeenCalled()
    expect(effects.onSessionExpired).not.toHaveBeenCalled()
    expect(effects.notify).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
  })

  it('40102（非 rotate）→ 清态（不 revoke）+ 回调一次 + Refresh Token Expired', async () => {
    const { client, effects, counters, revoke } = createClient({
      handler: () => ({ status: 200, data: { code: 40102, msg: 'refresh token expired' } }),
      withAdminOverrides: true,
    })
    const error = await rejection(client.get({ url: '/system/user/me/profile' }))
    expect((error as BusinessRequestError).message).toBe('Refresh Token Expired')
    expect(counters.clears).toBe(1)
    expect(revoke).not.toHaveBeenCalled()
    expect(effects.onSessionExpired).toHaveBeenCalledTimes(1)
    expect(effects.onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'refresh-expired', code: 40102 }),
    )
    expect(effects.notify).not.toHaveBeenCalled()
  })

  it('并发 40121 → 单飞 endSession：revoke once / clear once / onSessionExpired once（多请求不重复清态）', async () => {
    let releaseRevoke!: () => void
    const { client, effects, counters, revoke } = createClient({
      handler: () => ({ status: 200, data: { code: 40121, msg: 'client mismatch' } }),
    })
    revoke.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseRevoke = resolve
      })
    })

    const pending = [
      rejection(client.get({ url: '/a' })),
      rejection(client.get({ url: '/b' })),
      rejection(client.get({ url: '/c' })),
    ]
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledTimes(1))
    releaseRevoke()
    const errors = await Promise.all(pending)
    expect(errors.every((e) => (e as BusinessRequestError).code === 40121)).toBe(true)
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(revoke).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'client-mismatch', revoke: true, code: 40121 }),
    )
    expect(counters.clears).toBe(1)
    expect(effects.onSessionExpired).toHaveBeenCalledTimes(1)
    expect(effects.notify).not.toHaveBeenCalled()
  })

  it('迟到的 401（清态之后才返回）→ stale 守卫：不二次清态 / 不二次回调', async () => {
    let releaseSlow!: () => void
    const { client, effects, counters } = createClient({
      handler: async (config) => {
        if (config.url === '/slow') {
          await new Promise<void>((resolve) => {
            releaseSlow = resolve
          })
          return { status: 200, data: { code: 40102, msg: 'late 401' } }
        }
        return { status: 200, data: { code: 40121, msg: 'client mismatch' } }
      },
    })

    // slow 在清态前就发出（sent AT=AT1），但响应在清态之后才回来。
    const slow = rejection(client.get({ url: '/slow' }))
    await vi.waitFor(() => expect(typeof releaseSlow).toBe('function'))
    const fast = rejection(client.get({ url: '/fast' }))
    await vi.waitFor(() => expect(counters.clears).toBe(1))
    releaseSlow()
    const slowError = (await slow) as BusinessRequestError
    await fast
    expect(slowError.kind).toBe('stale-session')
    expect(slowError.code).toBe(40102)
    expect(counters.clears).toBe(1)
    expect(effects.onSessionExpired).toHaveBeenCalledTimes(1)
    expect(effects.notify).not.toHaveBeenCalled()
  })
})

describe('axios 适配器：端点策略 / raw / 无信封 status', () => {
  it('refresh 端点 40101 不递归刷新、静默；signout 40109 不自愈、静默', async () => {
    const refresh = createClient({
      handler: () => ({ status: 200, data: { code: 40101, msg: 'AT expired' } }),
    })
    const refreshError = await rejection(refresh.client.post({ url: AuthRoutes.REFRESH }))
    expect((refreshError as BusinessRequestError).code).toBe(40101)
    expect(refresh.session.refresh).not.toHaveBeenCalled()
    expect(refresh.effects.notify).not.toHaveBeenCalled()

    const signout = createClient({
      handler: () => ({ status: 200, data: { code: 40109, msg: 'duplicate' } }),
    })
    const signoutError = await rejection(signout.client.post({ url: AuthRoutes.SIGNOUT }))
    expect((signoutError as BusinessRequestError).code).toBe(40109)
    expect(signout.revoke).not.toHaveBeenCalled()
    expect(signout.counters.clears).toBe(0)
    expect(signout.effects.notify).not.toHaveBeenCalled()
  })

  it('raw 策略（_walnut.policy.response=raw）直接返回 body；普通请求仍走信封', async () => {
    const { client } = createClient({
      handler: () => ({ status: 200, data: { raw: true } }),
    })
    const raw = await client.get<{ raw: boolean }>({
      url: '/security/cap/challenge',
      _walnut: { policy: { response: 'raw' } },
    })
    expect(raw).toEqual({ raw: true })
  })

  it('无信封 HTTP 502（网关错误页）→ 统一归一为 BusinessRequestError(502/kind=http) + notify 一次；不清态', async () => {
    const { client, effects, counters } = createClient({
      handler: () => ({ status: 502, data: '<html>bad gateway</html>' }),
    })
    const error = await rejection(client.get({ url: '/x' }))
    expect((error as BusinessRequestError).code).toBe(502)
    expect((error as BusinessRequestError).kind).toBe('http')
    expect((error as BusinessRequestError).message).toBe('[502] HTTP 502')
    expect(effects.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'HTTP 502', code: 502 }),
    )
    expect(counters.clears).toBe(0)
  })

  it('isSuccessEnvelope 与 @walnut/contract SUCCESS 同源（cache / throttle 谓词）', () => {
    expect(isSuccessEnvelope({ code: 20000 })).toBe(true)
    expect(isSuccessEnvelope({ code: 20001 })).toBe(false)
  })
})
