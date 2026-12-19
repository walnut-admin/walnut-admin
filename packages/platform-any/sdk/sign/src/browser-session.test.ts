import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  buildBrowserSignHeaders,
  createBrowserSessionSigner,
  resolveBrowserSignKey,
  signBrowserSession,
} from './browser-session'
import {
  base64ToBytes,
  DEFAULT_BROWSER_SIGN_HKDF_INFO,
  deriveAdminSignKey,
  hkdfSha256,
} from './kdf'

const TIMESTAMP = 1_760_000_000_000
const NONCE = 'e'.repeat(32)
const UA = 'Mozilla/5.0 WalnutTest'
const AES_KEY = 'aes-key-测试'
const HKDF_INFO = 'walnut-admin-api-sign-v1'
const SESSION_KEY = Buffer.from('session-key-bytes-0123456789abcdef', 'utf8').toString('base64')

const REQUEST = {
  method: 'POST',
  path: '/system/user/me?b=2&a=1',
  body: { b: { d: 4, c: 3 }, a: 1 },
}

function expectedRaw(): string {
  return [
    'POST',
    '/system/user/me?b=2&a=1',
    'a=1&b.c=3&b.d=4',
    `timestamp=${TIMESTAMP}`,
    `nonce=${NONCE}`,
    `ua=${UA}`,
  ].join('|')
}

function nodeSingleFactor(raw: string, aesKey: string): string {
  return createHmac('sha256', Buffer.from(aesKey, 'utf8')).update(raw, 'utf8').digest('hex')
}

function nodeDualFactor(
  raw: string,
  sessionKeyBase64: string,
  aesKey: string,
  info: string,
): string {
  const sessionKeyHash = createHash('sha256')
    .update(Buffer.from(sessionKeyBase64, 'base64'))
    .digest()
  const derived = Buffer.from(
    hkdfSync('sha256', sessionKeyHash, Buffer.from(aesKey, 'utf8'), Buffer.from(info, 'utf8'), 32),
  )
  return createHmac('sha256', derived).update(raw, 'utf8').digest('hex')
}

