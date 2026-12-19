import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  AXIOS_RAW_RESPONSE_BODY_KEY,
  buildResponseSignRaw,
  createResponseSignVerifier,
  deriveResponseSignKey,
  installAxiosRawBodyCapture,
  parseResponseSignHeader,
  readAxiosRawBody,
  readHeaderValue,
  readSentResponseSignContext,
  responseSignEpoch,
  responseSignEpochForKid,
  sha256HexOfText,
  utf8ByteLength,
  verifyResponseSignature,
} from './response-sign'

/**
 * 高价值响应签名客户端纯函数（Round7 task-54）：
 * canonical / kResp 派生（与 server 独立 crypto 对拍）/ 验签成功 / 篡改 body / 错 nonce / 错 status /
 * 错 kid / epoch 窗 / 缺头 fail-closed / 普通端点不要求 / 原始文本捕获。
 */

const SESSION_KEY_BYTES = Buffer.from('response-sign-session-root-32bytes!!', 'utf8')
const SESSION_KEY = SESSION_KEY_BYTES.toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const NOW = EPOCH * 12 * 60 * 60 * 1000 + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const BODY_TEXT = '{"data":{"ok":true,"n":1},"code":20000,"msg":"response.20000","requestId":"r1"}'
const KID = `e${EPOCH}`

/** 测试侧独立实现（Node crypto）：模拟服务端签名，不 import 被测 helper。 */
function serverSign(input: {
  bodyText: string
  nonce: string
  status: number
  kid?: string
  epoch?: number
  aesKey?: string
  sessionKey?: string
}): string {
  const epoch = input.epoch ?? EPOCH
  const kid = input.kid ?? `e${epoch}`
  const sessionBytes = Buffer.from(input.sessionKey ?? SESSION_KEY, 'base64')
  const ikm = createHash('sha256').update(sessionBytes).digest()
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      Buffer.from(input.aesKey ?? AES_KEY, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
      32,
    ),
  )
  const bodyHash = createHash('sha256').update(input.bodyText, 'utf8').digest('hex')
  const raw =
    `resp-v2\n` +
    `${Buffer.byteLength(input.nonce, 'utf8')}:${input.nonce}\n` +
    `${Buffer.byteLength(String(input.status), 'utf8')}:${input.status}\n` +
    `${bodyHash.length}:${bodyHash}\n`
  const hmac = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
  return `v2.${kid}.${hmac}`
}

const CREDS = { sessionKey: SESSION_KEY, aesKey: AES_KEY }

