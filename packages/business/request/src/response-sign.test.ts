import {
  base64ToBytes,
  hkdfSha256,
  hmacSha256Bytes,
  sha256Bytes,
  utf8Bytes,
} from '@walnut/crypto-sdk'
import { describe, expect, it } from 'vitest'
import {
  AXIOS_RAW_RESPONSE_BODY_KEY,
  buildResponseSignRawV3,
  createResponseSignVerifier,
  deriveResponseSignDeviceKey,
  deriveResponseSignKey,
  generateResponseSignNonce,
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
 * 响应签名客户端纯函数（**v3-only**）：
 * resp-v3 canonical / kResp / kRespDevice 派生（与 server 独立 crypto 对拍）/ 验签成功 / 篡改 body、
 * method、path、nonce、status / 错 kid / epoch 窗 / 已签名会话全路径缺头 fail-closed / 设备层域隔离 /
 * 原始文本捕获。
 * v2 信封、v2 raw、off|prefer|required 模式与版本协商全部删除：收到 v2 头是 `malformed` fail-closed。
 */

const SESSION_KEY = 'cmVzcG9uc2Utc2lnbi1zZXNzaW9uLXJvb3QtMzJieXRlcyEh'
const SESSION_KEY_BYTES = base64ToBytes(SESSION_KEY)
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const NOW = EPOCH * 12 * 60 * 60 * 1000 + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const BODY_TEXT = '{"data":{"ok":true,"n":1},"code":20000,"msg":"response.20000","requestId":"r1"}'
const KID = `e${EPOCH}`

function hexOf(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/**
 * 测试侧按协议另行拼装（用 crypto-sdk 原语，不调用被测 `buildResponseSignRawV3` /
 * `deriveResponseSignKey` / `verifyResponseSignature`）；固定向量由服务端 spec 的 Node crypto
 * 独立算出，双方硬编码同值对拍。
 */
function serverSign(input: {
  bodyText: string
  nonce: string
  status: number
  method?: string
  path?: string
  kid?: string
  epoch?: number
  aesKey?: string
  sessionKey?: string
  deviceAesKey?: string
}): string {
  const epoch = input.epoch ?? EPOCH
  const kid = input.kid ?? `e${epoch}`
  const key =
    input.deviceAesKey === undefined
      ? hkdfSha256(
          sha256Bytes(base64ToBytes(input.sessionKey ?? SESSION_KEY)),
          utf8Bytes(input.aesKey ?? AES_KEY),
          utf8Bytes(`walnut-reqsign-v2:resp:${epoch}`),
          32,
        )
      : hkdfSha256(
          sha256Bytes(utf8Bytes(input.deviceAesKey)),
          utf8Bytes(input.deviceAesKey),
          utf8Bytes(`walnut-reqsign-v2:anon:resp:${epoch}`),
          32,
        )
  const bodyHash = hexOf(sha256Bytes(utf8Bytes(input.bodyText)))
  const method = (input.method ?? 'GET').toUpperCase()
  const path = (input.path ?? '/auth/keys').toLowerCase()
  const nonce = input.nonce
  const status = String(input.status)
  const raw =
    `resp-v3\n` +
    `${utf8Bytes(method).length}:${method}\n` +
    `${utf8Bytes(path).length}:${path}\n` +
    `${utf8Bytes(nonce).length}:${nonce}\n` +
    `${utf8Bytes(status).length}:${status}\n` +
    `${bodyHash.length}:${bodyHash}\n`
  const hmac = hexOf(hmacSha256Bytes(raw, key))
  return `v3.${kid}.${hmac}`
}

const CREDS = { sessionKey: SESSION_KEY, aesKey: AES_KEY }
const BASE_INPUT = {
  method: 'GET',
  path: '/auth/keys',
  status: 200,
  rawBody: BODY_TEXT,
  requestNonce: NONCE,
  requestSignV3: true,
  requestSignFactor: 'session-key' as const,
}
const NOW_OPT = { now: () => NOW }

describe('response-sign canonical / 派生（v3-only）', () => {
  it('resp-v3 raw 与协议逐字节一致（METHOD + path + nonce + status + bodyHash 长度前缀 + 尾随换行）', () => {
    const hash = sha256HexOfText(BODY_TEXT)
    const raw = buildResponseSignRawV3({
      method: 'get',
      path: '/AUTH/KEYS/?x=1',
      requestNonce: NONCE,
      status: 200,
      bodySha256Hex: hash,
    })
    expect(raw).toBe(`resp-v3\n3:GET\n10:/auth/keys\n32:${NONCE}\n3:200\n64:${hash}\n`)
    // 非 ASCII 值用 UTF-8 字节长度（不是 UTF-16 长度）
    expect(
      buildResponseSignRawV3({
        method: 'POST',
        path: '/x/€',
        requestNonce: '€',
        status: 200,
        bodySha256Hex: 'ab',
      }),
    ).toBe('resp-v3\n4:POST\n6:/x/€\n3:€\n3:200\n2:ab\n')
    expect(utf8ByteLength('€')).toBe(3)
  })

  it('kResp 派生 = HKDF(SHA256(base64decode(sessionKey)), aesKey, "walnut-reqsign-v2:resp:"+epoch)', () => {
    const expected = hkdfSha256(
      sha256Bytes(SESSION_KEY_BYTES),
      utf8Bytes(AES_KEY),
      utf8Bytes(`walnut-reqsign-v2:resp:${EPOCH}`),
      32,
    )
    expect(hexOf(deriveResponseSignKey(SESSION_KEY, AES_KEY, EPOCH))).toBe(hexOf(expected))
    expect(hexOf(deriveResponseSignKey(SESSION_KEY, AES_KEY, EPOCH + 1))).not.toBe(hexOf(expected))
  })

  it('固定跨端向量：kResp = fe086b…；kRespDevice = 1a1e9d… 且域分离', () => {
    expect(hexOf(deriveResponseSignKey(SESSION_KEY, AES_KEY, EPOCH))).toBe(
      'fe086b85df5f8c32eb4eeba2681ccd2ffd30665b5525042e3db9ac657e5207f6',
    )
    expect(hexOf(deriveResponseSignDeviceKey(AES_KEY, EPOCH))).toBe(
      '1a1e9dd0ab98822e4208d397b39481ffd411d0bb999d35b8bdecc595606c1392',
    )
    expect(hexOf(deriveResponseSignDeviceKey(AES_KEY, EPOCH))).not.toBe(
      hexOf(deriveResponseSignKey(SESSION_KEY, AES_KEY, EPOCH)),
    )
  })

  it('epoch / kid 解析；parseResponseSignHeader 只接受 v3（v2 头 → null）', () => {
    expect(responseSignEpoch(NOW)).toBe(EPOCH)
    expect(responseSignEpochForKid(KID)).toBe(EPOCH)
    expect(responseSignEpochForKid('eabc')).toBeNull()
    expect(responseSignEpochForKid('e-1')).toBeNull()
    const header = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })
    expect(parseResponseSignHeader(header)).toEqual({
      version: 'v3',
      kid: KID,
      epoch: EPOCH,
      hmac: header.split('.')[2],
    })
    // v2 信封已删除：任何 v2 头都不再被接受（→ 验签 malformed / 40099）。
    expect(parseResponseSignHeader(`v2.${KID}.${'a'.repeat(64)}`)).toBeNull()
    expect(parseResponseSignHeader(`v1.${KID}.${'a'.repeat(64)}`)).toBeNull()
    expect(parseResponseSignHeader('v3.bad')).toBeNull()
  })
})

