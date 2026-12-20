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
 * miniapp 响应签名 **transport 接线**（Round7 task-54）：真实 axios 拦截器组合根 + 真实握手缓存
 * 的 `aesKey` + 真实 auth session 的 `sessionKey` + 真实 `createMiniAppResponseSign`。
 *
 * 之前 miniapp 只有 `createMiniAppResponseSign` 的端口级 5 条单测；`layer.ts` 里
 * `installAxiosRawBodyCapture` / `readSentResponseSignContext` / `readHeaderValue(response.headers)`
 * 这条真实接线（错 nonce / 错 status / 篡改 / 错误壳 / 缺凭据 / 非白名单）没有端到端单测。
 * 这里用 fake 握手 transport 喂出已知 aesKey，再用真实 `miniappAxiosConfig` 响应拦截器验签。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'
const NONCE = '0123456789abcdef0123456789abcdef'
const WHITELIST_PATH = '/auth/keys'
const PLAIN_PATH = '/system/user/list'
const OK_BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'

/** `createMiniAppResponseSign` 运行期用真实 `Date.now()` → 按当前真实时钟所在的 epoch 签。 */
function liveEpoch(): number {
  return Math.floor(Date.now() / (12 * 60 * 60 * 1000))
}

function signLive(
  bodyText: string,
  options: { nonce?: string; status?: number; epoch?: number } = {},
): { header: string; epoch: number } {
  const epoch = options.epoch ?? liveEpoch()
  const nonce = options.nonce ?? NONCE
  const status = options.status ?? 200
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
    `resp-v2\n${Buffer.byteLength(nonce, 'utf8')}:${nonce}\n` +
    `${Buffer.byteLength(String(status), 'utf8')}:${status}\n64:${bodyHash}\n`
  return {
    header: `v2.e${epoch}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`,
    epoch,
  }
}

