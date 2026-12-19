import type { BusinessRequestError } from './errors'
import type { EffectPorts, ResponseSignPort, SessionPort, SignerPort } from './types'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createBusinessAxiosClient } from './axios'
import { isBusinessRequestError } from './errors'
import { createBusinessFetchClient } from './fetch'
import { createResponseSignVerifier } from './response-sign'

/**
 * 响应签名端到端（request 层 + fetch / axios 两个 transport，Round7 task-54）：
 * success → 验签通过并解包；篡改 body（即使解析后对象相同）/ 错 nonce / 缺头 → 40099 kind
 * `response-signature`，**不** refresh / 重签 / 清态 / 自动重试；错误壳 / 普通端点 / v1 请求不要求。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NOW = EPOCH * 12 * 60 * 60 * 1000 + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const OK_BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'
const SPACED_OK_BODY =
  '{ "code": 20000, "data": { "ok": true }, "msg": "response.20000", "requestId": "r1" }'
const WHITELISTED_PATH = '/auth/keys'
const NORMAL_PATH = '/system/user/list'

const CREDS = { sessionKey: SESSION_KEY, aesKey: AES_KEY }

function signResponse(input: {
  bodyText: string
  nonce?: string
  status?: number
  kid?: string
  epoch?: number
}): string {
  const epoch = input.epoch ?? EPOCH
  const kid = input.kid ?? `e${epoch}`
  const ikm = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      Buffer.from(AES_KEY, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
      32,
    ),
  )
  const bodyHash = createHash('sha256').update(input.bodyText, 'utf8').digest('hex')
  const nonce = input.nonce ?? NONCE
  const status = input.status ?? 200
  const raw =
    `resp-v2\n${Buffer.byteLength(nonce, 'utf8')}:${nonce}\n` +
    `${Buffer.byteLength(String(status), 'utf8')}:${status}\n` +
    `64:${bodyHash}\n`
  return `v2.${kid}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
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

function createEffects(telemetry = vi.fn()) {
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

/** v2 dual-factor 签名头（仅用于触发响应验签；服务端签名值本身由 requestSignV2/requestKid/nonce 决定）。 */
function createV2Signer(options: { nonce?: string; kid?: string; v1?: boolean } = {}): SignerPort {
  return {
    sign: () => {
      if (options.v1 === true) {
        return {
          'X-Sign': 'b'.repeat(64),
          'X-Nonce': options.nonce ?? NONCE,
          'X-Timestamp': String(NOW),
        }
      }
      const kid = options.kid ?? KID
      return {
        'X-Sign-Version': '2',
        'X-Sign': `v2.${kid}.${'a'.repeat(64)}`,
        'X-Nonce': options.nonce ?? NONCE,
        'X-Timestamp': String(NOW),
      }
    },
  }
}

function createVerifier(mode: 'enforce' | 'off' = 'enforce'): ResponseSignPort {
  return createResponseSignVerifier({
    mode,
    getCredentials: () => CREDS,
    now: () => NOW,
  })
}

interface FetchMockResult {
  status: number
  text?: string
  headers?: Record<string, string>
}