describe('verifyResponseSignature（v3-only）：成功与各类篡改均 fail-closed', () => {
  const header = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })

  it('合法 v3 签名 → verified', () => {
    expect(
      verifyResponseSignature({ ...BASE_INPUT, responseSignHeader: header }, CREDS, NOW_OPT),
    ).toEqual({ verified: true, failure: null })
  })

  it('改 body（保留合法 code=20000）→ bad-signature', () => {
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, rawBody: `${BODY_TEXT} `, responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'bad-signature' })
  })

  it('错 nonce（跨请求重放）→ bad-signature', () => {
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, requestNonce: 'f'.repeat(32), responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'bad-signature' })
  })

  it('错 status（200 → 201）→ bad-signature', () => {
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, status: 201, responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'bad-signature' })
  })

  it('错 method / 错 path → bad-signature（v3 新增绑定）；query / 大小写 / 尾斜杠归一后仍通过', () => {
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, method: 'POST', responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'bad-signature' })
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, path: '/auth/sessions', responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'bad-signature' })
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, path: '/AUTH/KEYS/?x=1', responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toEqual({ verified: true, failure: null })
  })

  it('错 credentials（另一 session / 另一 aesKey）→ bad-signature', () => {
    const variants: Array<{ sessionKey: string; aesKey: string }> = [
      { sessionKey: SESSION_KEY, aesKey: 'other-aes-key' },
      { sessionKey: 'b3RoZXItc2Vzc2lvbg==', aesKey: AES_KEY },
    ]
    for (const creds of variants) {
      expect(
        verifyResponseSignature({ ...BASE_INPUT, responseSignHeader: header }, creds, NOW_OPT),
      ).toMatchObject({ verified: false, failure: 'bad-signature' })
    }
  })

  it('响应 kid 与请求 kid 不一致 → kid-mismatch', () => {
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, requestKid: `e${EPOCH + 1}`, responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'kid-mismatch' })
    // 与请求 X-Timestamp 推导的 kid 一致则通过
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, requestKid: KID, responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toEqual({ verified: true, failure: null })
  })

  it('旧 epoch（超 ±1 窗）→ epoch-out-of-window', () => {
    const oldEpoch = EPOCH - 2
    const oldHeader = serverSign({
      bodyText: BODY_TEXT,
      nonce: NONCE,
      status: 200,
      epoch: oldEpoch,
      kid: `e${oldEpoch}`,
    })
    expect(
      verifyResponseSignature({ ...BASE_INPUT, responseSignHeader: oldHeader }, CREDS, NOW_OPT),
    ).toMatchObject({ verified: false, failure: 'epoch-out-of-window' })
  })

  it('v2 头 / 畸形头 → malformed（v2 已删除，不再被接受）；缺 rawBody / nonce / 凭据 → 对应 reason', () => {
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, responseSignHeader: `v2.${KID}.${'a'.repeat(64)}` },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'malformed' })
    expect(
      verifyResponseSignature({ ...BASE_INPUT, responseSignHeader: 'v3.bad' }, CREDS, NOW_OPT),
    ).toMatchObject({ verified: false, failure: 'malformed' })
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, rawBody: undefined, responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'raw-body-missing' })
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, requestNonce: undefined, responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'request-nonce-missing' })
    expect(
      verifyResponseSignature({ ...BASE_INPUT, responseSignHeader: header }, null, NOW_OPT),
    ).toMatchObject({ verified: false, failure: 'credentials-unavailable' })
  })
})

