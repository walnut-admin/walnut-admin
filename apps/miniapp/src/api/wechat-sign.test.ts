import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import {
  buildSignV2Raw,
  deriveSignV2AnonymousRequestKey,
  deriveSignV2RequestKey,
  hkdfSha256,
  SIGN_V2_EPOCH_MS,
  signV2EpochForTimestamp,
  splitPathAndQuery,
} from '@walnut/sign-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildMiniAppSignHeaders,
  buildMiniAppSignRaw,
  generateMiniAppSignNonce,
  MINIAPP_SIGN_HEX_PATTERN,
  MINIAPP_SIGN_V2_ENVELOPE_PATTERN,
  MINIAPP_SIGN_VERSION,
} from './browser-sign'

/**
 * Round7 Sign v2 向量（miniapp）：
 * - `X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；`kid = e<floor(ts / 12h)>`；
 * - canonical v2 = 长度前缀字段序列；body 只以实际 wire 字节 SHA-256 出现（修扁平碰撞）；
 * - 双因子 key = HKDF(sha256(sessionKeyBytes), salt=aesKey, info="walnut-reqsign-v2:req:<epoch>")；
 * - 纯 JS HKDF 与 Node `hkdfSync` 对拍（无 crypto.subtle 也能签）；
 * - 旧 v1 扁平化 `buildMiniAppSignRaw` 仅 legacy 对拍（线上 signer 不再使用）。
 */

const FIXED_TIMESTAMP = 1_700_000_000_000
const FIXED_NONCE = '0123456789abcdef0123456789abcdef'
const SESSION_KEY = Buffer.alloc(32, 9).toString('base64')
const AES_KEY = Buffer.alloc(32, 3).toString('base64url')
const EPOCH = signV2EpochForTimestamp(FIXED_TIMESTAMP)
const KID = `e${EPOCH}`

function nodeV2Key(sessionKey: string | null = SESSION_KEY, aesKey = AES_KEY): Buffer {
  const info =
    sessionKey !== null ? `walnut-reqsign-v2:req:${EPOCH}` : `walnut-reqsign-v2:anon:req:${EPOCH}`
  if (sessionKey !== null) {
    return Buffer.from(
      hkdfSync(
        'sha256',
        createHash('sha256').update(Buffer.from(sessionKey, 'base64')).digest(),
        Buffer.from(aesKey, 'utf8'),
        Buffer.from(info, 'utf8'),
        32,
      ),
    )
  }
  const aes = Buffer.from(aesKey, 'utf8')
  return Buffer.from(
    hkdfSync(
      'sha256',
      createHash('sha256').update(aes).digest(),
      aes,
      Buffer.from(info, 'utf8'),
      32,
    ),
  )
}

function nodeV2Sign(
  raw: string,
  sessionKey: string | null = SESSION_KEY,
  aesKey = AES_KEY,
): string {
  return createHmac('sha256', nodeV2Key(sessionKey, aesKey)).update(raw, 'utf8').digest('hex')
}