describe('response-sign canonical / 派生', () => {
  it('raw 与 sign-v2 约定逐字节一致（长度前缀 + 尾随换行）', () => {
    const hash = sha256HexOfText(BODY_TEXT)
    const raw = buildResponseSignRaw({ requestNonce: NONCE, status: 200, bodySha256Hex: hash })
    expect(raw).toBe(`resp-v2\n32:${NONCE}\n3:200\n64:${hash}\n`)
  })

  it('长度前缀按 UTF-8 字节数（非字符数）', () => {
    expect(utf8ByteLength('é')).toBe(2)
    expect(utf8ByteLength('€')).toBe(3)
    const raw = buildResponseSignRaw({ requestNonce: '€', status: 200, bodySha256Hex: 'ab' })
    expect(raw).toBe('resp-v2\n3:€\n3:200\n2:ab\n')
  })

  it('kResp 派生 = HKDF(SHA256(base64decode(sessionKey)), aesKey, "walnut-reqsign-v2:resp:"+epoch)', () => {
    const derived = Buffer.from(deriveResponseSignKey(SESSION_KEY, AES_KEY, EPOCH)).toString('hex')
    const ikm = createHash('sha256').update(SESSION_KEY_BYTES).digest()
    const expected = Buffer.from(
      hkdfSync(
        'sha256',
        ikm,
        Buffer.from(AES_KEY, 'utf8'),
        Buffer.from(`walnut-reqsign-v2:resp:${EPOCH}`, 'utf8'),
        32,
      ),
    ).toString('hex')
    expect(derived).toBe(expected)
    expect(derived).toHaveLength(64)
  })

  it('kResp 与请求签名 key / exportKey 分域：不同 epoch 得到不同 key', () => {
    const a = Buffer.from(deriveResponseSignKey(SESSION_KEY, AES_KEY, EPOCH)).toString('hex')
    const b = Buffer.from(deriveResponseSignKey(SESSION_KEY, AES_KEY, EPOCH + 1)).toString('hex')
    expect(a).not.toBe(b)
    // 不同 info 域（请求 v1 / 请求 v2）必然不同：这里只校验与 v1 sign key 不同。
    const v1 = Buffer.from(
      hkdfSync(
        'sha256',
        createHash('sha256').update(SESSION_KEY_BYTES).digest(),
        Buffer.from(AES_KEY, 'utf8'),
        Buffer.from('walnut-admin-api-sign-v1', 'utf8'),
        32,
      ),
    ).toString('hex')
    expect(a).not.toBe(v1)
  })

  it('固定跨端向量（server / client / sign-v2 必须同值）', () => {
    // 与 `apps/server/libs/guards/.../response-sign.spec.ts` 的同一向量逐字节对拍。
    const body = '{"code":20000,"data":{"v":1}}'
    expect(sha256HexOfText(body)).toBe(
      '417e7e9964e8814713f40501414bdd1c4dfea934b167d48fad0797df89cec9bd',
    )
    expect(Buffer.from(deriveResponseSignKey(SESSION_KEY, AES_KEY, EPOCH)).toString('hex')).toBe(
      'fe086b85df5f8c32eb4eeba2681ccd2ffd30665b5525042e3db9ac657e5207f6',
    )
    const header = serverSign({ bodyText: body, nonce: NONCE, status: 200 })
    expect(header).toBe(
      'v2.e20452.a2c110be4f6acdb15310b6dfc7925d9a815cf8813f5fdd2d1d3ba02128ad2ab9',
    )
    expect(parseResponseSignHeader(header)).toMatchObject({ kid: KID, epoch: EPOCH })
    expect(header.startsWith(`v2.${KID}.`)).toBe(true)
    expect(header.split('.')[2]).toHaveLength(64)
  })

  it('epoch / kid 解析', () => {
    expect(responseSignEpoch(NOW)).toBe(EPOCH)
    expect(responseSignEpochForKid(KID)).toBe(EPOCH)
    expect(responseSignEpochForKid('e0')).toBe(0)
    expect(responseSignEpochForKid('eabc')).toBeNull()
    expect(responseSignEpochForKid('e-1')).toBeNull()
    expect(parseResponseSignHeader(`v2.e20452.${'a'.repeat(64)}`)).toMatchObject({
      kid: KID,
      epoch: EPOCH,
    })
    expect(parseResponseSignHeader(`v1.e20452.${'a'.repeat(64)}`)).toBeNull()
    expect(parseResponseSignHeader(`v2.e20452.${'A'.repeat(64)}`)).toBeNull()
    expect(parseResponseSignHeader(`v2.e20452.${'a'.repeat(63)}`)).toBeNull()
    expect(parseResponseSignHeader(undefined)).toBeNull()
  })
})

