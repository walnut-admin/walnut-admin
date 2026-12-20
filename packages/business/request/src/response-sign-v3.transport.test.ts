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
import { isBusinessRequestError } from './errors'
import { createBusinessFetchClient } from './fetch'
import { createResponseSignVerifier } from './response-sign'

/**
 * 响应签增强：resp-v3 / accept 协商 / R2 错误壳签 / R4 设备绑定响应签 的 request 端到端。
 * fetch transport + 真实 runtime（不 mock runtime）：成功 v3、错误壳 verify-if-present、
 * required 降级拒绝、sign-free 设备密钥、缺头语义与「不重试 / 不 refresh / 不清态」。
 */

const SESSION_KEY = 'cmVzcG9uc2Utc2lnbi1zZXNzaW9uLXJvb3QtMzJieXRlcyEh'
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NOW = EPOCH * 12 * 60 * 60 * 1000 + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const OK_BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'
const WHITELISTED_PATH = '/auth/keys'
const CREDS = { sessionKey: SESSION_KEY, aesKey: AES_KEY }
const V3_SIGN_PREFIX = `v3.sk1-${'A'.repeat(16)}.${'a'.repeat(86)}`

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
  requestNonce?: string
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
  const path = (input.path ?? WHITELISTED_PATH).toLowerCase()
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

