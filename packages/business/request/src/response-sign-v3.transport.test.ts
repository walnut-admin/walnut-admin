import type { AxiosAdapter } from 'axios'
import type { BusinessRequestError } from './errors'
import type { EffectPorts, ResponseSignPort, SessionPort, SignerPort } from './types'
import {
  base64ToBytes,
  hkdfSha256,
  hmacSha256Bytes,
  sha256Bytes,
  utf8Bytes,
} from '@walnut/crypto-sdk'
import { describe, expect, it, vi } from 'vitest'
import { createBusinessAxiosClient } from './axios'
import { isBusinessRequestError } from './errors'
import { createBusinessFetchClient } from './fetch'
import { createResponseSignVerifier } from './response-sign'

/**
 * 响应签（**v3-only**）的 request 端到端：fetch transport + 真实 runtime（不 mock runtime）。
 * - runtime 恒发 `X-Response-Sign-Version: 3`（无 accept 模式 / 无 off）；
 * - v3 会话成功响应验 resp-v3；v2 头 / 改 method·path → 40099，不重试 / 不 refresh / 不清态；
 * - 错误壳 verify-if-present；设备绑定（v3-pre 匿名 / sign-free）用 kRespDevice；
 * - 已签名 v3 会话成功响应缺头 → missing fail-closed（不看业务路径）；设备层缺头按原流程放行。
 */

const SESSION_KEY = 'cmVzcG9uc2Utc2lnbi1zZXNzaW9uLXJvb3QtMzJieXRlcyEh'
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NOW = EPOCH * 12 * 60 * 60 * 1000 + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const OK_BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'
const SESSION_PATH = '/auth/keys'
const CREDS = { sessionKey: SESSION_KEY, aesKey: AES_KEY }
const V3_SIGN_PREFIX = `v3.sk1-${'A'.repeat(16)}.${'a'.repeat(86)}`
const V3_PRE_SIGN_PREFIX = `v3.pk1-${'B'.repeat(16)}.${'b'.repeat(86)}`