function createFetchMock(handler: (index: number) => FetchMockResult) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = []
  const fetch = async (
    url: string,
    init: { headers: Record<string, string> },
  ): Promise<{
    status: number
    headers: Record<string, string>
    text: () => Promise<string>
  }> => {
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

function expectSignFailure(error: unknown): BusinessRequestError {
  expect(isBusinessRequestError(error)).toBe(true)
  const typed = error as BusinessRequestError
  expect(typed.code).toBe(40099)
  expect(typed.kind).toBe('response-signature')
  return typed
}

describe('fetch transport：响应签名成功 / 篡改 / 缺头 fail-closed', () => {
  it('合法签名：验签通过 → 解包成功，telemetry 记 verified，且只发 1 次', async () => {
    const body = SPACED_OK_BODY
    const { fetch, calls } = createFetchMock(() => ({
      status: 200,
      text: body,
      headers: { 'x-response-sign': signResponse({ bodyText: body }) },
    }))
    const effects = createEffects()
    const session = createFakeSession()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session,
      signer: createV2Signer(),
      responseSign: createVerifier(),
      fetch,
      effects,
    })
    await expect(client.get({ url: WHITELISTED_PATH })).resolves.toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(session.refresh).not.toHaveBeenCalled()
    expect(effects.notify).not.toHaveBeenCalled()
    expect(effects.telemetry).toHaveBeenCalledWith({
      type: 'response-sign',
      phase: 'verified',
      method: 'GET',
      path: WHITELISTED_PATH,
    })
  })

  it('篡改 body（把带空格原文换成等价的压缩 JSON）→ fail-closed：40099 response-signature，不重试不清态', async () => {
    const { fetch, calls } = createFetchMock(() => ({
      status: 200,
      text: OK_BODY, // 与服务端签名的 SPACED_OK_BODY 解析后对象相同、字节不同
      headers: { 'x-response-sign': signResponse({ bodyText: SPACED_OK_BODY }) },
    }))
    const effects = createEffects()
    const session = createFakeSession()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session,
      signer: createV2Signer(),
      responseSign: createVerifier(),
      fetch,
      effects,
    })
    const error = await client.get({ url: WHITELISTED_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
    expect(calls).toHaveLength(1) // 不自动重试
    expect(session.refresh).not.toHaveBeenCalled()
    expect(session.clearSession).not.toHaveBeenCalled()
    expect(effects.notify).toHaveBeenCalledTimes(1)
    expect(effects.telemetry).toHaveBeenCalledWith({
      type: 'response-sign',
      phase: 'failed',
      reason: 'bad-signature',
      method: 'GET',
      path: WHITELISTED_PATH,
    })
  })

  it('白名单内 v2 请求缺 X-Response-Sign → missing fail-closed（不静默降级）', async () => {
    const { fetch } = createFetchMock(() => ({ status: 200, text: OK_BODY, headers: {} }))
    const effects = createEffects()
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV2Signer(),
      responseSign: createVerifier(),
      fetch,
      effects,
    })
    const error = await client.get({ url: WHITELISTED_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
    expect(effects.telemetry).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'response-sign', phase: 'failed', reason: 'missing' }),
    )
  })

  it('错 nonce（响应签名绑定的是另一个请求的 nonce）→ bad-signature', async () => {
    const { fetch } = createFetchMock(() => ({
      status: 200,
      text: OK_BODY,
      headers: {
        'x-response-sign': signResponse({
          bodyText: OK_BODY,
          nonce: 'ffffffffffffffffffffffffffffffff',
        }),
      },
    }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV2Signer(),
      responseSign: createVerifier(),
      fetch,
      effects: createEffects(),
    })
    const error = await client.get({ url: WHITELISTED_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
  })

  it('响应 kid 与请求 kid 不一致 → kid-mismatch', async () => {
    const { fetch } = createFetchMock(() => ({
      status: 200,
      text: OK_BODY,
      headers: { 'x-response-sign': signResponse({ bodyText: OK_BODY, epoch: EPOCH + 1 }) },
    }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV2Signer({ kid: `e${EPOCH - 1}` }),
      responseSign: createVerifier(),
      fetch,
      effects: createEffects(),
    })
    const error = await client.get({ url: WHITELISTED_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
  })

  it('错误壳（HTTP 200 + code != 20000，无签名头）按原业务码处理，不被响应签名覆盖', async () => {
    const errorBody = JSON.stringify({ code: 40105, msg: 'response.40105', requestId: 'r1' })
    const { fetch } = createFetchMock(() => ({ status: 200, text: errorBody, headers: {} }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV2Signer(),
      responseSign: createVerifier(),
      fetch,
      effects: createEffects(),
    })
    const error = (await client
      .get({ url: WHITELISTED_PATH })
      .catch((e: unknown) => e)) as BusinessRequestError
    expect(isBusinessRequestError(error)).toBe(true)
    expect(error.code).toBe(40105)
    expect(error.kind).not.toBe('response-signature')
  })

  it('普通（非白名单）端点无签名头 → 正常成功；若带头则仍验签（合法通过）', async () => {
    const plain = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV2Signer(),
      responseSign: createVerifier(),
      fetch: createFetchMock(() => ({ status: 200, text: OK_BODY, headers: {} })).fetch,
      effects: createEffects(),
    })
    await expect(plain.get({ url: NORMAL_PATH })).resolves.toEqual({ ok: true })

    const signed = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV2Signer(),
      responseSign: createVerifier(),
      fetch: createFetchMock(() => ({
        status: 200,
        text: OK_BODY,
        headers: { 'x-response-sign': signResponse({ bodyText: OK_BODY }) },
      })).fetch,
      effects: createEffects(),
    })
    await expect(signed.get({ url: NORMAL_PATH })).resolves.toEqual({ ok: true })
  })

  it('v1 请求（无 v2 信封）到白名单端点：不要求响应签名（服务端只给 v2 dual 签）', async () => {
    const { fetch } = createFetchMock(() => ({ status: 200, text: OK_BODY, headers: {} }))
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV2Signer({ v1: true }),
      responseSign: createVerifier(),
      fetch,
      effects: createEffects(),
    })
    await expect(client.get({ url: WHITELISTED_PATH })).resolves.toEqual({ ok: true })
  })

  it('显式回滚 mode=off：白名单 v2 缺头也不校验（须与服务端开关同步）', async () => {
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV2Signer(),
      responseSign: createVerifier('off'),
      fetch: createFetchMock(() => ({ status: 200, text: OK_BODY, headers: {} })).fetch,
      effects: createEffects(),
    })
    await expect(client.get({ url: WHITELISTED_PATH })).resolves.toEqual({ ok: true })
  })

  it('缺 rawBody（mock 只给已解析对象 / 无 text）→ raw-body-missing fail-closed', async () => {
    const client = createBusinessFetchClient({
      profile: 'test',
      baseURL: 'http://api.test',
      session: createFakeSession(),
      signer: createV2Signer(),
      responseSign: createVerifier(),
      fetch: async () => ({
        status: 200,
        headers: { 'x-response-sign': signResponse({ bodyText: OK_BODY }) },
        json: async () => JSON.parse(OK_BODY),
      }),
      effects: createEffects(),
    })
    const error = await client.get({ url: WHITELISTED_PATH }).catch((e: unknown) => e)
    const typed = expectSignFailure(error)
    expect(typed.message).toContain('响应完整性校验失败')
  })
})