function expectedV2Raw(input: {
  method?: string
  url?: string
  query?: string
  data?: unknown
  wireBody?: string | null
  headers?: Record<string, string>
}): string {
  const method = input.method ?? 'GET'
  const split = splitPathAndQuery(input.url ?? '/')
  const query = [split.query, input.query]
    .filter((part): part is string => part !== undefined)
    .join('&')
  const wireBody =
    input.wireBody !== undefined
      ? input.wireBody
      : input.data === undefined || input.data === null || input.data === ''
        ? null
        : typeof input.data === 'string'
          ? input.data
          : JSON.stringify(input.data)
  const ticketEntry = Object.entries(input.headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'x-sign-ticket',
  )
  return buildSignV2Raw({
    method,
    path: split.path || '/',
    ...(query === '' ? {} : { query }),
    ...(wireBody === null || wireBody === '' ? {} : { contentType: 'application/json' }),
    bodySha256Hex: createHash('sha256')
      .update(wireBody ?? '', 'utf8')
      .digest('hex'),
    timestamp: FIXED_TIMESTAMP,
    nonce: FIXED_NONCE,
    kid: KID,
    ...(ticketEntry === undefined ? {} : { ticketId: ticketEntry[1] }),
    ua: 'walnut-miniapp',
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('legacy v1 扁平化 raw（仅兼容对拍；线上 signer 不再使用）', () => {
  it('buildMiniAppSignRaw 保留旧口径（path + 扁平化 body + 固定 MINIAPP_SIGN_UA）', () => {
    const raw = buildMiniAppSignRaw(
      { method: 'POST', url: '/auth/wechat/status', data: { a: 1, b: '中文' } },
      FIXED_TIMESTAMP,
      FIXED_NONCE,
    )
    expect(raw).toBe(
      'POST|/auth/wechat/status|a=1&b=中文|timestamp=1700000000000|nonce=0123456789abcdef0123456789abcdef|ua=walnut-miniapp',
    )
    expect(raw.split('|')[0]).toBe('POST')
    expect(MINIAPP_SIGN_HEX_PATTERN.test('a'.repeat(64))).toBe(true)
    expect(MINIAPP_SIGN_HEX_PATTERN.test(`v2.${KID}.${'a'.repeat(64)}`)).toBe(false)
  })
})

describe('v2 纯 JS HKDF / 双因子 key（无 crypto.subtle 也能签）', () => {
  it('sign-sdk deriveSignV2RequestKey / deriveSignV2AnonymousRequestKey 与 Node hkdfSync 逐字节一致', () => {
    expect(Buffer.from(deriveSignV2RequestKey(SESSION_KEY, AES_KEY, EPOCH)).toString('hex')).toBe(
      nodeV2Key().toString('hex'),
    )
    expect(Buffer.from(deriveSignV2AnonymousRequestKey(AES_KEY, EPOCH)).toString('hex')).toBe(
      nodeV2Key(null).toString('hex'),
    )

    // 显式 hkdfSha256：同一 ikm / salt / info 产出相同 key。
    const ikm = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
    expect(
      Buffer.from(
        hkdfSha256(
          new Uint8Array(ikm),
          Buffer.from(AES_KEY, 'utf8'),
          Buffer.from(`walnut-reqsign-v2:req:${EPOCH}`, 'utf8'),
          32,
        ),
      ).toString('hex'),
    ).toBe(nodeV2Key().toString('hex'))
    expect(EPOCH).toBe(Math.floor(FIXED_TIMESTAMP / SIGN_V2_EPOCH_MS))
  })

  it('无 crypto.subtle（模拟小程序）时 buildMiniAppSignHeaders 仍产 Node 同向量 v2 签名', async () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (target: Uint8Array) => {
        target.set(randomBytes(target.length))
        return target
      },
    })
    const input = {
      method: 'POST',
      url: '/auth/wechat/status',
      data: { a: 1, b: '中文' },
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    }
    const headers = await buildMiniAppSignHeaders(input)
    const raw = expectedV2Raw(input)
    const expected = nodeV2Sign(raw)

    expect(headers['X-Sign-Version']).toBe('2')
    expect(headers['X-Sign']).toBe(`v2.${KID}.${expected}`)
    expect(headers['X-Sign']).toMatch(MINIAPP_SIGN_V2_ENVELOPE_PATTERN)
    expect(headers['X-Nonce']).toBe(FIXED_NONCE)
    expect(headers['X-Timestamp']).toBe(String(FIXED_TIMESTAMP))
  })
})

