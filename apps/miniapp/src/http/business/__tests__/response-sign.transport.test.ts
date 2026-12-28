import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { SecurityRoutes } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearAuthSession, setAuthSession } from '@/api/auth-token'
import {
  configureMiniAppSignHandshake,
  ensureSigningCredentials,
  getCachedSigningCredentials,
  resetMiniAppSignHandshakeForTests,
} from '@/api/sign-handshake'
import { miniappAxiosConfig } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'

/**
 * miniapp 响应签名 **transport 接线**（**v3-only**）：真实 axios 拦截器组合根 + 真实握手缓存
 * 的 `aesKey` + 真实 auth session 的 `sessionKey` + 真实 `createMiniAppResponseSign`。
 * 请求是 v3 会话签名（`X-Sign-Version: 3` + `v3.sk1-…`）→ 响应签 `v3.<e-epoch>.<hmac>`，绑定
 * METHOD + 归一化 path + nonce + status + 原始响应文本；v2 头 / 缺头 / 篡改 → 40099。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'
const NONCE = '0123456789abcdef0123456789abcdef'
const V3_PATH = '/auth/keys'
const PLAIN_PATH = '/system/user/list'
const OK_BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'

/** `createMiniAppResponseSign` 运行期用真实 `Date.now()` → 按当前真实时钟所在的 epoch 签。 */
function liveEpoch(): number {
  return Math.floor(Date.now() / (12 * 60 * 60 * 1000))
}

function signLive(
  bodyText: string,
  options: {
    nonce?: string
    status?: number
    epoch?: number
    method?: string
    path?: string
  } = {},
): { header: string; epoch: number } {
  const epoch = options.epoch ?? liveEpoch()
  const nonce = options.nonce ?? NONCE
  const status = options.status ?? 200
  const method = (options.method ?? 'GET').toUpperCase()
  const path = (options.path ?? V3_PATH).toLowerCase()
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
  const bodyHash = createHash('sha256').update(bodyText, 'utf8').digest('hex')
  const raw =
    `resp-v3\n${Buffer.byteLength(method, 'utf8')}:${method}\n` +
    `${Buffer.byteLength(path, 'utf8')}:${path}\n` +
    `${Buffer.byteLength(nonce, 'utf8')}:${nonce}\n` +
    `${Buffer.byteLength(String(status), 'utf8')}:${status}\n64:${bodyHash}\n`
  return {
    header: `v3.e${epoch}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`,
    epoch,
  }
}

function sentLiveHeaders(timestamp = Date.now()): Record<string, string> {
  return {
    'X-Sign-Version': '3',
    'X-Sign': `v3.sk1-${'A'.repeat(16)}.${'a'.repeat(86)}`,
    'X-Nonce': NONCE,
    'X-Timestamp': String(timestamp),
    Authorization: 'Bearer at-current',
  }
}

type ResponseInterceptor = NonNullable<
  (typeof miniappAxiosConfig.transformers)['responseInterceptors']
>

function throughInterceptor(
  status: number,
  data: unknown,
  config: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const interceptor = miniappAxiosConfig.transformers.responseInterceptors
  if (!interceptor) throw new Error('response interceptor not configured')
  return interceptor({
    status,
    data,
    headers,
    config,
  } as unknown as Parameters<ResponseInterceptor>[0]) as Promise<unknown>
}

function configFor(path: string, timestamp = Date.now()): Record<string, unknown> {
  return {
    url: path,
    method: 'get',
    headers: sentLiveHeaders(timestamp),
    __walnutRawResponseBody: OK_BODY,
  }
}

async function seedHandshake(): Promise<void> {
  configureMiniAppSignHandshake({
    post: async (config) => {
      if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
        return {
          challengeId: 'challenge-1',
          challenge: 'Y2hhbGxlbmdl',
          expiresAt: Date.now() + 60_000,
        }
      }
      if (config.url === SecurityRoutes.SIGN_INITIAL) return true
      if (config.url === SecurityRoutes.SIGN_AES_KEY) {
        return { aesKey: 'ZW5jcnlwdGVkLWFlcw==', hkdfInfo: 'walnut-reqsign-v2' }
      }
      throw new Error(`unexpected handshake url: ${config.url}`)
    },
    devicePort: {
      ensure: async () => ({
        publicKeyPem: '-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----',
        decryptChallenge: async () => 'nonce-from-challenge',
        decryptResponseField: async () => AES_KEY,
      }),
    },
  })
  await ensureSigningCredentials()
  expect(getCachedSigningCredentials()?.aesKey).toBe(AES_KEY)
}

beforeEach(async () => {
  resetMiniAppSignHandshakeForTests()
  clearAuthSession()
  setAuthSession({ accessToken: 'at-current', sessionKey: SESSION_KEY, userName: 'me' })
  await seedHandshake()
})