describe('verifyResponseSignature：缺头语义按请求签名，不按路径', () => {
  it.each([
    '/auth/keys',
    '/system/user/list',
    '/system/user/me/profile',
    '/auth/permissions',
    '/app/monitor/server/cpu',
  ])('已签名 v3 会话请求 %s 缺头 → missing（fail-closed）', (path) => {
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, path, responseSignHeader: undefined },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'missing' })
    // 未带 requestSignV3 但 factor=session-key 同样 fail-closed
    expect(
      verifyResponseSignature(
        {
          ...BASE_INPUT,
          path,
          requestSignV3: false,
          requestSignFactor: 'session-key',
          responseSignHeader: undefined,
        },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'missing' })
  })

  it.each(['single-factor', 'none'] as const)(
    '非 v3 会话请求（factor=%s）任意路径缺头 → 放行，不因路径强制',
    (factor) => {
      for (const path of ['/auth/keys', '/auth/refresh', '/system/user/list']) {
        expect(
          verifyResponseSignature(
            {
              ...BASE_INPUT,
              path,
              requestSignV3: false,
              requestSignFactor: factor,
              responseSignHeader: undefined,
            },
            CREDS,
            { ...NOW_OPT, deviceKey: AES_KEY },
          ),
        ).toEqual({ verified: false, failure: null })
      }
    },
  )

  it('任意路径已签名会话响应带头仍严格验签；篡改 body 仍 bad-signature', () => {
    for (const path of ['/system/user/list', '/auth/permissions']) {
      const header = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200, path })
      expect(
        verifyResponseSignature(
          { ...BASE_INPUT, path, responseSignHeader: header },
          CREDS,
          NOW_OPT,
        ),
      ).toEqual({ verified: true, failure: null })
      const bad = serverSign({
        bodyText: `${BODY_TEXT} `,
        nonce: NONCE,
        status: 200,
        path,
      })
      expect(
        verifyResponseSignature({ ...BASE_INPUT, path, responseSignHeader: bad }, CREDS, NOW_OPT),
      ).toMatchObject({ verified: false, failure: 'bad-signature' })
    }
  })

  it('v3 请求响应 kid 由 X-Timestamp 推导（e<epoch>）：合法通过 / 错 kid fail-closed', () => {
    const header = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, requestKid: KID, responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toEqual({ verified: true, failure: null })
    expect(
      verifyResponseSignature(
        { ...BASE_INPUT, requestKid: `e${EPOCH + 1}`, responseSignHeader: header },
        CREDS,
        NOW_OPT,
      ),
    ).toMatchObject({ verified: false, failure: 'kid-mismatch' })
  })
})