describe('buildMiniAppSignHeaders（Sign v2 四头）', () => {
  it('只发 X-Sign-Version / X-Sign / X-Nonce / X-Timestamp；无 v1 裸 hex / 旧头', async () => {
    const headers = await buildMiniAppSignHeaders({
      method: 'POST',
      url: '/auth/wechat/status',
      data: { a: 1, b: '中文' },
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
      hkdfInfo: 'ignored-in-v2',
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })
    expect(Object.keys(headers).sort()).toEqual([
      'X-Nonce',
      'X-Sign',
      'X-Sign-Version',
      'X-Timestamp',
    ])
    expect(headers).not.toHaveProperty('X-Sign-Mode')
    expect(headers).not.toHaveProperty('X-Sign-Key-Id')
    expect(headers['X-Sign'].startsWith('v1.')).toBe(false)
    expect(MINIAPP_SIGN_HEX_PATTERN.test(headers['X-Sign'])).toBe(false)
    expect(MINIAPP_SIGN_VERSION).toBe('2')
    expect(headers['X-Sign']).toBe(
      `v2.${KID}.${nodeV2Sign(expectedV2Raw({ method: 'POST', url: '/auth/wechat/status', data: { a: 1, b: '中文' } }))}`,
    )
  })

  it('canonical 绑定 query / body hash（非扁平化）：不同键序 body 签名不同；P2-5 反例不同', async () => {
    const base = {
      method: 'POST' as const,
      url: '/x?y=1',
      query: 'a=1&b=x%20y',
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    }
    const a = await buildMiniAppSignHeaders({ ...base, data: { a: 1, b: 2 } })
    const b = await buildMiniAppSignHeaders({ ...base, data: { b: 2, a: 1 } })
    expect(a['X-Sign']).not.toBe(b['X-Sign'])
    expect(a['X-Sign']).toBe(
      `v2.${KID}.${nodeV2Sign(
        expectedV2Raw({
          method: 'POST',
          url: '/x?y=1',
          query: 'a=1&b=x%20y',
          data: { a: 1, b: 2 },
        }),
      )}`,
    )

    const flat = await buildMiniAppSignHeaders({ ...base, data: '{"a.b":1}' })
    const nested = await buildMiniAppSignHeaders({ ...base, data: '{"a":{"b":1}}' })
    expect(flat['X-Sign']).not.toBe(nested['X-Sign'])
  })

  it('wireBody（请求层预归一）优先于 data；X-Sign-Ticket 进入 canonical', async () => {
    const wireBody = JSON.stringify({ z: [1, 2], a: '中文' })
    const headers = await buildMiniAppSignHeaders({
      method: 'POST',
      url: '/x',
      data: { unrelated: true },
      wireBody,
      headers: { 'content-type': 'application/json', 'X-Sign-Ticket': 'st_unit_ticket' },
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })
    const raw = expectedV2Raw({
      method: 'POST',
      url: '/x',
      wireBody,
      headers: { 'X-Sign-Ticket': 'st_unit_ticket' },
    })
    expect(raw).toContain('\n14:st_unit_ticket\n')
    expect(headers['X-Sign']).toBe(`v2.${KID}.${nodeV2Sign(raw)}`)
  })

  it('缺 aesKey / sessionKey 直接拒绝（不产半签名头）', async () => {
    await expect(
      buildMiniAppSignHeaders({ method: 'GET', url: '/x', aesKey: '', sessionKey: SESSION_KEY }),
    ).rejects.toThrow('aesKey')
    await expect(
      buildMiniAppSignHeaders({ method: 'GET', url: '/x', aesKey: AES_KEY, sessionKey: '' }),
    ).rejects.toThrow('sessionKey')
  })

  it('不传 nonce / timestamp 时：nonce 为 32 hex（wx 随机池 / Node CSPRNG）、timestamp 为当前毫秒', async () => {
    const before = Date.now()
    const headers = await buildMiniAppSignHeaders({
      method: 'GET',
      url: '/x',
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
    })
    expect(headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(Number(headers['X-Timestamp'])).toBeGreaterThanOrEqual(before)
    expect(headers['X-Sign']).toMatch(MINIAPP_SIGN_V2_ENVELOPE_PATTERN)
    expect(headers['X-Sign-Version']).toBe('2')
  })
})

describe('generateMiniAppSignNonce', () => {
  it('固定 32 位小写 hex，连续调用不重复', async () => {
    const first = await generateMiniAppSignNonce()
    const second = await generateMiniAppSignNonce()
    expect(first).toMatch(/^[0-9a-f]{32}$/)
    expect(second).toMatch(/^[0-9a-f]{32}$/)
    expect(first).not.toBe(second)
  })
})

describe('wechat-sign 兼容导出（旧模块名不再含 signKey 路径）', () => {
  it('不再导出 ensureSignKey / SIGN_KEY_*；旧 wechat-sign 导出等于 browser-sign', async () => {
    const legacy = await import('./wechat-sign')
    expect(legacy.buildMiniAppSignHeaders).toBe(buildMiniAppSignHeaders)
    expect(legacy.buildMiniAppSignRaw).toBe(buildMiniAppSignRaw)
    expect(legacy.MINIAPP_SIGN_V2_ENVELOPE_PATTERN).toBe(MINIAPP_SIGN_V2_ENVELOPE_PATTERN)
    expect('ensureSignKey' in legacy).toBe(false)
    expect('SIGN_KEY_EXPIRY_SKEW_MS' in legacy).toBe(false)
    expect('requestSignKeyCredentials' in legacy).toBe(false)
  })
})