function signResponseV2(input: { bodyText: string; nonce?: string; status?: number }): string {
  const key = hkdfSha256(
    sha256Bytes(base64ToBytes(SESSION_KEY)),
    utf8Bytes(AES_KEY),
    utf8Bytes(`walnut-reqsign-v2:resp:${EPOCH}`),
    32,
  )
  const bodyHash = hexOf(sha256Bytes(utf8Bytes(input.bodyText)))
  const nonce = input.nonce ?? NONCE
  const status = String(input.status ?? 200)
  const raw = `resp-v2\n${utf8Bytes(nonce).length}:${nonce}\n${utf8Bytes(status).length}:${status}\n64:${bodyHash}\n`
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
              realm: 'admin',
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

function createV2Signer(options: { nonce?: string; kid?: string } = {}): SignerPort & {
  sign: ReturnType<typeof vi.fn>
} {
  const sign = vi.fn((): Record<string, string> => ({
    'X-Sign-Version': '2',
    'X-Sign': `v2.${options.kid ?? KID}.${'a'.repeat(64)}`,
    'X-Nonce': options.nonce ?? NONCE,
    'X-Timestamp': String(NOW),
  }))
  return { sign }
}

function createV3Signer(): SignerPort {
  return {
    sign: (): Record<string, string> => ({
      'X-Sign-Version': '3',
      'X-Sign': V3_SIGN_PREFIX,
      'X-Nonce': NONCE,
      'X-Timestamp': String(NOW),
    }),
  }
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

function verifier(options: {
  accept?: 'off' | 'prefer' | 'required'
  getCredentials?: () => typeof CREDS | null
  getDeviceKey?: () => string | null
}): ResponseSignPort {
  return createResponseSignVerifier({
    mode: 'enforce',
    accept: options.accept ?? 'prefer',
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

describe('r1 accept 协商：prepare 注入头 / 非签免请求补 X-Nonce', () => {
  it('responseSignAccept=prefer → 发 X-Response-Sign-Version: 3；off → 不发', async () => {
    const mk = (accept: 'off' | 'prefer') => {
      const { fetch, calls } = createFetchMock(() => ({
        status: 200,
        text: OK_BODY,
        headers: {
          'x-response-sign':
            accept === 'prefer'
              ? signResponseV3({ bodyText: OK_BODY })
              : signResponseV2({ bodyText: OK_BODY }),
        },
      }))
      const client = createBusinessFetchClient({
        profile: 'test',
        baseURL: 'http://api.test',
        session: createFakeSession(),
        signer: createV3Signer(),
        responseSign: verifier({ accept }),
        responseSignAccept: accept,
        fetch,
        effects: createEffects(),
      })
      return { client, calls }
    }
    const preferred = mk('prefer')
    await expect(preferred.client.get({ url: WHITELISTED_PATH })).resolves.toEqual({ ok: true })
    expect(preferred.calls[0]?.headers['X-Response-Sign-Version']).toBe('3')
    // 已签名请求的 X-Nonce 仍由 signer 覆盖（签名用 nonce）。
    expect(preferred.calls[0]?.headers['X-Nonce']).toBe(NONCE)

    const off = mk('off')
    await expect(off.client.get({ url: WHITELISTED_PATH })).resolves.toEqual({ ok: true })
    expect(off.calls[0]?.headers['X-Response-Sign-Version']).toBeUndefined()
  })

  it('sign-free（/auth/refresh）开启 accept 且无签名器 → 自动补 32hex X-Nonce + accept 头', async () => {
    const calls: Array<Record<string, string>> = []
    const fetch = async (_url: string, init: { headers: Record<string, string> }) => {
      calls.push(init.headers)
      return { status: 200, headers: {}, text: async () => OK_BODY }
    }
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      responseSign: verifier({ accept: 'prefer', getDeviceKey: () => AES_KEY }),
      responseSignAccept: 'prefer',
      fetch,
      effects: createEffects(),
    })
    await expect(client.post({ url: '/auth/refresh' })).resolves.toEqual({ ok: true })
    expect(calls[0]?.['X-Response-Sign-Version']).toBe('3')
    expect(calls[0]?.['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(calls[0]?.['X-Sign']).toBeUndefined()
  })
})

describe('r1 成功响应 v3：session-key / dual-factor 验签与 required 降级拒绝', () => {
  it('v3 会话 key 请求 + v3 响应（method+path 绑定）→ 验签通过', async () => {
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
      responseSign: verifier({ accept: 'prefer' }),
      responseSignAccept: 'prefer',
      fetch,
      effects,
    })
    await expect(client.get({ url: WHITELISTED_PATH })).resolves.toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(effects.telemetry).toHaveBeenCalledWith({
      type: 'response-sign',
      phase: 'verified',
      method: 'GET',
      path: WHITELISTED_PATH,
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
      responseSign: verifier({ accept: 'prefer' }),
      responseSignAccept: 'prefer',
      fetch,
      effects,
    })
    const error = await client.get({ url: WHITELISTED_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
    expect(calls).toHaveLength(1)
    expect(session.refresh).not.toHaveBeenCalled()
    expect(session.clearSession).not.toHaveBeenCalled()
    expect(effects.notify).toHaveBeenCalledTimes(1)
  })

  it('required 模式：服务端仍发 v2（降级）→ 40099 version-downgrade', async () => {
    const { fetch } = createFetchMock(() => ({
      status: 200,
      text: OK_BODY,
      headers: {
        'x-response-sign': `v2.${KID}.${'b'.repeat(64)}`,
      },
    }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV2Signer(),
      responseSign: verifier({ accept: 'required' }),
      responseSignAccept: 'required',
      fetch,
      effects: createEffects(),
    })
    const error = await client.get({ url: WHITELISTED_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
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
    const session = createFakeSession()
    const signer = createV2Signer()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session,
      signer,
      responseSign: verifier({ accept: 'prefer' }),
      responseSignAccept: 'prefer',
      fetch,
      effects,
    })
    const error = (await client
      .get({ url: WHITELISTED_PATH })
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
    const signer = createV2Signer()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session,
      signer,
      responseSign: verifier({ accept: 'prefer' }),
      responseSignAccept: 'prefer',
      fetch,
      effects,
    })
    const error = await client.get({ url: WHITELISTED_PATH }).catch((e: unknown) => e)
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
      signer: createV2Signer(),
      responseSign: verifier({ accept: 'required' }),
      responseSignAccept: 'required',
      fetch,
      effects,
    })
    const error = (await client
      .get({ url: WHITELISTED_PATH })
      .catch((e: unknown) => e)) as BusinessRequestError
    expect(error.code).toBe(40105)
    expect(error.kind).not.toBe('response-signature')
    expect(calls).toHaveLength(1)
    expect(session.refresh).not.toHaveBeenCalled()
  })
})

describe('r4 设备绑定响应签：匿名 single-factor / sign-free（refresh）', () => {
  it('匿名 single-factor 请求（无 Authorization）+ v3 设备签 → getDeviceKey 验签通过', async () => {
    const body = JSON.stringify({ data: { userId: 'u1' }, code: 20000, msg: 'response.20000' })
    const { fetch } = createFetchMock(() => ({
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
      signer: createV2Signer(),
      responseSign: verifier({
        accept: 'prefer',
        getCredentials: () => null,
        getDeviceKey: () => AES_KEY,
      }),
      responseSignAccept: 'prefer',
      fetch,
      effects: createEffects(),
    })
    await expect(client.post({ url: '/auth/otp/verify' })).resolves.toEqual({ userId: 'u1' })
  })

  it('sign-free refresh：v3 设备签（admin 请求仍带 X-Sign / sessionKey）→ kRespDevice 验签通过', async () => {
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
      signer: createV2Signer(),
      responseSign: verifier({ accept: 'prefer', getDeviceKey: () => AES_KEY }),
      responseSignAccept: 'prefer',
      fetch,
      effects: createEffects(),
    })
    await expect(client.post({ url: '/auth/refresh' })).resolves.toEqual({ accessToken: 'at' })
    // 仍带 accept 头（旧端零变化的是不带 accept 的端）。
    expect(calls[0]?.headers['X-Response-Sign-Version']).toBe('3')
  })

  it('required：sign-free 白名单缺头 → missing（40099）；prefer：缺头放行', async () => {
    const body = JSON.stringify({ data: true, code: 20000, msg: 'response.20000' })
    const mk = (accept: 'prefer' | 'required') =>
      createBusinessFetchClient({
        profile: 'test',
        baseURL: 'http://api.test',
        session: createFakeSession(),
        responseSign: verifier({ accept, getDeviceKey: () => AES_KEY }),
        responseSignAccept: accept,
        fetch: createFetchMock(() => ({ status: 200, text: body, headers: {} })).fetch,
        effects: createEffects(),
      })
    await expect(mk('prefer').post({ url: '/auth/signout' })).resolves.toEqual(true)
    const error = await mk('required')
      .post({ url: '/auth/signout' })
      .catch((e: unknown) => e)
    expectSignFailure(error)
  })
})