describe('kRespDevice：无会话/设备层验签与域隔离', () => {
  it('匿名 v3-pre（single-factor）v3 响应：只用 deviceKey 验签通过；缺 deviceKey → credentials-unavailable；kResp 验不过', () => {
    const header = serverSign({
      bodyText: BODY_TEXT,
      nonce: NONCE,
      status: 200,
      method: 'POST',
      path: '/auth/otp/verify',
      deviceAesKey: AES_KEY,
    })
    const input = {
      method: 'POST',
      path: '/auth/otp/verify',
      status: 200,
      rawBody: BODY_TEXT,
      requestNonce: NONCE,
      requestSignV3: false,
      requestSignFactor: 'single-factor' as const,
      responseSignHeader: header,
    }
    expect(verifyResponseSignature(input, null, { ...NOW_OPT, deviceKey: AES_KEY })).toEqual({
      verified: true,
      failure: null,
    })
    expect(verifyResponseSignature(input, null, NOW_OPT)).toMatchObject({
      verified: false,
      failure: 'credentials-unavailable',
    })
    // 匿名路径只用 kRespDevice：只给 session 凭据 → 无候选密钥（credentials-unavailable，fail-closed）。
    expect(verifyResponseSignature(input, CREDS, NOW_OPT)).toMatchObject({
      verified: false,
      failure: 'credentials-unavailable',
    })
  })

  it('密钥域由本次实际签名决定，不因 refresh 等路径强制切换：会话请求只验 kResp，设备签名被拒', () => {
    const header = serverSign({
      bodyText: BODY_TEXT,
      nonce: NONCE,
      status: 200,
      method: 'POST',
      path: '/auth/refresh',
      deviceAesKey: AES_KEY,
    })
    const input = {
      method: 'POST',
      path: '/auth/refresh',
      status: 200,
      rawBody: BODY_TEXT,
      requestNonce: NONCE,
      requestSignV3: true,
      requestSignFactor: 'session-key' as const,
      responseSignHeader: header,
    }
    expect(verifyResponseSignature(input, CREDS, { ...NOW_OPT, deviceKey: AES_KEY })).toMatchObject(
      {
        verified: false,
        failure: 'bad-signature',
      },
    )
    // 只有设备 key、没有会话材料时也不能把会话请求降级到设备域。
    expect(verifyResponseSignature(input, null, { ...NOW_OPT, deviceKey: AES_KEY })).toMatchObject({
      verified: false,
      failure: 'credentials-unavailable',
    })
  })

  it('无会话签名（none）只验 kRespDevice，不因持 sessionKey 而接受 kResp 签名', () => {
    const input = {
      ...BASE_INPUT,
      method: 'POST',
      path: '/auth/refresh',
      requestSignV3: false,
      requestSignFactor: 'none' as const,
    }
    const sessionHeader = serverSign({
      bodyText: BODY_TEXT,
      nonce: NONCE,
      status: 200,
      method: 'POST',
      path: '/auth/refresh',
    })
    expect(
      verifyResponseSignature({ ...input, responseSignHeader: sessionHeader }, CREDS, {
        ...NOW_OPT,
        deviceKey: AES_KEY,
      }),
    ).toMatchObject({ verified: false, failure: 'bad-signature' })
    // 仅持 session 凭据、无设备 key：不能回退到 kResp，直接报凭据不可用。
    expect(
      verifyResponseSignature({ ...input, responseSignHeader: sessionHeader }, CREDS, NOW_OPT),
    ).toMatchObject({ verified: false, failure: 'credentials-unavailable' })
  })

  it('路径不参与密钥域选择：同一 none 请求可验设备签名，non-session 路径同样工作', () => {
    for (const path of ['/system/user/list', '/auth/otp/verify']) {
      const header = serverSign({
        bodyText: BODY_TEXT,
        nonce: NONCE,
        status: 200,
        path,
        deviceAesKey: AES_KEY,
      })
      expect(
        verifyResponseSignature(
          {
            ...BASE_INPUT,
            path,
            requestSignV3: false,
            requestSignFactor: 'none',
            responseSignHeader: header,
          },
          CREDS,
          { ...NOW_OPT, deviceKey: AES_KEY },
        ),
      ).toEqual({ verified: true, failure: null })
    }
  })

  it('createResponseSignVerifier：getDeviceKey 透传（匿名登录响应 v3 设备签）；缺凭据 fail-closed', async () => {
    const header = serverSign({
      bodyText: BODY_TEXT,
      nonce: NONCE,
      status: 200,
      method: 'POST',
      path: '/auth/otp/verify',
      deviceAesKey: AES_KEY,
    })
    const verifier = createResponseSignVerifier({
      getCredentials: () => null,
      getDeviceKey: () => AES_KEY,
      now: () => NOW,
    })
    await expect(
      verifier.check({
        method: 'POST',
        path: '/auth/otp/verify',
        status: 200,
        rawBody: BODY_TEXT,
        requestNonce: NONCE,
        requestSignV3: false,
        requestSignFactor: 'single-factor',
        responseSignHeader: header,
      }),
    ).resolves.toEqual({ verified: true, failure: null })
  })
})

