import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { deriveAdminSignKey, hkdfSha256 } from '@walnut/sign-sdk'
import { buildSignRaw } from '@walnut/sign-sdk/sign-raw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildMiniAppSignHeaders,
  buildMiniAppSignRaw,
  generateMiniAppSignNonce,
  MINIAPP_SIGN_HEX_PATTERN,
} from './browser-sign'

/**
 * Round6 浏览器式签名向量（miniapp）：
 * - raw 与 server `buildSignRaw` / admin 同一口径，UA 固定 `MINIAPP_SIGN_UA`；
 * - 双因子 key = HKDF-SHA256(SHA256(base64decode(sessionKey)), aesKey, hkdfInfo)；
 * - 头只有 X-Sign（裸 64 hex）/ X-Nonce / X-Timestamp；无 X-Sign-Mode / X-Sign-Key-Id；
 * - 纯 JS HKDF 与 Node `hkdfSync` 对拍（证明无 crypto.subtle 也能签）。
 */

const FIXED_TIMESTAMP = 1_700_000_000_000
const FIXED_NONCE = '0123456789abcdef0123456789abcdef'
const SESSION_KEY = Buffer.alloc(32, 9).toString('base64')
const AES_KEY = Buffer.alloc(32, 3).toString('base64url')
const HKDF_INFO = 'walnut-admin-api-sign-v1'

function nodeDeriveKey(sessionKey = SESSION_KEY, aesKey = AES_KEY, hkdfInfo = HKDF_INFO): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      createHash('sha256').update(Buffer.from(sessionKey, 'base64')).digest(),
      Buffer.from(aesKey, 'utf8'),
      Buffer.from(hkdfInfo, 'utf8'),
      32,
    ),
  )
}

function nodeSign(
  raw: string,
  sessionKey = SESSION_KEY,
  aesKey = AES_KEY,
  info = HKDF_INFO,
): string {
  return createHmac('sha256', nodeDeriveKey(sessionKey, aesKey, info))
    .update(raw, 'utf8')
    .digest('hex')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('buildMiniAppSignRaw（与服务端 buildSignRaw / admin 同口径）', () => {
  it('path + 扁平化 body + 固定 MINIAPP_SIGN_UA', () => {
    const raw = buildMiniAppSignRaw(
      { method: 'POST', url: '/auth/wechat/status', data: { a: 1, b: '中文' } },
      FIXED_TIMESTAMP,
      FIXED_NONCE,
    )
    expect(raw).toBe(
      'POST|/auth/wechat/status|a=1&b=中文|timestamp=1700000000000|nonce=0123456789abcdef0123456789abcdef|ua=walnut-miniapp',
    )
    expect(raw).toBe(
      buildSignRaw({
        method: 'POST',
        path: '/auth/wechat/status',
        body: { a: 1, b: '中文' },
        timestamp: FIXED_TIMESTAMP,
        nonce: FIXED_NONCE,
        ua: 'walnut-miniapp',
      }),
    )
  })

  it('url 自带 query 拆到 path / query，显式 query 按 & 合并', () => {
    const request = { method: 'get', url: '/x?y=1', query: 'a=1&b=x%20y' }
    const raw = buildMiniAppSignRaw(request, FIXED_TIMESTAMP, FIXED_NONCE)
    expect(raw.split('|')[1]).toBe('/x?y=1&a=1&b=x%20y')
    expect(raw.split('|')[2]).toBe('')
    expect(raw.endsWith('|ua=walnut-miniapp')).toBe(true)
  })

  it('字符串 body 按 JSON 解析（axios 重放 data 可能已序列化）', () => {
    expect(
      buildMiniAppSignRaw(
        { method: 'POST', url: '/x', data: '{"a":1}' },
        FIXED_TIMESTAMP,
        FIXED_NONCE,
      ),
    ).toBe(
      'POST|/x|a=1|timestamp=1700000000000|nonce=0123456789abcdef0123456789abcdef|ua=walnut-miniapp',
    )
  })
})

describe('纯 JS HKDF / 双因子 key（无 crypto.subtle 也能签）', () => {
  it('deriveAdminSignKey 与 Node hkdfSync 逐字节一致（ikm=SHA256(base64decode(sessionKey))）', () => {
    const expected = nodeDeriveKey()
    expect(Buffer.from(deriveAdminSignKey(SESSION_KEY, AES_KEY, HKDF_INFO)).toString('hex')).toBe(
      expected.toString('hex'),
    )
    // 显式 hkdfSha256 入口使用同一 ikm / salt / info：与 admin / server 向量对齐。
    const ikm = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
    expect(
      Buffer.from(
        hkdfSha256(
          new Uint8Array(ikm),
          Buffer.from(AES_KEY, 'utf8'),
          Buffer.from(HKDF_INFO, 'utf8'),
          32,
        ),
      ).toString('hex'),
    ).toBe(expected.toString('hex'))
  })

  it('无 crypto.subtle（模拟小程序）时 buildMiniAppSignHeaders 仍产出 Node 同向量', async () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (target: Uint8Array) => {
        target.set(randomBytes(target.length))
        return target
      },
    })
    const headers = await buildMiniAppSignHeaders({
      method: 'POST',
      url: '/auth/wechat/status',
      data: { a: 1, b: '中文' },
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
      hkdfInfo: HKDF_INFO,
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })
    const raw = buildMiniAppSignRaw(
      { method: 'POST', url: '/auth/wechat/status', data: { a: 1, b: '中文' } },
      FIXED_TIMESTAMP,
      FIXED_NONCE,
    )
    expect(headers['X-Sign']).toBe(nodeSign(raw))
    expect(headers['X-Sign']).toMatch(MINIAPP_SIGN_HEX_PATTERN)
    expect(headers['X-Sign']).toHaveLength(64)
    expect(headers['X-Nonce']).toBe(FIXED_NONCE)
    expect(headers['X-Timestamp']).toBe(String(FIXED_TIMESTAMP))
  })
})