afterEach(() => {
  resetMiniAppSignHandshakeForTests()
  clearAuthSession()
})

async function rejection(promise: Promise<unknown>): Promise<MiniAppHttpError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(MiniAppHttpError)
    return error as MiniAppHttpError
  }
  throw new Error('expected promise to reject')
}

describe('miniapp 响应签名 transport：v3 会话成功响应', () => {
  it('合法 v3 签名（live epoch）→ 验签通过并返回解包 data', async () => {
    const timestamp = Date.now()
    const { header } = signLive(OK_BODY, { epoch: liveEpoch() })
    await expect(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(V3_PATH, timestamp), {
        'x-response-sign': header,
      }),
    ).resolves.toEqual({ ok: true })
  })

  it('缺头 → 40099 kind=response-signature（fail-closed，不重放）', async () => {
    const error = await rejection(throughInterceptor(200, JSON.parse(OK_BODY), configFor(V3_PATH)))
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('篡改 body（rawBody 与签名原文不一致）→ 40099', async () => {
    const { header } = signLive(OK_BODY)
    const config = {
      ...configFor(V3_PATH),
      __walnutRawResponseBody: OK_BODY.replace('"ok":true', '"ok":false'),
    }
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), config, { 'x-response-sign': header }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('换路径（v3 绑定 METHOD + path）→ 40099', async () => {
    const { header } = signLive(OK_BODY, { path: '/auth/sessions' })
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(V3_PATH), {
        'x-response-sign': header,
      }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('错 nonce（transport 传了本次 X-Nonce，签名用了旧 nonce）→ 40099', async () => {
    const { header } = signLive(OK_BODY, { nonce: 'f'.repeat(32) })
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(V3_PATH), {
        'x-response-sign': header,
      }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('错 status（按 201 签、实际 200）→ 40099', async () => {
    const { header } = signLive(OK_BODY, { status: 201 })
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(V3_PATH), {
        'x-response-sign': header,
      }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('v2 头 / 畸形信封 → 40099；缺 rawBody → 40099（缺省时不拿对象 re-serialize 凑数）', async () => {
    const v2 = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(V3_PATH), {
        'x-response-sign': `v2.e${liveEpoch()}.${'a'.repeat(64)}`,
      }),
    )
    expect(v2).toMatchObject({ code: 40099, kind: 'response-signature' })

    const malformed = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(V3_PATH), {
        'x-response-sign': 'v2.deadbeef',
      }),
    )
    expect(malformed).toMatchObject({ code: 40099, kind: 'response-signature' })

    const { header } = signLive(OK_BODY)
    const config = configFor(V3_PATH)
    delete config.__walnutRawResponseBody
    const missingRaw = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), config, { 'x-response-sign': header }),
    )
    expect(missingRaw).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('握手材料被清（credentials 缺失）→ v3 响应即便带头也 fail-closed 40099', async () => {
    const { header } = signLive(OK_BODY)
    // 模拟 onHide / 清内存：只清 aesKey，sessionKey 仍在 → getCredentials 返回 null。
    resetMiniAppSignHandshakeForTests()
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(V3_PATH), {
        'x-response-sign': header,
      }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
    // 任意业务路径的 v3 会话成功响应缺头同样 fail-closed。
    const missing = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(PLAIN_PATH)),
    )
    expect(missing).toMatchObject({ code: 40099, kind: 'response-signature' })
  })
})

describe('miniapp 响应签名 transport：错误壳 / 任意路径 / 非会话请求', () => {
  it('错误壳（HTTP 200 + code != 20000、无签名头）→ 保留原业务码，不误报 response-signature', async () => {
    const errorBody = JSON.stringify({ code: 40105, msg: 'response.40105', data: null })
    const config = { ...configFor(V3_PATH), __walnutRawResponseBody: errorBody }
    const error = await rejection(throughInterceptor(200, JSON.parse(errorBody), config))
    expect(error).toMatchObject({ code: 40105 })
    expect(error.kind).not.toBe('response-signature')
  })

  it('普通业务端点缺头 → fail-closed 40099（不再按路径白名单）', async () => {
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(PLAIN_PATH)),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('普通业务端点带头但被篡改 → 仍 fail-closed 40099', async () => {
    const { header } = signLive(OK_BODY, { path: PLAIN_PATH })
    const config = {
      ...configFor(PLAIN_PATH),
      __walnutRawResponseBody: OK_BODY.replace('"ok":true', '"ok":false'),
    }
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), config, { 'x-response-sign': header }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('未签名请求：成功响应缺头不要求（响应签覆盖 v3 会话签名请求）', async () => {
    const config = {
      url: V3_PATH,
      method: 'get',
      headers: {},
      __walnutRawResponseBody: OK_BODY,
    }
    await expect(throughInterceptor(200, JSON.parse(OK_BODY), config)).resolves.toEqual({
      ok: true,
    })
  })
})