describe('createResponseSignVerifier 端口（无 mode / accept 参数）', () => {
  const header = serverSign({ bodyText: BODY_TEXT, nonce: NONCE, status: 200 })

  it('凭据可读 → verified；缺凭据 → credentials-unavailable；provider 抛错 → verifier-error', async () => {
    const input = {
      method: 'GET',
      path: '/auth/keys',
      status: 200,
      rawBody: BODY_TEXT,
      requestNonce: NONCE,
      requestSignV3: true,
      responseSignHeader: header,
    }
    const good = createResponseSignVerifier({ getCredentials: () => CREDS, now: () => NOW })
    await expect(good.check(input)).resolves.toEqual({ verified: true, failure: null })

    const empty = createResponseSignVerifier({ getCredentials: () => null, now: () => NOW })
    await expect(empty.check(input)).resolves.toEqual({
      verified: false,
      failure: 'credentials-unavailable',
    })

    const broken = createResponseSignVerifier({
      getCredentials: () => {
        throw new Error('store unavailable')
      },
      now: () => NOW,
    })
    await expect(broken.check(input)).resolves.toEqual({
      verified: false,
      failure: 'verifier-error',
    })

    const throwingVerifier = createResponseSignVerifier({
      getCredentials: () => CREDS,
      getDeviceKey: () => {
        throw new Error('device store unavailable')
      },
      now: () => NOW,
    })
    // device provider 失败不得影响 kResp 路径
    await expect(throwingVerifier.check(input)).resolves.toEqual({ verified: true, failure: null })
  })

  it('async 凭据 provider 同样可用', async () => {
    const verifier = createResponseSignVerifier({
      getCredentials: async () => CREDS,
      now: () => NOW,
    })
    await expect(
      verifier.check({
        method: 'GET',
        path: '/auth/keys',
        status: 200,
        rawBody: BODY_TEXT,
        requestNonce: NONCE,
        requestSignV3: true,
        responseSignHeader: header,
      }),
    ).resolves.toEqual({ verified: true, failure: null })
  })
})