function hexOf(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

function signResponseV3(input: {
  bodyText: string
  nonce?: string
  status?: number
  method?: string
  path?: string
  keyKind?: 'session' | 'device'
  epoch?: number
  kid?: string
  deviceAesKey?: string
}): string {
  const epoch = input.epoch ?? EPOCH
  const kid = input.kid ?? `e${epoch}`
  const key =
    input.keyKind === 'device'
      ? hkdfSha256(
          sha256Bytes(utf8Bytes(input.deviceAesKey ?? AES_KEY)),
          utf8Bytes(input.deviceAesKey ?? AES_KEY),
          utf8Bytes(`walnut-reqsign-v2:anon:resp:${epoch}`),
          32,
        )
      : hkdfSha256(
          sha256Bytes(base64ToBytes(SESSION_KEY)),
          utf8Bytes(AES_KEY),
          utf8Bytes(`walnut-reqsign-v2:resp:${epoch}`),
          32,
        )
  const bodyHash = hexOf(sha256Bytes(utf8Bytes(input.bodyText)))
  const method = (input.method ?? 'GET').toUpperCase()
  const path = (input.path ?? SESSION_PATH).toLowerCase()
  const nonce = input.nonce ?? NONCE
  const status = String(input.status ?? 200)
  const raw =
    `resp-v3\n` +
    `${utf8Bytes(method).length}:${method}\n` +
    `${utf8Bytes(path).length}:${path}\n` +
    `${utf8Bytes(nonce).length}:${nonce}\n` +
    `${utf8Bytes(status).length}:${status}\n` +
    `${utf8Bytes(bodyHash).length}:${bodyHash}\n`
  return `v3.${kid}.${hexOf(hmacSha256Bytes(raw, key))}`
}

/** v2 响应头（仅用于证明 v2 已被拒绝 → 40099 malformed）。 */
function signResponseV2(bodyText: string): string {
  const key = hkdfSha256(
    sha256Bytes(base64ToBytes(SESSION_KEY)),
    utf8Bytes(AES_KEY),
    utf8Bytes(`walnut-reqsign-v2:resp:${EPOCH}`),
    32,
  )
  const bodyHash = hexOf(sha256Bytes(utf8Bytes(bodyText)))
  const raw = `resp-v2\n32:${NONCE}\n3:200\n64:${bodyHash}\n`
  return `v2.${KID}.${hexOf(hmacSha256Bytes(raw, key))}`
}

function createFakeSession(
  token = 'AT1',
): SessionPort & { refresh: ReturnType<typeof vi.fn>; clearSession: ReturnType<typeof vi.fn> } {
  return {
    getSnapshot: () => ({
      status: token === '' ? 'anonymous' : 'authenticated',
      version: 1,
      session:
        token === ''
          ? null
          : {
              userName: 'u',
              userId: '1',
              clientType: 'admin-web',
              sid: 'sid-1',
              mfaVerified: true,
            },
    }),
    getCredentials: () => ({ accessToken: token, refreshToken: 'rt', deviceId: 'd1', version: 1 }),
    refresh: vi.fn(async () => 'AT_NEW'),
    ensureSignMaterial: vi.fn(async () => ({ aesKey: AES_KEY, sessionKey: SESSION_KEY })),
    invalidateSignMaterial: vi.fn(async () => undefined),
    clearSession: vi.fn(async () => undefined),
  }
}

function createEffects() {
  const telemetry = vi.fn()
  const effects = {
    notify: vi.fn(),
    onSessionExpired: vi.fn(),
    onMfaRequired: vi.fn(),
    onMfaVerifyFailed: vi.fn(),
    onAccountLocked: vi.fn(),
    onForbidden: vi.fn(async () => false),
    onCapabilityDenied: vi.fn(),
    onTransportError: vi.fn(),
    telemetry,
  }
  return effects as unknown as EffectPorts & typeof effects
}

function createV3Signer(): SignerPort & { sign: ReturnType<typeof vi.fn> } {
  const sign = vi.fn((): Record<string, string> => ({
    'X-Sign-Version': '3',
    'X-Sign': V3_SIGN_PREFIX,
    'X-Nonce': NONCE,
    'X-Timestamp': String(NOW),
  }))
  return { sign }
}

function createV3PreSigner(): SignerPort & { sign: ReturnType<typeof vi.fn> } {
  const sign = vi.fn((): Record<string, string> => ({
    'X-Sign-Version': '3',
    'X-Sign': V3_PRE_SIGN_PREFIX,
    'X-Nonce': NONCE,
    'X-Timestamp': String(NOW),
  }))
  return { sign }
}

function createFetchMock(
  handler: (index: number) => {
    status: number
    text?: string
    headers?: Record<string, string>
  },
) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = []
  const fetch = async (
    url: string,
    init: { headers: Record<string, string> },
  ): Promise<{ status: number; headers: Record<string, string>; text: () => Promise<string> }> => {
    calls.push({ url, headers: init.headers })
    const result = handler(calls.length - 1)
    return {
      status: result.status,
      headers: result.headers ?? {},
      text: async () => result.text ?? '',
    }
  }
  return { fetch, calls }
}

function verifier(
  options: {
    getCredentials?: () => typeof CREDS | null
    getDeviceKey?: () => string | null
  } = {},
): ResponseSignPort {
  return createResponseSignVerifier({
    getCredentials: options.getCredentials ?? (() => CREDS),
    ...(options.getDeviceKey === undefined ? {} : { getDeviceKey: options.getDeviceKey }),
    now: () => NOW,
  })
}

function expectSignFailure(error: unknown): BusinessRequestError {
  expect(isBusinessRequestError(error)).toBe(true)
  const typed = error as BusinessRequestError
  expect(typed.code).toBe(40099)
  expect(typed.kind).toBe('response-signature')
  return typed
}

describe('v3-only prepare：恒发 accept 头 / sign-free 自动补 X-Nonce', () => {
  it('每个请求恒发 X-Response-Sign-Version: 3；已签名请求的 X-Nonce 由 signer 覆盖', async () => {
    const { fetch, calls } = createFetchMock(() => ({
      status: 200,
      text: OK_BODY,
      headers: { 'x-response-sign': signResponseV3({ bodyText: OK_BODY }) },
    }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV3Signer(),
      responseSign: verifier(),
      fetch,
      effects: createEffects(),
    })
    await expect(client.get({ url: SESSION_PATH })).resolves.toEqual({ ok: true })
    expect(calls[0]?.headers['X-Response-Sign-Version']).toBe('3')
    expect(calls[0]?.headers['X-Nonce']).toBe(NONCE)
  })

  it('sign-free（/auth/refresh）无签名器 → 自动补 32hex X-Nonce + accept 头，无 X-Sign', async () => {
    const calls: Array<Record<string, string>> = []
    const fetch = async (_url: string, init: { headers: Record<string, string> }) => {
      calls.push(init.headers)
      return { status: 200, headers: {}, text: async () => OK_BODY }
    }
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      responseSign: verifier({ getDeviceKey: () => AES_KEY }),
      fetch,
      effects: createEffects(),
    })
    await expect(client.post({ url: '/auth/refresh' })).resolves.toEqual({ ok: true })
    expect(calls[0]?.['X-Response-Sign-Version']).toBe('3')
    expect(calls[0]?.['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(calls[0]?.['X-Sign']).toBeUndefined()
  })
})

