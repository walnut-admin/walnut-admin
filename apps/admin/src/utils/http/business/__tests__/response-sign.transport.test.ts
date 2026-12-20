import type { BusinessRequestError } from '@walnut/request/errors'
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { isBusinessRequestError } from '@walnut/request/errors'
import { describe, expect, it, vi } from 'vitest'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'
import { createAdminResponseSign } from '../response-sign'

/**
 * admin 响应签名 **transport 接线**（Round7 task-54）：真实 `createBusinessAxiosClient` + axios
 * 原始响应文本捕获 + `readSentResponseSignContext` + 真实 `createAdminResponseSign`（注入凭据 /
 * 时钟）。此前 admin 只有端口级 5 条用例（缺头 / 篡改 / 合法 / 非白名单 / 无凭据），
 * 没有一条走完整 axios 链路 —— 错 nonce / 错 status / kid / epoch / 错误壳 / 加密响应先后顺序
 * 都只有共享 verifier 单测，端接线是否传对字段无人验证。
 *
 * 隔离：自定义 axios adapter，无网络 / 无真实后端 / 无 store（凭据注入）。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const NOW = EPOCH * 12 * 60 * 60 * 1000 + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const WHITELIST_PATH = '/security/sensitive/check'
const PLAIN_PATH = '/system/user/list'
const OK_BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'

function kidOf(epoch: number): string {
  return `e${epoch}`
}

function signResponse(
  bodyText: string,
  options: { nonce?: string; status?: number; epoch?: number } = {},
): string {
  const nonce = options.nonce ?? NONCE
  const status = options.status ?? 200
  const epoch = options.epoch ?? EPOCH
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
  return `v2.${kidOf(epoch)}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
}

/** v2 dual-factor 请求头：响应验签上下文（requestNonce / requestKid / requestSignV2）全部来自它。 */
function sentV2Headers(epoch = EPOCH): Record<string, string> {
  return {
    'X-Sign-Version': '2',
    'X-Sign': `v2.${kidOf(epoch)}.${'a'.repeat(64)}`,
    'X-Nonce': NONCE,
    'X-Timestamp': String(NOW),
  }
}

/** v3 会话 key 请求头：响应仍 HMAC v2（`v2.<e-epoch>.<hmac>`），期望 kid 由 X-Timestamp 推导。 */
function sentV3Headers(timestamp = NOW): Record<string, string> {
  return {
    'X-Sign-Version': '3',
    'X-Sign': `v3.sk1-${'A'.repeat(16)}.${'a'.repeat(86)}`,
    'X-Nonce': NONCE,
    'X-Timestamp': String(timestamp),
  }
}

const CREDS = { sessionKey: SESSION_KEY, aesKey: AES_KEY }

interface AdapterResult {
  status?: number
  /** 真实 axios adapter 交出的是未解析字符串（transformResponse 之前）；对象用于模拟无 rawBody。 */
  data: string | Record<string, unknown>
  headers?: Record<string, string>
}

function createAdminClient(handler: (call: number) => AdapterResult) {
  const calls: InternalAxiosRequestConfig[] = []
  const notify = vi.fn()
  const afterSuccess = vi.fn((data: unknown) => data)
  const adapter: AxiosAdapter = async (config) => {
    calls.push(config)
    const result = handler(calls.length)
    return {
      data: result.data,
      status: result.status ?? 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json', ...(result.headers ?? {}) },
      config,
    } as AxiosResponse
  }
  const client = createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { baseURL: '', adapter },
    transforms: { afterSuccess },
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    effects: { notify },
    responseSign: createAdminResponseSign({ getCredentials: () => CREDS, now: () => NOW }),
  })
  return { client, calls, notify, afterSuccess }
}

async function rejection(promise: Promise<unknown>): Promise<BusinessRequestError> {
  try {
    await promise
  } catch (error) {
    expect(isBusinessRequestError(error), `应抛 BusinessRequestError，实际：${String(error)}`).toBe(
      true,
    )
    return error as BusinessRequestError
  }
  throw new Error('expected promise to reject')
}