describe('单因子（未登录：HMAC-SHA256(raw, aesKey)）', () => {
  it('与 admin 现行算法逐字节一致；只返回三个 admin 头', async () => {
    const result = await signBrowserSession(
      REQUEST,
      { aesKey: AES_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )

    expect(result.factor).toBe('single-factor')
    expect(result.raw).toBe(expectedRaw())
    expect(result.signature).toBe(nodeSingleFactor(expectedRaw(), AES_KEY))
    expect(result.headers).toEqual({
      'X-Sign': result.signature,
      'X-Nonce': NONCE,
      'X-Timestamp': String(TIMESTAMP),
    })
    expect(Object.keys(result.headers).sort()).toEqual(['X-Nonce', 'X-Sign', 'X-Timestamp'])
  })

  it('sessionKey 为空串 / undefined 均走单因子', () => {
    expect(resolveBrowserSignKey({ aesKey: AES_KEY }).factor).toBe('single-factor')
    expect(resolveBrowserSignKey({ aesKey: AES_KEY, sessionKey: '' }).factor).toBe('single-factor')
    expect(resolveBrowserSignKey({ aesKey: AES_KEY }).key).toBe(AES_KEY)
  })
})

describe('双因子（已登录：HMAC(raw, HKDF(SHA256(sessionKey), aesKey, info))）', () => {
  it('与服务端 deriveApiSignKey + HMAC 口径逐字节一致', async () => {
    const credentials = { aesKey: AES_KEY, sessionKey: SESSION_KEY, hkdfInfo: HKDF_INFO }
    const result = await signBrowserSession(REQUEST, credentials, {
      ua: UA,
      timestamp: TIMESTAMP,
      nonce: NONCE,
    })

    expect(result.factor).toBe('dual-factor')
    expect(result.raw).toBe(expectedRaw())
    expect(result.signature).toBe(nodeDualFactor(expectedRaw(), SESSION_KEY, AES_KEY, HKDF_INFO))
    expect(result.signature).toHaveLength(64)
    expect(result.signature).not.toBe(nodeSingleFactor(expectedRaw(), AES_KEY))
    expect(result.headers['X-Sign']).toBe(result.signature)
  })

  it('缺省 hkdfInfo = walnut-admin-api-sign-v1；显式空串按空 info 派生', () => {
    expect(DEFAULT_BROWSER_SIGN_HKDF_INFO).toBe('walnut-admin-api-sign-v1')
    expect(Buffer.from(deriveAdminSignKey(SESSION_KEY, AES_KEY)).toString('hex')).toBe(
      Buffer.from(
        hkdfSync(
          'sha256',
          createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest(),
          Buffer.from(AES_KEY, 'utf8'),
          Buffer.from('walnut-admin-api-sign-v1', 'utf8'),
          32,
        ),
      ).toString('hex'),
    )
    expect(Buffer.from(deriveAdminSignKey(SESSION_KEY, AES_KEY, '')).toString('hex')).not.toBe(
      Buffer.from(deriveAdminSignKey(SESSION_KEY, AES_KEY)).toString('hex'),
    )
  })

  it('resolveBrowserSignKey 双因子返回 32 字节派生 key；与 Node 派生一致', () => {
    const resolved = resolveBrowserSignKey({
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
      hkdfInfo: HKDF_INFO,
    })

    expect(resolved.factor).toBe('dual-factor')
    expect(resolved.key).toBeInstanceOf(Uint8Array)
    const key = resolved.key as Uint8Array
    expect(key).toHaveLength(32)
    const expected = Buffer.from(
      hkdfSync(
        'sha256',
        createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest(),
        Buffer.from(AES_KEY, 'utf8'),
        Buffer.from(HKDF_INFO, 'utf8'),
        32,
      ),
    )
    expect(Buffer.from(key)).toEqual(expected)
  })
})

describe('hkdf / base64（RFC 5869 与边界）', () => {
  it('rFC 5869 用例 1：HKDF-SHA256 输出 42 字节', () => {
    const ikm = new Uint8Array(22).fill(0x0b)
    const salt = Buffer.from('000102030405060708090a0b0c', 'hex')
    const info = Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex')

    expect(Buffer.from(hkdfSha256(ikm, salt, info, 42)).toString('hex')).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    )
  })

  it('非法长度抛 RangeError', () => {
    expect(() => hkdfSha256(new Uint8Array(1), new Uint8Array(1), new Uint8Array(1), 0)).toThrow(
      RangeError,
    )
    expect(() =>
      hkdfSha256(new Uint8Array(1), new Uint8Array(1), new Uint8Array(1), 255 * 32 + 1),
    ).toThrow(RangeError)
  })

  it('base64ToBytes：标准 / URL-safe / 无 padding / 空白，与 Buffer 解码一致', () => {
    const raw = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 65, 66, 67])
    const standard = raw.toString('base64')
    expect(Buffer.from(base64ToBytes(standard))).toEqual(raw)
    expect(Buffer.from(base64ToBytes(standard.replace(/=+$/, '')))).toEqual(raw)
    expect(Buffer.from(base64ToBytes(`${standard.slice(0, 4)}\n ${standard.slice(4)}`))).toEqual(
      raw,
    )
    expect(Buffer.from(base64ToBytes(standard.replace(/\+/g, '-').replace(/\//g, '_')))).toEqual(
      raw,
    )
    expect(base64ToBytes('')).toEqual(new Uint8Array(0))
    expect(
      Buffer.from(base64ToBytes(Buffer.from('中文').toString('base64'))).toString('utf8'),
    ).toBe('中文')
  })
})

describe('buildBrowserSignHeaders / createBrowserSessionSigner', () => {
  it('buildBrowserSignHeaders 与 signBrowserSession 结果一致', async () => {
    const credentials = { aesKey: AES_KEY, sessionKey: SESSION_KEY, hkdfInfo: HKDF_INFO }
    const options = { ua: UA, timestamp: TIMESTAMP, nonce: NONCE }
    const detailed = await signBrowserSession(REQUEST, credentials, options)
    const headers = await buildBrowserSignHeaders(REQUEST, credentials, options)

    expect(headers).toEqual(detailed.headers)
  })

  it('生产路径自动生成 32 hex nonce 与当前时间戳', async () => {
    const headers = await buildBrowserSignHeaders(
      { method: 'GET', path: '/x' },
      { aesKey: AES_KEY },
      { ua: UA },
    )

    expect(headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(Number(headers['X-Timestamp'])).toBeGreaterThan(0)
    expect(headers['X-Sign']).toMatch(/^[0-9a-f]{64}$/)
  })

  it('keyProvider 每请求解析密钥；单因子 / 双因子切换后签名随之变化', async () => {
    let sessionKey: string | undefined
    let aesKey = 'aes-1'
    const keyProvider = vi.fn(() => ({ aesKey, sessionKey }))
    let tick = 0
    const signer = createBrowserSessionSigner({
      keyProvider,
      ua: () => UA,
      now: () => TIMESTAMP + tick,
      nonce: () => NONCE,
    })

    const single = await signer.signDetailed(REQUEST)
    sessionKey = SESSION_KEY
    aesKey = 'aes-2'
    tick = 1
    const dual = await signer.signDetailed(REQUEST)
    const dualHeaders = await signer.sign(REQUEST)

    expect(keyProvider).toHaveBeenCalledTimes(3)
    expect(single.factor).toBe('single-factor')
    expect(dual.factor).toBe('dual-factor')
    expect(dual.timestamp).toBe(TIMESTAMP + 1)
    expect(single.signature).not.toBe(dual.signature)
    expect(dualHeaders['X-Sign']).toBe(dual.signature)
    // 双因子：每个 timestamp 的 raw 不同，签名自然不同；核对双因子与 Node 口径一致（同 timestamp 重算）
    const rawAtTick = expectedRaw().replace(`timestamp=${TIMESTAMP}`, `timestamp=${TIMESTAMP + 1}`)
    expect(dual.signature).toBe(nodeDualFactor(rawAtTick, SESSION_KEY, 'aes-2', HKDF_INFO))
  })

  it('可替换 deriveKey 与 signer 端口（后续自定义算法 / 风控签名样板）', async () => {
    const signer = createBrowserSessionSigner({
      keyProvider: () => ({ aesKey: AES_KEY, sessionKey: SESSION_KEY }),
      ua: UA,
      now: () => TIMESTAMP,
      nonce: () => NONCE,
      deriveKey: () => 'derived-by-host',
      signer: (raw, key) => `custom:${raw.length}:${String(key)}`,
    })

    const result = await signer.signDetailed(REQUEST)
    expect(result.factor).toBe('dual-factor')
    expect(result.signature).toBe(`custom:${expectedRaw().length}:derived-by-host`)
    expect(result.headers['X-Sign']).toBe(result.signature)
  })
})