describe('成功响应 v3：v3 会话验签 / v2 头被拒 / 缺头 fail-closed', () => {
  it('v3 会话 key 请求 + v3 响应（method+path 绑定）→ 验签通过 + telemetry verified', async () => {
    const { fetch, calls } = createFetchMock(() => ({
      status: 200,
      text: OK_BODY,
      headers: {
        'x-response-sign': signResponseV3({
          bodyText: OK_BODY,
          method: 'GET',
          path: '/auth/keys',
          nonce: NONCE,
        }),
      },
    }))
    const effects = createEffects()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV3Signer(),
      responseSign: verifier(),
      fetch,
      effects,
    })
    await expect(client.get({ url: SESSION_PATH })).resolves.toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(effects.telemetry).toHaveBeenCalledWith({
      type: 'response-sign',
      phase: 'verified',
      method: 'GET',
      path: SESSION_PATH,
    })
  })

  it('v3 响应被换路径（method/path 不匹配）→ 40099，不重试 / 不 refresh / 不清态', async () => {
    const { fetch, calls } = createFetchMock(() => ({
      status: 200,
      text: OK_BODY,
      headers: {
        'x-response-sign': signResponseV3({
          bodyText: OK_BODY,
          method: 'GET',
          path: '/auth/sessions',
          nonce: NONCE,
        }),
      },
    }))
    const session = createFakeSession()
    const effects = createEffects()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session,
      signer: createV3Signer(),
      responseSign: verifier(),
      fetch,
      effects,
    })
    const error = await client.get({ url: SESSION_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
    expect(calls).toHaveLength(1)
    expect(session.refresh).not.toHaveBeenCalled()
    expect(session.clearSession).not.toHaveBeenCalled()
    expect(effects.notify).toHaveBeenCalledTimes(1)
  })

  it('服务端仍发 v2 头（降级）→ 40099 malformed（v2 已删除，不可降级）', async () => {
    const { fetch } = createFetchMock(() => ({
      status: 200,
      text: OK_BODY,
      headers: { 'x-response-sign': signResponseV2(OK_BODY) },
    }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV3Signer(),
      responseSign: verifier(),
      fetch,
      effects: createEffects(),
    })
    const error = await client.get({ url: SESSION_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
  })

  it('已签名 v3 会话请求缺响应签头 → 40099 missing（任意路径，无模式开关）', async () => {
    const { fetch, calls } = createFetchMock(() => ({ status: 200, text: OK_BODY, headers: {} }))
    const session = createFakeSession()
    const effects = createEffects()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session,
      signer: createV3Signer(),
      responseSign: verifier(),
      fetch,
      effects,
    })
    const error = await client.get({ url: SESSION_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
    expect(calls).toHaveLength(1)
    expect(session.refresh).not.toHaveBeenCalled()
    expect(effects.telemetry).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'response-sign', phase: 'failed', reason: 'missing' }),
    )
  })

  it('普通业务读同样缺头 fail-closed（不再按路径挑端点）', async () => {
    const { fetch, calls } = createFetchMock(() => ({ status: 200, text: OK_BODY, headers: {} }))
    const session = createFakeSession()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session,
      signer: createV3Signer(),
      responseSign: verifier(),
      fetch,
      effects: createEffects(),
    })
    const error = await client.get({ url: '/system/user/list' }).catch((e: unknown) => e)
    expectSignFailure(error)
    expect(calls).toHaveLength(1)
    expect(session.refresh).not.toHaveBeenCalled()
    expect(session.clearSession).not.toHaveBeenCalled()
  })
})