describe('axios transport：原始文本捕获 → 验签 / 篡改 fail-closed', () => {
  interface AxiosMockResult {
    status: number
    text: string
    headers?: Record<string, string>
  }

  function createAxiosClient(handler: (index: number) => AxiosMockResult) {
    let calls = 0
    const effects = createEffects()
    const session = createFakeSession()
    const client = createBusinessAxiosClient({
      profile: 'test',
      session,
      signer: createV2Signer(),
      responseSign: createVerifier(),
      effects,
      originalConfig: {
        baseURL: 'http://api.test',
        adapter: async (config) => {
          const result = handler(calls)
          calls += 1
          return {
            data: result.text,
            status: result.status,
            statusText: 'OK',
            headers: result.headers ?? {},
            config,
          }
        },
      },
    })
    return { client, effects, session, calls: () => calls }
  }

  it('合法签名（带空格的原始文本）→ 验签通过并解包（证明 hash 用原始文本，不是 JSON.stringify 对象）', async () => {
    const { client, effects } = createAxiosClient(() => ({
      status: 200,
      text: SPACED_OK_BODY,
      headers: { 'x-response-sign': signResponse({ bodyText: SPACED_OK_BODY }) },
    }))
    await expect(client.get({ url: WHITELISTED_PATH })).resolves.toEqual({ ok: true })
    expect(effects.telemetry).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'response-sign', phase: 'verified' }),
    )
  })

  it('篡改 axios 响应体（解析后对象相同、字节不同）→ 40099 response-signature', async () => {
    const { client, session, effects, calls } = createAxiosClient(() => ({
      status: 200,
      text: OK_BODY,
      headers: { 'x-response-sign': signResponse({ bodyText: SPACED_OK_BODY }) },
    }))
    const error = await client.get({ url: WHITELISTED_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
    expect(calls()).toBe(1)
    expect(session.refresh).not.toHaveBeenCalled()
    expect(session.clearSession).not.toHaveBeenCalled()
    expect(effects.notify).toHaveBeenCalledTimes(1)
  })

  it('白名单 v2 缺头 → missing fail-closed', async () => {
    const { client } = createAxiosClient(() => ({ status: 200, text: OK_BODY, headers: {} }))
    const error = await client.get({ url: WHITELISTED_PATH }).catch((e: unknown) => e)
    expectSignFailure(error)
  })

  it('非白名单端点缺头 → 正常成功（普通 JSON 不签）', async () => {
    const { client } = createAxiosClient(() => ({ status: 200, text: OK_BODY, headers: {} }))
    await expect(client.get({ url: NORMAL_PATH })).resolves.toEqual({ ok: true })
  })

  it('错误壳（HTTP 200 + code != 20000）不要求签名，保留原业务码', async () => {
    const { client } = createAxiosClient(() => ({
      status: 200,
      text: JSON.stringify({ code: 40099, msg: 'response.40099', requestId: 'r1' }),
      headers: {},
    }))
    const error = (await client
      .get({ url: WHITELISTED_PATH })
      .catch((e: unknown) => e)) as BusinessRequestError
    expect(error.code).toBe(40099)
    expect(error.kind).not.toBe('response-signature')
  })

  it('白名单路径禁用客户端 HTTP 缓存（_cache=false，缓存会重放旧 nonce/旧签名）；普通路径保留 _cache', async () => {
    const seen: Array<{ url: string | undefined; cache: unknown }> = []
    const client = createBusinessAxiosClient({
      profile: 'test',
      session: createFakeSession(),
      signer: createV2Signer(),
      responseSign: createVerifier(),
      effects: createEffects(),
      originalConfig: {
        baseURL: 'http://api.test',
        adapter: async (config) => {
          const url = config.url
          seen.push({ url, cache: (config as unknown as { _cache?: unknown })._cache })
          return {
            data: OK_BODY,
            status: 200,
            statusText: 'OK',
            headers:
              url === WHITELISTED_PATH
                ? { 'x-response-sign': signResponse({ bodyText: OK_BODY }) }
                : {},
            config,
          }
        },
      },
    })
    await expect(client.get({ url: WHITELISTED_PATH, _cache: true } as never)).resolves.toEqual({
      ok: true,
    })
    await expect(client.get({ url: NORMAL_PATH, _cache: true } as never)).resolves.toEqual({
      ok: true,
    })
    expect(seen[0]?.cache).toBe(false)
    expect(seen[1]?.cache).toBe(true)
  })
})