describe('verifyResponseSignature：成功与各类篡改均 fail-closed', () => {
  const baseInput = {
    method: 'GET',
    path: '/auth/keys',
    status: 200,
    rawBody: BODY_TEXT,
    requestNonce: NONCE,
    requestKid: KID,
    requestSignV2: true,
  }
  const now = () => NOW

  it('合法签名 → verified', () => {
    const responseSignHeader = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })
    const result = verifyResponseSignature({ ...baseInput, responseSignHeader }, CREDS, { now })
    expect(result).toEqual({ verified: true, failure: null })
  })

  it('改 body（保留合法 code=20000）→ bad-signature', () => {
    const responseSignHeader = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })
    const tampered = BODY_TEXT.replace('"ok":true', '"ok":false')
    const result = verifyResponseSignature(
      { ...baseInput, rawBody: tampered, responseSignHeader },
      CREDS,
      { now },
    )
    expect(result.failure).toBe('bad-signature')
  })

  it('错 nonce（跨请求重放）→ bad-signature', () => {
    const responseSignHeader = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })
    const result = verifyResponseSignature(
      { ...baseInput, requestNonce: 'ffffffffffffffffffffffffffffffff', responseSignHeader },
      CREDS,
      { now },
    )
    expect(result.failure).toBe('bad-signature')
  })

  it('错 status（200 → 201）→ bad-signature', () => {
    const responseSignHeader = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })
    const result = verifyResponseSignature(
      { ...baseInput, status: 201, responseSignHeader },
      CREDS,
      { now },
    )
    expect(result.failure).toBe('bad-signature')
  })

  it('错 credentials（另一 session / 另一 aesKey）→ bad-signature', () => {
    const responseSignHeader = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })
    expect(
      verifyResponseSignature(
        { ...baseInput, responseSignHeader },
        { ...CREDS, aesKey: 'other' },
        { now },
      ).failure,
    ).toBe('bad-signature')
    expect(
      verifyResponseSignature(
        { ...baseInput, responseSignHeader },
        { ...CREDS, sessionKey: Buffer.from('another-session-key-32-bytes!!!').toString('base64') },
        { now },
      ).failure,
    ).toBe('bad-signature')
  })

  it('响应 kid 与请求 kid 不一致 → kid-mismatch', () => {
    const responseSignHeader = serverSign({
      bodyText: BODY_TEXT,
      nonce: NONCE,
      status: 200,
      epoch: EPOCH + 1,
    })
    const result = verifyResponseSignature({ ...baseInput, responseSignHeader }, CREDS, { now })
    expect(result.failure).toBe('kid-mismatch')
  })

  it('旧 epoch（超 ±1 窗）→ epoch-out-of-window', () => {
    const oldEpoch = EPOCH - 2
    const responseSignHeader = serverSign({
      bodyText: BODY_TEXT,
      nonce: NONCE,
      status: 200,
      epoch: oldEpoch,
      kid: `e${oldEpoch}`,
    })
    const result = verifyResponseSignature(
      { ...baseInput, requestKid: `e${oldEpoch}`, responseSignHeader },
      CREDS,
      { now },
    )
    expect(result.failure).toBe('epoch-out-of-window')
  })

  it('畸形头 → malformed；缺 rawBody → raw-body-missing；缺 nonce → request-nonce-missing；缺凭据 → credentials-unavailable', () => {
    expect(
      verifyResponseSignature({ ...baseInput, responseSignHeader: 'v2.bad' }, CREDS, { now })
        .failure,
    ).toBe('malformed')
    const good = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })
    expect(
      verifyResponseSignature(
        { ...baseInput, rawBody: undefined, responseSignHeader: good },
        CREDS,
        { now },
      ).failure,
    ).toBe('raw-body-missing')
    expect(
      verifyResponseSignature(
        { ...baseInput, requestNonce: undefined, responseSignHeader: good },
        CREDS,
        { now },
      ).failure,
    ).toBe('request-nonce-missing')
    expect(
      verifyResponseSignature({ ...baseInput, responseSignHeader: good }, null, { now }).failure,
    ).toBe('credentials-unavailable')
  })
})

describe('verifyResponseSignature：白名单 / 缺头语义（fail-closed，不误伤普通端点）', () => {
  const now = () => NOW
  const base = {
    method: 'GET',
    status: 200,
    rawBody: BODY_TEXT,
    requestNonce: NONCE,
    requestKid: KID,
    requestSignV2: true,
  } as const

  it('白名单 + v2 请求缺头 → missing（fail-closed）', () => {
    expect(
      verifyResponseSignature(
        { ...base, path: '/auth/keys', responseSignHeader: undefined },
        CREDS,
        {
          now,
        },
      ),
    ).toMatchObject({ verified: false, failure: 'missing' })
  })

  it('白名单但非 v2 请求（v1 / 未签）缺头 → 跳过（不强制）', () => {
    expect(
      verifyResponseSignature(
        { ...base, path: '/auth/keys', requestSignV2: false, responseSignHeader: undefined },
        CREDS,
        { now },
      ),
    ).toEqual({ verified: false, failure: null })
  })

  it('非白名单 v2 请求缺头 → 跳过（普通 JSON 不签）', () => {
    expect(
      verifyResponseSignature(
        { ...base, path: '/system/user/list', responseSignHeader: undefined },
        CREDS,
        { now },
      ),
    ).toEqual({ verified: false, failure: null })
  })

  it('非白名单端点带头仍严格验签（防服务端扩展白名单后被剥离）', () => {
    const responseSignHeader = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })
    expect(
      verifyResponseSignature({ ...base, path: '/system/user/list', responseSignHeader }, CREDS, {
        now,
      }),
    ).toEqual({ verified: true, failure: null })
    expect(
      verifyResponseSignature(
        { ...base, path: '/system/user/list', responseSignHeader: `v2.e20452.${'0'.repeat(64)}` },
        CREDS,
        { now },
      ).failure,
    ).toBe('bad-signature')
  })
})

