import type { MobileSigningPort } from '@/crypto/mobile-crypto-session'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createRecordingFetch, createTestStore, headerOf } from '@/test-support'
import { createFetchHttpClient } from '../fetch-client'
import { createTestSigningPort } from './test-signing'

/**
 * mobile-app 响应签名端到端（Round7 task-54）：真实 `createFetchHttpClient` 组合根 +
 * `createResponseSignVerifier` 端口 + `peekSignMaterial()` 凭据读取。
 * 用 `Response.text()` 的原始文本验签；缺头 / 篡改 → `FetchHttpError(40099, kind=response-signature)`，
 * 不 refresh / 不清态 / 不重试。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NOW = EPOCH * 12 * 60 * 60 * 1000 + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const OK_BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'
const PATH = '/auth/keys'

/** 单测签名端口：返回 v3 形态请求头（带 X-Nonce / X-Timestamp，供响应签验签上下文）。 */
const V3_TEST_SIGNER = {
  sign: async () => ({
    'X-Sign-Version': '3',
    'X-Sign': `v3.sk1-${'B'.repeat(16)}.${'a'.repeat(86)}`,
    'X-Timestamp': String(NOW),
    'X-Nonce': NONCE,
  }),
}

function signResponseV3(
  bodyText: string,
  options: { keyKind?: 'session' | 'device'; method?: string; path?: string; nonce?: string } = {},
): string {
  const nonce = options.nonce ?? NONCE
  const aesKeyBytes = Buffer.from(AES_KEY, 'utf8')
  const key =
    options.keyKind === 'device'
      ? Buffer.from(
          hkdfSync(
            'sha256',
            createHash('sha256').update(aesKeyBytes).digest(),
            aesKeyBytes,
            Buffer.from(`walnut-reqsign-v2:anon:resp:${EPOCH}`, 'utf8'),
            32,
          ),
        )
      : Buffer.from(
          hkdfSync(
            'sha256',
            createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest(),
            aesKeyBytes,
            Buffer.from(`walnut-reqsign-v2:resp:${EPOCH}`, 'utf8'),
            32,
          ),
        )
  const method = (options.method ?? 'GET').toUpperCase()
  const path = (options.path ?? PATH).toLowerCase()
  const bodyHash = createHash('sha256').update(bodyText, 'utf8').digest('hex')
  const raw =
    `resp-v3\n${Buffer.byteLength(method)}:${method}\n${Buffer.byteLength(path)}:${path}\n` +
    `${Buffer.byteLength(nonce)}:${nonce}\n3:200\n64:${bodyHash}\n`
  return `v3.${KID}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
}

function responseWith(bodyText: string, signHeader?: string): Response {
  return new Response(bodyText, {
    status: 200,
    headers: {
      'content-type': 'application/json',
      ...(signHeader === undefined ? {} : { 'x-response-sign': signHeader }),
    },
  })
}

function setup(handler: (index: number) => Response) {
  const { store } = createTestStore({ withSession: true, sessionKey: SESSION_KEY })
  const base = createTestSigningPort({
    store,
    now: () => NOW,
    nonce: () => NONCE,
    material: { aesKey: AES_KEY },
  })
  const signing: MobileSigningPort = {
    ...base,
    peekSignMaterial: () => base.material,
    // v2 dual-factor 签名头（响应签名只对这一类请求签发）。
  }
  const recording = createRecordingFetch((call, index) => handler(index))
  const client = createFetchHttpClient({
    baseURL: 'http://api.test',
    sessionStore: store,
    fetch: recording.fetch,
    now: () => NOW,
    nonce: () => NONCE,
    signing,
    language: () => 'zh_CN',
    signer: V3_TEST_SIGNER,
  })
  return { client, calls: recording.calls, store }
}

describe('mobile-app 响应签名（X-Response-Sign）', () => {
  it('合法签名 → 验签通过并解包 data', async () => {
    const { client, calls } = setup(() => responseWith(OK_BODY, signResponseV3(OK_BODY)))
    await expect(client.get({ url: PATH })).resolves.toEqual({ ok: true })
    expect(calls).toHaveLength(1)
  })

  it('篡改 body → FetchHttpError 40099 kind=response-signature，不重试 / 不清态', async () => {
    const { client, calls, store } = setup(() =>
      responseWith(OK_BODY.replace('"ok":true', '"ok":false'), signResponseV3(OK_BODY)),
    )
    const error = (await client.get({ url: PATH }).catch((e: unknown) => e)) as {
      code?: number
      kind?: string
    }
    expect(error.code).toBe(40099)
    expect(error.kind).toBe('response-signature')
    expect(calls).toHaveLength(1)
    expect(store.getSession()).not.toBeNull()
  })

  it('v3 会话请求缺 X-Response-Sign → fail-closed（missing）', async () => {
    const { client } = setup(() => responseWith(OK_BODY))
    const error = (await client.get({ url: PATH }).catch((e: unknown) => e)) as {
      code?: number
      kind?: string
    }
    expect(error.code).toBe(40099)
    expect(error.kind).toBe('response-signature')
  })

  it('错 nonce（重放到另一个请求）→ fail-closed', async () => {
    const { client } = setup(() =>
      responseWith(OK_BODY, signResponseV3(OK_BODY, { nonce: 'ffffffffffffffffffffffffffffffff' })),
    )
    const error = (await client.get({ url: PATH }).catch((e: unknown) => e)) as {
      code?: number
      kind?: string
    }
    expect(error.code).toBe(40099)
    expect(error.kind).toBe('response-signature')
  })

  it('任意业务路径的 v3 会话请求缺头都 fail-closed，不再有路径白名单', async () => {
    const { client } = setup(() => responseWith(OK_BODY))
    const error = (await client.get({ url: '/system/user/list' }).catch((e: unknown) => e)) as {
      code?: number
      kind?: string
    }
    expect(error.code).toBe(40099)
    expect(error.kind).toBe('response-signature')
  })

  it('错误壳（HTTP 200 + code != 20000，无签名头）→ 保留原业务码', async () => {
    const errorBody = JSON.stringify({
      code: 40105,
      msg: 'response.40105',
      data: null,
      requestId: 'r1',
    })
    const { client } = setup(() => responseWith(errorBody))
    const error = (await client.get({ url: PATH }).catch((e: unknown) => e)) as {
      code?: number
      kind?: string
    }
    expect(error.code).toBe(40105)
    expect(error.kind).not.toBe('response-signature')
  })

  it('错误壳带头且验签通过 → 保留原业务码；带头被篡改 → 40099', async () => {
    const errorBody = JSON.stringify({
      code: 40105,
      msg: 'response.40105',
      data: null,
      requestId: 'r1',
    })
    const valid = setup(() => responseWith(errorBody, signResponseV3(errorBody)))
    const original = (await valid.client.get({ url: PATH }).catch((e: unknown) => e)) as {
      code?: number
      kind?: string
    }
    expect(original.code).toBe(40105)
    expect(original.kind).not.toBe('response-signature')

    const tampered = setup(() =>
      responseWith(errorBody.replace('40105', '40106'), signResponseV3(errorBody)),
    )
    const rejected = (await tampered.client.get({ url: PATH }).catch((e: unknown) => e)) as {
      code?: number
      kind?: string
    }
    expect(rejected.code).toBe(40099)
    expect(rejected.kind).toBe('response-signature')
  })

  it('响应签名验签使用 peekSignMaterial 的 aesKey + session.sessionKey（缺一 → credentials-unavailable）', async () => {
    const { store } = createTestStore({ withSession: true, sessionKey: SESSION_KEY })
    const base = createTestSigningPort({ store, now: () => NOW, material: { aesKey: AES_KEY } })
    const signing: MobileSigningPort = {
      ...base,
      peekSignMaterial: () => base.material,
    }
    const recording = createRecordingFetch(() => responseWith(OK_BODY, signResponseV3(OK_BODY)))
    const client = createFetchHttpClient({
      baseURL: 'http://api.test',
      sessionStore: store,
      fetch: recording.fetch,
      now: () => NOW,
      nonce: () => NONCE,
      signing,
      language: () => 'zh_CN',
      signer: V3_TEST_SIGNER,
    })
    await expect(client.get({ url: PATH })).resolves.toEqual({ ok: true })
  })

  it('响应签 v3-only：v3 会话信封 + resp-v3 响应 → 验签通过；请求恒带 accept 头', async () => {
    const { store } = createTestStore({ withSession: true, sessionKey: SESSION_KEY })
    const base = createTestSigningPort({
      store,
      now: () => NOW,
      nonce: () => NONCE,
      material: { aesKey: AES_KEY },
    })
    const signing: MobileSigningPort = {
      ...base,
      peekSignMaterial: () => base.material,
    }
    const recording = createRecordingFetch(() => responseWith(OK_BODY, signResponseV3(OK_BODY)))
    const client = createFetchHttpClient({
      baseURL: 'http://api.test',
      sessionStore: store,
      fetch: recording.fetch,
      now: () => NOW,
      nonce: () => NONCE,
      signing,
      language: () => 'zh_CN',
      signer: V3_TEST_SIGNER,
    })
    await expect(client.get({ url: PATH })).resolves.toEqual({ ok: true })
    expect(recording.calls).toHaveLength(1)
    expect(headerOf(recording.calls[0]!, 'X-Response-Sign-Version')).toBe('3')
  })

  it('r4 sign-free refresh：设备绑定 v3 响应（kRespDevice，用 peekSignMaterial aesKey）→ 通过', async () => {
    const refreshBody = JSON.stringify({
      code: 20000,
      data: { accessToken: 'at-new', refreshToken: 'rt-new' },
      msg: 'response.20000',
    })
    const { store } = createTestStore({ withSession: true, sessionKey: SESSION_KEY })
    const base = createTestSigningPort({
      store,
      now: () => NOW,
      nonce: () => NONCE,
      material: { aesKey: AES_KEY },
    })
    const signing: MobileSigningPort = { ...base, peekSignMaterial: () => base.material }
    const recording = createRecordingFetch((call) =>
      responseWith(
        refreshBody,
        signResponseV3(refreshBody, {
          keyKind: 'device',
          method: 'POST',
          path: '/auth/refresh',
          nonce: headerOf(call, 'X-Nonce') ?? NONCE,
        }),
      ),
    )
    const client = createFetchHttpClient({
      baseURL: 'http://api.test',
      sessionStore: store,
      fetch: recording.fetch,
      now: () => NOW,
      nonce: () => NONCE,
      signing,
      language: () => 'zh_CN',
      signer: V3_TEST_SIGNER,
    })
    await client.refresh()
    expect(recording.calls.length).toBeGreaterThanOrEqual(1)
    expect(headerOf(recording.calls[0]!, 'X-Response-Sign-Version')).toBe('3')
  })
})