describe('r2 错误壳响应签：verify-if-present，验不过 40099 且不触发任何恢复', () => {
  const errorBody = JSON.stringify({
    data: null,
    code: 40112,
    msg: 'response.40112',
    requestId: 'r1',
  })

  it('合法错误壳签名 → 原业务错误保留（40112），telemetry 带 scope=error', async () => {
    const { fetch } = createFetchMock(() => ({
      status: 200,
      text: errorBody,
      headers: {
        'x-response-sign': signResponseV3({
          bodyText: errorBody,
          method: 'GET',
          path: '/auth/keys',
          nonce: NONCE,
        }),
      },
    }))
    const effects = createEffects()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV3Signer(),
      responseSign: verifier(),
      fetch,
      effects,
    })
    const error = (await client
      .get({ url: SESSION_PATH })
      .catch((e: unknown) => e)) as BusinessRequestError
    expect(isBusinessRequestError(error)).toBe(true)
    expect(error.code).toBe(40112)
    expect(error.kind).not.toBe('response-signature')
    expect(effects.telemetry).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'response-sign', phase: 'verified', scope: 'error' }),
    )
  })

  it('错误壳签名被篡改 → 40099 response-signature，且先于 40112 重签：不重试 / 不 refresh / 不清态', async () => {
    const { fetch, calls } = createFetchMock(() => ({
      status: 200,
      text: errorBody,
      headers: {
        'x-response-sign': signResponseV3({
          bodyText: errorBody.replace('40112', '40105'),
          method: 'GET',
          path: '/auth/keys',
          nonce: NONCE,
        }),
      },
    }))
    const effects = createEffects()
    const session = createFakeSession()
    const signer = createV3Signer()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session,
      signer,
      responseSign: verifier(),
      fetch,
      effects,
    })
    const error = await client.get({ url: SESSION_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
    expect(calls).toHaveLength(1) // 没有 40112 重签重放
    expect(signer.sign).toHaveBeenCalledTimes(1)
    expect(session.refresh).not.toHaveBeenCalled()
    expect(session.invalidateSignMaterial).not.toHaveBeenCalled()
    expect(session.clearSession).not.toHaveBeenCalled()
    expect(effects.telemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'response-sign',
        phase: 'failed',
        scope: 'error',
        reason: 'bad-signature',
      }),
    )
  })

  it('错误壳缺签名头 → 不校验，原错误流程（40105）照旧', async () => {
    const body = JSON.stringify({ data: null, code: 40105, msg: 'response.40105', requestId: 'r1' })
    const { fetch, calls } = createFetchMock(() => ({ status: 200, text: body, headers: {} }))
    const session = createFakeSession()
    const effects = createEffects()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session,
      signer: createV3Signer(),
      responseSign: verifier(),
      fetch,
      effects,
    })
    const error = (await client
      .get({ url: SESSION_PATH })
      .catch((e: unknown) => e)) as BusinessRequestError
    expect(error.code).toBe(40105)
    expect(error.kind).not.toBe('response-signature')
    expect(calls).toHaveLength(1)
    expect(session.refresh).not.toHaveBeenCalled()
  })
})