describe('createResponseSignVerifier 端口', () => {
  const good = () => serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })
  const input = {
    method: 'GET',
    path: '/auth/keys',
    status: 200,
    rawBody: BODY_TEXT,
    responseSignHeader: good(),
    requestNonce: NONCE,
    requestKid: KID,
    requestSignV2: true,
  }

  it('enforce + 凭据可读 → verified', async () => {
    const verifier = createResponseSignVerifier({ getCredentials: () => CREDS, now: () => NOW })
    await expect(verifier.check(input)).resolves.toEqual({ verified: true, failure: null })
  })

  it('mode off（显式回滚）→ 不校验', async () => {
    const verifier = createResponseSignVerifier({
      getCredentials: () => CREDS,
      now: () => NOW,
      mode: 'off',
    })
    await expect(verifier.check(input)).resolves.toEqual({ verified: false, failure: null })
  })

  it('缺凭据 → credentials-unavailable（fail-closed）', async () => {
    const verifier = createResponseSignVerifier({ getCredentials: () => null, now: () => NOW })
    await expect(verifier.check(input)).resolves.toMatchObject({
      verified: false,
      failure: 'credentials-unavailable',
    })
  })

  it('凭据 provider 抛错 → verifier-error（fail-closed）', async () => {
    const verifier = createResponseSignVerifier({
      getCredentials: () => {
        throw new Error('boom')
      },
      now: () => NOW,
    })
    await expect(verifier.check(input)).resolves.toMatchObject({
      verified: false,
      failure: 'verifier-error',
    })
  })

  it('async 凭据 provider 同样可用', async () => {
    const verifier = createResponseSignVerifier({
      getCredentials: async () => CREDS,
      now: () => NOW,
    })
    await expect(verifier.check(input)).resolves.toEqual({ verified: true, failure: null })
  })
})

describe('transport helpers：头读取 / 已发请求上下文 / axios 原始文本捕获', () => {
  it('readHeaderValue 大小写不敏感，兼容普通对象 / get() / 元组数组', () => {
    expect(readHeaderValue({ 'X-Response-Sign': 'abc' }, 'x-response-sign')).toBe('abc')
    expect(readHeaderValue({ 'x-response-sign': 'abc' }, 'X-Response-Sign')).toBe('abc')
    expect(
      readHeaderValue(
        { get: (name: string) => (name === 'x-response-sign' ? 'abc' : null) },
        'x-response-sign',
      ),
    ).toBe('abc')
    expect(readHeaderValue([['x-response-sign', 'abc']], 'X-Response-Sign')).toBe('abc')
    expect(readHeaderValue(undefined, 'x-response-sign')).toBeUndefined()
  })

  it('readSentResponseSignContext：v2 信封 → kid + nonce + requestSignV2；v1/裸 hex → 非 v2', () => {
    const kid = KID
    expect(
      readSentResponseSignContext({
        'X-Sign-Version': '2',
        'X-Sign': `v2.${kid}.${'a'.repeat(64)}`,
        'X-Nonce': NONCE,
      }),
    ).toEqual({ requestNonce: NONCE, requestKid: kid, requestSignV2: true })

    expect(readSentResponseSignContext({ 'X-Sign': 'b'.repeat(64), 'X-Nonce': NONCE })).toEqual({
      requestNonce: NONCE,
      requestSignV2: false,
    })

    expect(readSentResponseSignContext(undefined)).toEqual({ requestSignV2: false })
  })

  it('installAxiosRawBodyCapture：先记录原始字符串，再沿用既有 JSON.parse 链', () => {
    const config: { transformResponse?: Array<(data: unknown) => unknown> } = {
      transformResponse: [(data) => (typeof data === 'string' ? JSON.parse(data) : data)],
    }
    installAxiosRawBodyCapture(config)
    installAxiosRawBodyCapture(config) // 幂等
    expect(config.transformResponse).toHaveLength(2)

    let data: unknown = BODY_TEXT
    for (const fn of config.transformResponse!) data = fn.call(config as unknown, data)
    expect(data).toEqual(JSON.parse(BODY_TEXT))
    expect(readAxiosRawBody(config)).toBe(BODY_TEXT)
    expect((config as unknown as Record<string, unknown>)[AXIOS_RAW_RESPONSE_BODY_KEY]).toBe(
      BODY_TEXT,
    )
  })

  it('installAxiosRawBodyCapture：保留非字符串数据（如已解析对象）且不写入 raw', () => {
    const config: { transformResponse?: Array<(data: unknown) => unknown> } = {
      transformResponse: [(data) => data],
    }
    installAxiosRawBodyCapture(config)
    const parsed = { code: 20000 }
    let data: unknown = parsed
    for (const fn of config.transformResponse!) data = fn.call(config as unknown, data)
    expect(data).toBe(parsed)
    expect(readAxiosRawBody(config)).toBeUndefined()
  })
})