function sentLiveHeaders(epoch = liveEpoch()): Record<string, string> {
  return {
    'X-Sign-Version': '2',
    'X-Sign': `v2.e${epoch}.${'a'.repeat(64)}`,
    'X-Nonce': NONCE,
    'X-Timestamp': String(Date.now()),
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

function configFor(path: string, epoch = liveEpoch()): Record<string, unknown> {
  return {
    url: path,
    method: 'get',
    headers: sentLiveHeaders(epoch),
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

describe('miniapp 响应签名 transport：白名单 v2 成功响应', () => {
  it('合法签名（live epoch）→ 验签通过并返回解包 data', async () => {
    const { header, epoch } = signLive(OK_BODY)
    await expect(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(WHITELIST_PATH, epoch), {
        'x-response-sign': header,
      }),
    ).resolves.toEqual({ ok: true })
  })

  it('缺头 → 40099 kind=response-signature（fail-closed，不重放）', async () => {
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(WHITELIST_PATH)),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('篡改 body（rawBody 与签名原文不一致）→ 40099', async () => {
    const { header, epoch } = signLive(OK_BODY)
    const config = {
      ...configFor(WHITELIST_PATH, epoch),
      __walnutRawResponseBody: OK_BODY.replace('"ok":true', '"ok":false'),
    }
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), config, { 'x-response-sign': header }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('错 nonce（transport 传了本次 X-Nonce，签名用了旧 nonce）→ 40099', async () => {
    const { header, epoch } = signLive(OK_BODY, { nonce: 'f'.repeat(32) })
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(WHITELIST_PATH, epoch), {
        'x-response-sign': header,
      }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('错 status（按 201 签、实际 200）→ 40099', async () => {
    const { header, epoch } = signLive(OK_BODY, { status: 201 })
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(WHITELIST_PATH, epoch), {
        'x-response-sign': header,
      }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('kid 与请求不一致 → 40099；epoch 超窗 → 40099', async () => {
    const epoch = liveEpoch()
    const otherKid = signLive(OK_BODY, { epoch: epoch + 2 })
    const kidError = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(WHITELIST_PATH, epoch), {
        'x-response-sign': otherKid.header,
      }),
    )
    expect(kidError).toMatchObject({ code: 40099, kind: 'response-signature' })

    const stale = signLive(OK_BODY, { epoch: epoch + 5 })
    const staleConfig = configFor(WHITELIST_PATH, epoch + 5)
    const epochError = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), staleConfig, {
        'x-response-sign': stale.header,
      }),
    )
    expect(epochError).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('畸形信封 → 40099；缺 rawBody → 40099（缺省时不拿对象 re-serialize 凑数）', async () => {
    const malformed = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(WHITELIST_PATH), {
        'x-response-sign': 'v2.deadbeef',
      }),
    )
    expect(malformed).toMatchObject({ code: 40099, kind: 'response-signature' })

    const { header, epoch } = signLive(OK_BODY)
    const config = configFor(WHITELIST_PATH, epoch)
    delete config.__walnutRawResponseBody
    const missingRaw = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), config, { 'x-response-sign': header }),
    )
    expect(missingRaw).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('握手材料被清（credentials 缺失）→ 白名单 v2 响应即便带头也 fail-closed 40099', async () => {
    const { header, epoch } = signLive(OK_BODY)
    // 模拟 onHide / 清内存：只清 aesKey，sessionKey 仍在 → getCredentials 返回 null。
    resetMiniAppSignHandshakeForTests()
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(WHITELIST_PATH, epoch), {
        'x-response-sign': header,
      }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
    // 但非白名单端点缺头仍正常成功（不影响普通响应）。
    await expect(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(PLAIN_PATH)),
    ).resolves.toEqual({ ok: true })
  })
})

describe('miniapp 响应签名 transport：错误壳 / 非白名单', () => {
  it('错误壳（HTTP 200 + code != 20000、无签名头）→ 保留原业务码，不误报 response-signature', async () => {
    const errorBody = JSON.stringify({ code: 40105, msg: 'response.40105', data: null })
    const config = { ...configFor(WHITELIST_PATH), __walnutRawResponseBody: errorBody }
    const error = await rejection(throughInterceptor(200, JSON.parse(errorBody), config))
    expect(error).toMatchObject({ code: 40105 })
    expect(error.kind).not.toBe('response-signature')
  })

  it('非白名单端点缺头 → 正常成功', async () => {
    await expect(
      throughInterceptor(200, JSON.parse(OK_BODY), configFor(PLAIN_PATH)),
    ).resolves.toEqual({ ok: true })
  })

  it('非白名单端点带头但被篡改 → 仍 fail-closed 40099', async () => {
    const { header, epoch } = signLive(OK_BODY)
    const config = {
      ...configFor(PLAIN_PATH, epoch),
      __walnutRawResponseBody: OK_BODY.replace('"ok":true', '"ok":false'),
    }
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), config, { 'x-response-sign': header }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('v1 请求（无 v2 上下文）：白名单端点缺头不要求', async () => {
    const config = {
      url: WHITELIST_PATH,
      method: 'get',
      headers: {},
      __walnutRawResponseBody: OK_BODY,
    }
    await expect(throughInterceptor(200, JSON.parse(OK_BODY), config)).resolves.toEqual({
      ok: true,
    })
  })
})

describe('miniapp 响应签名 transport：v3 请求上下文仍验 v2 响应签', () => {
  function configForV3(path: string): Record<string, unknown> {
    return {
      url: path,
      method: 'get',
      headers: {
        'X-Sign-Version': '3',
        // v3 信封的 kid 是 sk1-…（不是响应 kid e<epoch>）；响应签仍是 v2 HMAC kResp。
        'X-Sign': `v3.sk1-aaaaaaaaaaaaaaaa.${'b'.repeat(86)}`,
        'X-Nonce': NONCE,
        'X-Timestamp': String(Date.now()),
        Authorization: 'Bearer at-current',
      },
      __walnutRawResponseBody: OK_BODY,
    }
  }

  it('v3 请求 + 合法 v2 响应签（nonce 取本次 X-Nonce）→ 验签通过', async () => {
    const { header } = signLive(OK_BODY)
    await expect(
      throughInterceptor(200, JSON.parse(OK_BODY), configForV3(WHITELIST_PATH), {
        'x-response-sign': header,
      }),
    ).resolves.toEqual({ ok: true })
  })

  it('v3 请求 + 白名单缺头 → 40099 fail-closed（不再因 requestSignV2=false 而放过）', async () => {
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configForV3(WHITELIST_PATH)),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('v3 请求 + 篡改 body → 40099', async () => {
    const { header } = signLive(OK_BODY)
    const config = {
      ...configForV3(WHITELIST_PATH),
      __walnutRawResponseBody: OK_BODY.replace('"ok":true', '"ok":false'),
    }
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), config, { 'x-response-sign': header }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('v3 请求 + 旧 nonce 签的响应 → 40099', async () => {
    const { header } = signLive(OK_BODY, { nonce: 'f'.repeat(32) })
    const error = await rejection(
      throughInterceptor(200, JSON.parse(OK_BODY), configForV3(WHITELIST_PATH), {
        'x-response-sign': header,
      }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })
})
