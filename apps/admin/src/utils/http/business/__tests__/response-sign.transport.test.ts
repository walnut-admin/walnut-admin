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
 * admin 响应签名 **transport 接线**（**v3-only**）：真实 `createBusinessAxiosClient` + axios
 * 原始响应文本捕获 + `readSentResponseSignContext` + 真实 `createAdminResponseSign`（注入凭据 / 时钟）。
 * v3 会话请求（`X-Sign: v3.sk1-…`）的响应签 `v3.<e-epoch>.<hmac>` 绑定 method + path + nonce +
 * status + 原始响应文本；v2 头 → malformed 40099；缺头 / 篡改 / 错 kid / epoch 窗 → 40099，
 * 不重试 / 不 refresh / 不解密（afterSuccess）。隔离：自定义 axios adapter，无网络 / 无真实后端 / 无 store。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const EPOCH_MS = 12 * 60 * 60 * 1000
const NOW = EPOCH * EPOCH_MS + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const SIGNED_PATH = '/security/sensitive/check'
const PLAIN_PATH = '/system/user/list'
const OK_BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'
const CREDS = { sessionKey: SESSION_KEY, aesKey: AES_KEY }

function signResponse(
  bodyText: string,
  options: {
    nonce?: string
    status?: number
    epoch?: number
    method?: string
    path?: string
    keyKind?: 'session' | 'device'
  } = {},
): string {
  const nonce = options.nonce ?? NONCE
  const status = options.status ?? 200
  const epoch = options.epoch ?? EPOCH
  const aesKeyBytes = Buffer.from(AES_KEY, 'utf8')
  const key =
    options.keyKind === 'device'
      ? Buffer.from(
          hkdfSync(
            'sha256',
            createHash('sha256').update(aesKeyBytes).digest(),
            aesKeyBytes,
            Buffer.from(`walnut-reqsign-v2:anon:resp:${epoch}`, 'utf8'),
            32,
          ),
        )
      : Buffer.from(
          hkdfSync(
            'sha256',
            createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest(),
            aesKeyBytes,
            Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
            32,
          ),
        )
  const method = (options.method ?? 'GET').toUpperCase()
  const path = (options.path ?? SIGNED_PATH).toLowerCase()
  const bodyHash = createHash('sha256').update(bodyText, 'utf8').digest('hex')
  const raw =
    `resp-v3\n${Buffer.byteLength(method)}:${method}\n${Buffer.byteLength(path)}:${path}\n` +
    `${Buffer.byteLength(nonce)}:${nonce}\n${Buffer.byteLength(String(status))}:${status}\n` +
    `64:${bodyHash}\n`
  return `v3.e${epoch}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
}

/** v3 会话 key 请求头（`sk1-`）：响应 kid 由 X-Timestamp 推导 `e<epoch>`。 */
function sentV3Headers(timestamp = NOW): Record<string, string> {
  return {
    'X-Sign-Version': '3',
    'X-Sign': `v3.sk1-${'A'.repeat(16)}.${'a'.repeat(86)}`,
    'X-Nonce': NONCE,
    'X-Timestamp': String(timestamp),
  }
}

/** v3-pre 请求头（`pk1-`）：不算 v3 会话请求 → 设备层缺头不 fail-closed。 */
function sentV3PreHeaders(timestamp = NOW): Record<string, string> {
  return {
    'X-Sign-Version': '3',
    'X-Sign': `v3.pk1-${'B'.repeat(16)}.${'b'.repeat(86)}`,
    'X-Nonce': NONCE,
    'X-Timestamp': String(timestamp),
  }
}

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

describe('admin 响应签名 transport：v3 会话成功响应', () => {
  it('合法 v3 签名 → 验签通过 → 才调用 afterSuccess（解密）→ 返回解包 data', async () => {
    const { client, calls, notify, afterSuccess } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY)),
    )

    await expect(client.get({ url: SIGNED_PATH, headers: sentV3Headers() })).resolves.toEqual({
      ok: true,
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.headers['X-Response-Sign-Version']).toBe('3')
    expect(afterSuccess).toHaveBeenCalledTimes(1)
    expect(notify).not.toHaveBeenCalled()
  })

  it('缺头 → 40099 kind=response-signature；不调用 afterSuccess（不解密） / 不重放 / 不 refresh', async () => {
    const { client, calls, afterSuccess } = createAdminClient(() => okResponse())

    const error = await rejection(client.get({ url: SIGNED_PATH, headers: sentV3Headers() }))

    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
    expect(calls).toHaveLength(1) // 不自动重试 / 不重签
    expect(afterSuccess).not.toHaveBeenCalled()
  })

  it('篡改 body → 40099；不重放、不解密', async () => {
    const tampered = OK_BODY.replace('"ok":true', '"ok":false')
    const { client, calls, afterSuccess } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY), tampered),
    )

    const error = await rejection(client.get({ url: SIGNED_PATH, headers: sentV3Headers() }))

    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
    expect(calls).toHaveLength(1)
    expect(afterSuccess).not.toHaveBeenCalled()
  })

  it('错 nonce（重放到另一请求）→ 40099（transport 必须把本次 X-Nonce 传给 verifier）', async () => {
    const { client } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY, { nonce: 'f'.repeat(32) })),
    )
    await expect(
      rejection(client.get({ url: SIGNED_PATH, headers: sentV3Headers() })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('错 status（签名按 201 签、实际 200）→ 40099', async () => {
    const { client } = createAdminClient(() => okResponse(signResponse(OK_BODY, { status: 201 })))
    await expect(
      rejection(client.get({ url: SIGNED_PATH, headers: sentV3Headers() })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('响应 kid 与本次 X-Timestamp 推导的 e<epoch> 不一致 → 40099（kid-mismatch）', async () => {
    const { client } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY, { epoch: EPOCH + 1 })),
    )
    await expect(
      rejection(client.get({ url: SIGNED_PATH, headers: sentV3Headers() })),
    ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('epoch 超出窗口（±1）→ 40099（epoch-out-of-window）', async () => {
    const staleEpoch = EPOCH + 5
    const staleTimestamp = staleEpoch * EPOCH_MS + 60_000
    const { client } = createAdminClient(() =>
      okResponse(signResponse(OK_BODY, { epoch: staleEpoch })),
    )
    const error = await rejection(
      client.get({ url: SIGNED_PATH, headers: sentV3Headers(staleTimestamp) }),
    )
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('v2 信封 / 畸形信封 → 40099（malformed；v2 已删除，不再接受降级）', async () => {
    for (const header of [`v2.e${EPOCH}.${'a'.repeat(64)}`, 'v2.deadbeef', 'v3.e20452.dead']) {
      const { client } = createAdminClient(() => okResponse(header))
      await expect(
        rejection(client.get({ url: SIGNED_PATH, headers: sentV3Headers() })),
      ).resolves.toMatchObject({ code: 40099, kind: 'response-signature' })
    }
  })

  it('transport 未交 rawBody（adapter 直接给对象）→ 40099（raw-body-missing，不拿 re-serialize 文本凑数）', async () => {
    const { client } = createAdminClient(() => ({
      data: JSON.parse(OK_BODY) as Record<string, unknown>,
      headers: { 'x-response-sign': signResponse(OK_BODY) },
    }))
    const error = await rejection(client.get({ url: SIGNED_PATH, headers: sentV3Headers() }))
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })
})

describe('admin 响应签名 transport：错误壳 / 任意路径 / 带头即验 / 非会话请求', () => {
  it('错误壳（HTTP 200 + code != 20000、无签名头）→ 保留原业务码，不误报 response-signature', async () => {
    const errorBody = JSON.stringify({ code: 40105, msg: 'response.40105', data: null })
    const { client, afterSuccess } = createAdminClient(() => ({ data: errorBody }))

    const error = await rejection(client.get({ url: SIGNED_PATH, headers: sentV3Headers() }))

    expect(error).toMatchObject({ code: 40105 })
    expect(error.kind).not.toBe('response-signature')
    expect(afterSuccess).not.toHaveBeenCalled()
  })

  it('任意业务路径的 v3 会话请求缺头 → fail-closed 40099', async () => {
    const { client, calls, afterSuccess } = createAdminClient(() => ({ data: OK_BODY }))
    const error = await rejection(client.get({ url: PLAIN_PATH, headers: sentV3Headers() }))
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
    expect(afterSuccess).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
  })

  it('普通业务端点带头但被篡改 → 仍 fail-closed 40099', async () => {
    const tampered = OK_BODY.replace('"ok":true', '"ok":false')
    const { client } = createAdminClient(() => ({
      data: tampered,
      headers: { 'x-response-sign': signResponse(OK_BODY, { path: PLAIN_PATH }) },
    }))
    const error = await rejection(client.get({ url: PLAIN_PATH, headers: sentV3Headers() }))
    expect(error).toMatchObject({ code: 40099, kind: 'response-signature' })
  })

  it('未签名请求 / v3-pre 设备层请求：缺头不要求（成功响应签覆盖 v3 会话）', async () => {
    const unsigned = createAdminClient(() => ({ data: OK_BODY }))
    await expect(unsigned.client.get({ url: SIGNED_PATH })).resolves.toEqual({ ok: true })
    const pre = createAdminClient(() => ({ data: OK_BODY }))
    await expect(
      pre.client.get({ url: SIGNED_PATH, headers: sentV3PreHeaders() }),
    ).resolves.toEqual({ ok: true })
  })
})