describe('buildMiniAppSignHeaders（浏览器式三头）', () => {
  it('只发 X-Sign / X-Nonce / X-Timestamp；无 X-Sign-Mode / X-Sign-Key-Id，裸 hex 不是 v1.', async () => {
    const headers = await buildMiniAppSignHeaders({
      method: 'POST',
      url: '/auth/wechat/status',
      data: { a: 1, b: '中文' },
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
      hkdfInfo: HKDF_INFO,
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })
    expect(Object.keys(headers).sort()).toEqual(['X-Nonce', 'X-Sign', 'X-Timestamp'])
    expect(headers).not.toHaveProperty('X-Sign-Mode')
    expect(headers).not.toHaveProperty('X-Sign-Key-Id')
    expect(headers['X-Sign'].startsWith('v1.')).toBe(false)
    expect(headers['X-Sign']).toBe(
      nodeSign(
        buildMiniAppSignRaw(
          { method: 'POST', url: '/auth/wechat/status', data: { a: 1, b: '中文' } },
          FIXED_TIMESTAMP,
          FIXED_NONCE,
        ),
      ),
    )
  })

  it('缺省 hkdfInfo 用服务端默认 walnut-admin-api-sign-v1；自定义 hkdfInfo 会改变签名', async () => {
    const base = await buildMiniAppSignHeaders({
      method: 'GET',
      url: '/x',
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })
    const custom = await buildMiniAppSignHeaders({
      method: 'GET',
      url: '/x',
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
      hkdfInfo: 'custom-info',
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })
    expect(base['X-Sign']).toBe(
      nodeSign(
        'GET|/x||timestamp=1700000000000|nonce=0123456789abcdef0123456789abcdef|ua=walnut-miniapp',
      ),
    )
    expect(custom['X-Sign']).not.toBe(base['X-Sign'])
    expect(custom['X-Sign']).toBe(
      nodeSign(
        'GET|/x||timestamp=1700000000000|nonce=0123456789abcdef0123456789abcdef|ua=walnut-miniapp',
        SESSION_KEY,
        AES_KEY,
        'custom-info',
      ),
    )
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
    expect(headers['X-Sign']).toMatch(MINIAPP_SIGN_HEX_PATTERN)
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
    expect('ensureSignKey' in legacy).toBe(false)
    expect('SIGN_KEY_EXPIRY_SKEW_MS' in legacy).toBe(false)
    expect('requestSignKeyCredentials' in legacy).toBe(false)
  })
})