function okResponse(signHeader?: string, body = OK_BODY): AdapterResult {
  return {
    data: body,
    headers: signHeader === undefined ? {} : { 'x-response-sign': signHeader },
  }
}

describe('admin 响应签名 transport：白名单 v2 成功响应', () => {
  it('合法签名 → 验签通过 → 才调用 afterSuccess（解密）→ 返回解包 data', async () => {
    const { client, calls, notify, afterSuccess } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY)),
    )

    await expect(client.get({ url: WHITELIST_PATH, headers: sentV2Headers() })).resolves.toEqual({
      ok: true,
    })

    expect(calls).toHaveLength(1)
    expect(afterSuccess).toHaveBeenCalledTimes(1)
    expect(notify).not.toHaveBeenCalled()
  })

  it('缺头 → 40099 kind=response-signature；不调用 afterSuccess（不解密） / 不重放 / 不 refresh', async () => {
    const { client, calls, afterSuccess } = createAdminClient(() => okResponse())

    const error = await rejection(client.get({ url: WHITELIST_PATH, headers: sentV2Headers() }))

    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
    expect(calls).toHaveLength(1) // 不自动重试 / 不重签
    expect(afterSuccess).not.toHaveBeenCalled()
  })

  it('篡改 body → 40099；不重放、不解密', async () => {
    const tampered = OK_BODY.replace('"ok":true', '"ok":false')
    const { client, calls, afterSuccess } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY), tampered),
    )

    const error = await rejection(client.get({ url: WHITELIST_PATH, headers: sentV2Headers() }))

    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
    expect(calls).toHaveLength(1)
    expect(afterSuccess).not.toHaveBeenCalled()
  })

  it('错 nonce（重放到另一请求）→ 40099（transport 必须把本次 X-Nonce 传给 verifier）', async () => {
    const { client } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY, { nonce: 'f'.repeat(32) })),
    )
    await expect(
      rejection(client.get({ url: WHITELIST_PATH, headers: sentV2Headers() })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('错 status（签名按 201 签、实际 200）→ 40099', async () => {
    const { client } = createAdminClient(() => okResponse(signResponse(OK_BODY, { status: 201 })))
    await expect(
      rejection(client.get({ url: WHITELIST_PATH, headers: sentV2Headers() })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('kid 与本次请求不一致 → 40099（kid-mismatch）', async () => {
    const otherEpoch = EPOCH + 2
    const { client } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY, { epoch: otherEpoch })),
    )
    await expect(
      rejection(client.get({ url: WHITELIST_PATH, headers: sentV2Headers() })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('kid 合法但 epoch 超出窗口（±1）→ 40099（epoch-out-of-window）', async () => {
    const staleEpoch = EPOCH + 5
    const { client } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY, { epoch: staleEpoch })),
    )
    const error = await rejection(
      client.get({ url: WHITELIST_PATH, headers: sentV2Headers(staleEpoch) }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('畸形信封（非 v2.<kid>.<64hex>）→ 40099（malformed）', async () => {
    const { client } = createAdminClient(() => okResponse('v2.deadbeef'))
    await expect(
      rejection(client.get({ url: WHITELIST_PATH, headers: sentV2Headers() })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('transport 未交 rawBody（adapter 直接给对象）→ 40099（raw-body-missing，不拿 re-serialize 文本凑数）', async () => {
    const { client } = createAdminClient(() => ({
      data: JSON.parse(OK_BODY) as Record<string, unknown>,
      headers: { 'x-response-sign': signResponse(OK_BODY) },
    }))
    const error = await rejection(client.get({ url: WHITELIST_PATH, headers: sentV2Headers() }))
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })
})

describe('admin 响应签名 transport：错误壳 / 非白名单 / 带头即验', () => {
  it('错误壳（HTTP 200 + code != 20000、无签名头）→ 保留原业务码，不误报 response-signature', async () => {
    const errorBody = JSON.stringify({ code: 40105, msg: 'response.40105', data: null })
    const { client, afterSuccess } = createAdminClient(() => ({ data: errorBody }))

    const error = await rejection(client.get({ url: WHITELIST_PATH, headers: sentV2Headers() }))

    expect(error).toMatchObject({ code: 40105 })
    expect(error.kind).not.toBe('response-signature')
    expect(afterSuccess).not.toHaveBeenCalled()
  })

  it('非白名单端点缺头 → 正常成功（不要求签）', async () => {
    const { client, calls } = createAdminClient(() => ({ data: OK_BODY }))
    await expect(client.get({ url: PLAIN_PATH, headers: sentV2Headers() })).resolves.toEqual({
      ok: true,
    })
    expect(calls).toHaveLength(1)
  })

  it('非白名单端点带头但被篡改 → 仍 fail-closed 40099（防服务端扩展后被剥离）', async () => {
    const tampered = OK_BODY.replace('"ok":true', '"ok":false')
    const { client } = createAdminClient(() => ({
      data: tampered,
      headers: { 'x-response-sign': signResponse(OK_BODY) },
    }))
    const error = await rejection(client.get({ url: PLAIN_PATH, headers: sentV2Headers() }))
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('v1 请求（无 v2 上下文）：白名单端点缺头不要求（响应签只覆盖 v2 dual-factor）', async () => {
    const { client } = createAdminClient(() => ({ data: OK_BODY }))
    await expect(client.get({ url: WHITELIST_PATH })).resolves.toEqual({ ok: true })
  })
})

describe('admin 响应签名 transport：v3 会话 key 请求的响应仍 HMAC v2（second-batch P0）', () => {
  it('v3 请求 + 合法 v2 响应签（kid=e<epoch> 由 X-Timestamp 推导）→ verified', async () => {
    const { client, notify, afterSuccess } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY, { epoch: EPOCH })),
    )
    await expect(client.get({ url: WHITELIST_PATH, headers: sentV3Headers(NOW) })).resolves.toEqual(
      { ok: true },
    )
    expect(notify).not.toHaveBeenCalled()
    expect(afterSuccess).toHaveBeenCalledTimes(1)
  })

  it('v3 请求 + 白名单成功响应缺 X-Response-Sign → 40099 fail-closed（不再漏检）', async () => {
    const { client, calls, afterSuccess } = createAdminClient(() => okResponse())
    const error = await rejection(client.get({ url: WHITELIST_PATH, headers: sentV3Headers(NOW) }))
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
    expect(calls).toHaveLength(1)
    expect(afterSuccess).not.toHaveBeenCalled()
  })

  it('v3 请求 + 响应 kid 不是本次 X-Timestamp 的 e<epoch> → 40099（kid-mismatch，不跳过）', async () => {
    const { client } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY, { epoch: EPOCH + 1 })),
    )
    await expect(
      rejection(client.get({ url: WHITELIST_PATH, headers: sentV3Headers(NOW) })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('v3 请求 + 篡改 body / 错 nonce → 40099（带头始终验签）', async () => {
    const tampered = OK_BODY.replace('"ok":true', '"ok":false')
    const first = createAdminClient(() => okResponse(signResponse(OK_BODY), tampered))
    await expect(
      rejection(first.client.get({ url: WHITELIST_PATH, headers: sentV3Headers(NOW) })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })

    const second = createAdminClient(() =>
      okResponse(signResponse(OK_BODY, { nonce: 'f'.repeat(32) })),
    )
    await expect(
      rejection(second.client.get({ url: WHITELIST_PATH, headers: sentV3Headers(NOW) })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('v3 请求 + 非白名单端点缺头 → 不要求；带头被篡改仍 40099', async () => {
    const { client } = createAdminClient(() => ({ data: OK_BODY }))
    await expect(client.get({ url: PLAIN_PATH, headers: sentV3Headers(NOW) })).resolves.toEqual({
      ok: true,
    })

    const tampered = OK_BODY.replace('"ok":true', '"ok":false')
    const second = createAdminClient(() => ({
      data: tampered,
      headers: { 'x-response-sign': signResponse(OK_BODY) },
    }))
    await expect(
      rejection(second.client.get({ url: PLAIN_PATH, headers: sentV3Headers(NOW) })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
  })
})