describe('设备绑定响应签：v3-pre / sign-free（refresh）', () => {
  it('匿名 v3-pre 请求（无 Authorization）+ v3 设备签 → getDeviceKey 验签通过', async () => {
    const body = JSON.stringify({ data: { userId: 'u1' }, code: 20000, msg: 'response.20000' })
    const { fetch, calls } = createFetchMock(() => ({
      status: 200,
      text: body,
      headers: {
        'x-response-sign': signResponseV3({
          bodyText: body,
          method: 'POST',
          path: '/auth/otp/verify',
          keyKind: 'device',
        }),
      },
    }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(''),
      signer: createV3PreSigner(),
      responseSign: verifier({
        getCredentials: () => null,
        getDeviceKey: () => AES_KEY,
      }),
      fetch,
      effects: createEffects(),
    })
    await expect(client.post({ url: '/auth/otp/verify' })).resolves.toEqual({ userId: 'u1' })
    expect(calls[0]?.headers['X-Sign']).toBe(V3_PRE_SIGN_PREFIX)
  })

  it('sign-free refresh：v3 设备签 → kRespDevice 验签通过；仍发 accept 头', async () => {
    const body = JSON.stringify({ data: { accessToken: 'at' }, code: 20000, msg: 'response.20000' })
    const { fetch, calls } = createFetchMock(() => ({
      status: 200,
      text: body,
      headers: {
        'x-response-sign': signResponseV3({
          bodyText: body,
          method: 'POST',
          path: '/auth/refresh',
          keyKind: 'device',
        }),
      },
    }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      // 只补 X-Nonce（不产 X-Sign）：refresh 仍是 sign-free 请求，响应走 kRespDevice。
      signer: { sign: async () => ({ 'X-Nonce': NONCE }) },
      responseSign: verifier({ getDeviceKey: () => AES_KEY }),
      fetch,
      effects: createEffects(),
    })
    await expect(client.post({ url: '/auth/refresh' })).resolves.toEqual({ accessToken: 'at' })
    expect(calls[0]?.headers['X-Response-Sign-Version']).toBe('3')
  })

  it('sign-free 设备层缺头 → 放行（不强制设备响应签，走原流程）', async () => {
    const body = JSON.stringify({ data: true, code: 20000, msg: 'response.20000' })
    const { fetch } = createFetchMock(() => ({ status: 200, text: body, headers: {} }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      responseSign: verifier({ getDeviceKey: () => AES_KEY }),
      fetch,
      effects: createEffects(),
    })
    await expect(client.post({ url: '/auth/signout' })).resolves.toEqual(true)
  })

  it('v3-pre 请求任意路径缺头（MFA-pending）→ 放行，不误伤原流程', async () => {
    const { fetch } = createFetchMock(() => ({ status: 200, text: OK_BODY, headers: {} }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(''),
      signer: createV3PreSigner(),
      responseSign: verifier({ getCredentials: () => null, getDeviceKey: () => AES_KEY }),
      fetch,
      effects: createEffects(),
    })
    await expect(client.get({ url: '/system/user/mfa/status' })).resolves.toEqual({ ok: true })
  })

  it('非已签名请求响应带头但客户端无验签材料（登出后 capabilities）→ 材料缺失客观例外放行', async () => {
    const body = OK_BODY
    const { fetch, calls } = createFetchMock(() => ({
      status: 200,
      text: body,
      headers: {
        'x-response-sign': signResponseV3({
          bodyText: body,
          method: 'GET',
          path: '/auth/capabilities',
          keyKind: 'device',
        }),
      },
    }))
    const effects = createEffects()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(''),
      // 匿名 sign-free 请求：无 signer → 无 X-Sign；自动补 X-Nonce。
      responseSign: verifier({ getCredentials: () => null, getDeviceKey: () => null }),
      fetch,
      effects,
    })
    await expect(client.get({ url: '/auth/capabilities' })).resolves.toEqual({ ok: true })
    expect(calls[0]?.headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(effects.telemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'response-sign',
        phase: 'skipped',
        reason: 'credentials-unavailable',
      }),
    )
  })

  it('已签名 v3 会话请求响应带头但客户端无验签材料 → 仍 fail-closed 40099', async () => {
    const body = OK_BODY
    const { fetch } = createFetchMock(() => ({
      status: 200,
      text: body,
      headers: { 'x-response-sign': signResponseV3({ bodyText: body }) },
    }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV3Signer(),
      responseSign: verifier({ getCredentials: () => null, getDeviceKey: () => null }),
      fetch,
      effects: createEffects(),
    })
    await expect(client.get({ url: SESSION_PATH })).rejects.toMatchObject({
      code: 40099,
      kind: 'response-signature',
    })
  })
})

describe('axios 客户端缓存：配置响应验签即禁缓存，不按路径判断', () => {
  it('普通 GET（未带请求签）在配置 responseSign 时也传 _cache=false 且禁用 _throttle 复用', async () => {
    const seen: Array<boolean | undefined> = []
    const throttleSeen: Array<number | undefined> = []
    const adapter: AxiosAdapter = async (config) => {
      seen.push((config as unknown as { _cache?: boolean })._cache)
      throttleSeen.push((config as unknown as { _throttle?: number })._throttle)
      return {
        data: { code: 20000, data: { ok: true }, msg: 'response.20000' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }
    }
    const client = createBusinessAxiosClient({
      profile: 'test',
      originalConfig: { adapter },
      session: createFakeSession(),
      responseSign: { check: () => ({ verified: true, failure: null }) },
    })
    await expect(
      client.get({ url: '/system/user/list', _cache: true, _throttle: 500 } as never),
    ).resolves.toEqual({ ok: true })
    expect(seen[0]).toBe(false)
    expect(throttleSeen[0]).toBe(0)
  })
})