describe('transport helpers：头读取 / 已发请求上下文 / axios 原始文本捕获', () => {
  it('readHeaderValue 大小写不敏感，兼容普通对象 / get() / 元组数组', () => {
    expect(readHeaderValue({ 'X-Response-Sign': 'a' }, 'x-response-sign')).toBe('a')
    expect(
      readHeaderValue(
        { get: (name: string) => (name === 'x-response-sign' ? 'b' : null) },
        'x-response-sign',
      ),
    ).toBe('b')
    expect(readHeaderValue([['X-Response-Sign', 'c']], 'x-response-sign')).toBe('c')
    expect(readHeaderValue(undefined, 'x-response-sign')).toBeUndefined()
  })

  it('readSentResponseSignContext：v3 sk1 → session-key + 期望响应 kid（X-Timestamp 推 e<epoch>）+ nonce', () => {
    const sk1 = `v3.sk1-${'A'.repeat(16)}.${'a'.repeat(86)}`
    const context = readSentResponseSignContext({
      'X-Sign-Version': '3',
      'X-Sign': sk1,
      'X-Nonce': NONCE,
      'X-Timestamp': String(NOW),
      'X-Response-Sign-Version': '3',
    })
    expect(context).toEqual({
      requestNonce: NONCE,
      requestKid: KID,
      requestSignV3: true,
      requestSignFactor: 'session-key',
    })
  })

  it('readSentResponseSignContext：v3-pre pk1 → single-factor（不要求响应签，不算 requestSignV3）', () => {
    const pk1 = `v3.pk1-${'B'.repeat(16)}.${'b'.repeat(86)}`
    const context = readSentResponseSignContext({
      'X-Sign-Version': '3',
      'X-Sign': pk1,
      'X-Nonce': NONCE,
      'X-Timestamp': String(NOW),
    })
    expect(context).toEqual({
      requestNonce: NONCE,
      requestKid: KID,
      requestSignV3: false,
      requestSignFactor: 'single-factor',
    })
  })

  it('readSentResponseSignContext：v2 信封 / 裸 hex / 未签均不再识别为 v3 会话请求', () => {
    for (const sign of [`v2.${KID}.${'a'.repeat(64)}`, 'deadbeef', undefined, '']) {
      const context = readSentResponseSignContext({
        ...(sign === undefined ? {} : { 'X-Sign': sign }),
        'X-Nonce': NONCE,
        'X-Timestamp': String(NOW),
      })
      expect(context.requestSignV3).toBe(false)
      expect(context.requestSignFactor).toBe('none')
      expect(context.requestKid).toBeUndefined()
    }
  })

  it('installAxiosRawBodyCapture：先记录原始字符串，再沿用既有 JSON.parse 链；幂等', () => {
    const transformResponse = [
      function parse(data: unknown) {
        return typeof data === 'string' ? JSON.parse(data) : data
      },
    ]
    const config = { transformResponse }
    installAxiosRawBodyCapture(config)
    installAxiosRawBodyCapture(config)
    expect(config.transformResponse).toHaveLength(2)
    const captured = config.transformResponse[0]!.call({}, BODY_TEXT)
    expect(captured).toBe(BODY_TEXT)
    expect(readAxiosRawBody({ [AXIOS_RAW_RESPONSE_BODY_KEY]: BODY_TEXT })).toBe(BODY_TEXT)
    expect(readAxiosRawBody({})).toBeUndefined()
    // 非字符串数据不写入 raw
    const notString: Record<string, unknown> = {}
    config.transformResponse[0]!.call(notString, { a: 1 })
    expect(notString[AXIOS_RAW_RESPONSE_BODY_KEY]).toBeUndefined()
  })
})

describe('generateResponseSignNonce', () => {
  it('32 位小写 hex 且每次不同', () => {
    const a = generateResponseSignNonce()
    const b = generateResponseSignNonce()
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(b).toMatch(/^[0-9a-f]{32}$/)
    expect(a).not.toBe(b)
  })
})
