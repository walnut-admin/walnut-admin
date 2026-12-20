/**
 * `buildSignV2RequestHeaders`（E2E 协议客户端 Sign v2）的固定向量与协议边界。
 *
 * Round12 C3 起 v1 验签已删除、v2 是唯一回退版（缺版本 / 未知版本 40112），协议客户端的已签名
 * 请求必须发 `X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>` + `X-Nonce` / `X-Timestamp`。这里用与实现
 * **独立的** Node crypto 推导（canonical 按协议文字手工拼、HKDF/HMAC 按 `@walnut/utils/sign-raw`
 * 的 purpose/epoch 规则重算）逐字节断言 canonical / body hash / kid / HMAC 与 4 个头；实现走样
 * （仍发 v1 裸 hex、body 扁平化、UA/ticketId/query 进错位置、匿名/双因子密钥域混用）都会红。
 */
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { buildSignV2RequestHeaders } from './sign-v2.ts'

const TIMESTAMP = 1797744000000
const NONCE = '0123456789abcdef0123456789abcdef'
const AES_KEY = 'e2e-unit-test-aes-key'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36'
const SESSION_KEY = Buffer.alloc(32, 7).toString('base64')
const EPOCH = Math.floor(TIMESTAMP / (12 * 60 * 60 * 1000))
const KID = `e${EPOCH}`

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** 按协议文字独立拼 canonical v2（不调用生产实现）。 */
function expectedRaw(fields: readonly string[]): string {
  return `v2\n${fields.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}\n`).join('')}`
}

function nodeHkdf(ikm: Buffer, salt: string, info: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', ikm, Buffer.from(salt, 'utf8'), Buffer.from(info, 'utf8'), 32),
  )
}

/** 服务端 `deriveSignV2*RequestKey` 的独立 Node crypto 复刻。 */
function nodeSignKey(sessionKey: string | null, epoch: number): Buffer {
  if (sessionKey !== null) {
    return nodeHkdf(
      createHash('sha256').update(Buffer.from(sessionKey, 'base64')).digest(),
      AES_KEY,
      `walnut-reqsign-v2:req:${epoch}`,
    )
  }
  const aesKeyBytes = Buffer.from(AES_KEY, 'utf8')
  return nodeHkdf(
    createHash('sha256').update(aesKeyBytes).digest(),
    AES_KEY,
    `walnut-reqsign-v2:anon:req:${epoch}`,
  )
}

function nodeSignature(raw: string, sessionKey: string | null, epoch: number): string {
  return createHmac('sha256', nodeSignKey(sessionKey, epoch)).update(raw, 'utf8').digest('hex')
}

describe('buildSignV2RequestHeaders：双因子（已登录）', () => {
  it('canonical / body hash / kid / HMAC / 4 个头与独立 Node 推导逐字节一致（含 query / ticketId / 中文 body）', () => {
    const body = { name: '中文', nested: { b: 2, a: 1 } }
    const wireBody = JSON.stringify(body)
    const ticketId = 'st_e2e-ticket'

    const result = buildSignV2RequestHeaders({
      method: 'post',
      routePath: '/system/demo?page=1&keyword=%E4%B8%AD',
      wireBody,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: UA,
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
      ticketId,
    })

    const bodySha256Hex = sha256Hex(wireBody)
    const raw = expectedRaw([
      'POST',
      '/system/demo',
      'page=1&keyword=%E4%B8%AD',
      'application/json',
      bodySha256Hex,
      String(TIMESTAMP),
      NONCE,
      KID,
      ticketId,
      UA,
    ])
    const signature = nodeSignature(raw, SESSION_KEY, EPOCH)

    expect(result.factor).toBe('dual-factor')
    expect(result.epoch).toBe(EPOCH)
    expect(result.kid).toBe(KID)
    expect(result.bodySha256Hex).toBe(bodySha256Hex)
    expect(result.raw).toBe(raw)
    expect(result.headers).toEqual({
      'X-Sign-Version': '2',
      'X-Sign': `v2.${KID}.${signature}`,
      'X-Timestamp': String(TIMESTAMP),
      'X-Nonce': NONCE,
    })
    // 信封必须是 v2.<kid>.<64hex>（v1 裸 hex 在 required 下会被 40112 拒）
    expect(result.headers['X-Sign']).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
  })

  it('不发送 v1 / 已退役 native 签名头', () => {
    const result = buildSignV2RequestHeaders({
      method: 'GET',
      routePath: '/auth/permissions',
      wireBody: null,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: UA,
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
    })

    expect(Object.keys(result.headers).sort()).toEqual([
      'X-Nonce',
      'X-Sign',
      'X-Sign-Version',
      'X-Timestamp',
    ])
  })
})

describe('buildSignV2RequestHeaders：匿名单因子（未登录）', () => {
  it('走 anon:req 域 key，与同一请求的双因子签名不同', () => {
    const common = {
      method: 'POST',
      routePath: '/auth/opaque/user/login/start',
      wireBody: JSON.stringify({ userName: 'e2e-user' }),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: UA,
      aesKey: AES_KEY,
    }
    const anon = buildSignV2RequestHeaders(common)
    const dual = buildSignV2RequestHeaders({ ...common, sessionKey: SESSION_KEY })

    expect(anon.factor).toBe('single-factor')
    expect(dual.factor).toBe('dual-factor')

    const raw = expectedRaw([
      'POST',
      '/auth/opaque/user/login/start',
      '',
      'application/json',
      sha256Hex(common.wireBody),
      String(TIMESTAMP),
      NONCE,
      KID,
      '',
      UA,
    ])
    expect(anon.raw).toBe(raw)
    expect(anon.headers['X-Sign']).toBe(`v2.${KID}.${nodeSignature(raw, null, EPOCH)}`)
    // 两把 key 的 info 域不同（anon:req vs req）→ 同 raw 也不能同签名
    expect(anon.headers['X-Sign']).not.toBe(dual.headers['X-Sign'])
    expect(anon.headers['X-Sign-Version']).toBe('2')
  })

  it('空字符串 sessionKey 视为未登录（不落进 dual 域）', () => {
    const result = buildSignV2RequestHeaders({
      method: 'GET',
      routePath: '/auth/permissions',
      wireBody: null,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: UA,
      aesKey: AES_KEY,
      sessionKey: '',
    })
    expect(result.factor).toBe('single-factor')
  })
})

describe('buildSignV2RequestHeaders：wire body 口径', () => {
  it('body 只以实际 wire 字节 SHA-256 进 canonical（不扁平化；键序 / 空白不同即不同）', () => {
    const sign = (wireBody: string) =>
      buildSignV2RequestHeaders({
        method: 'POST',
        routePath: '/system/demo',
        wireBody,
        timestamp: TIMESTAMP,
        nonce: NONCE,
        ua: UA,
        aesKey: AES_KEY,
        sessionKey: SESSION_KEY,
      })

    const flatKey = sign('{"a.b":1}')
    const nested = sign('{"a":{"b":1}}')
    expect(flatKey.bodySha256Hex).toBe(sha256Hex('{"a.b":1}'))
    expect(flatKey.bodySha256Hex).not.toBe(nested.bodySha256Hex)
    expect(flatKey.headers['X-Sign']).not.toBe(nested.headers['X-Sign'])

    const ordered = sign('{"a":1,"b":2}')
    const swapped = sign('{"b":2,"a":1}')
    const spaced = sign('{ "a": 1, "b": 2 }')
    expect(new Set([ordered.bodySha256Hex, swapped.bodySha256Hex, spaced.bodySha256Hex]).size).toBe(
      3,
    )
    expect(flatKey.raw).toContain(`\n64:${sha256Hex('{"a.b":1}')}\n`)
  })

  it('无 body：body hash = 空字节串 SHA-256，content-type 段为空串', () => {
    const result = buildSignV2RequestHeaders({
      method: 'GET',
      routePath: '/system/user/me',
      wireBody: null,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: UA,
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
    })

    expect(result.bodySha256Hex).toBe(sha256Hex(''))
    expect(result.raw).toBe(
      expectedRaw([
        'GET',
        '/system/user/me',
        '',
        '',
        sha256Hex(''),
        String(TIMESTAMP),
        NONCE,
        KID,
        '',
        UA,
      ]),
    )
    // 字段顺序：method, path, query(空), content-type(空), bodySha256Hex, ...
    expect(result.headers['X-Sign']).toBe(
      `v2.${KID}.${nodeSignature(result.raw, SESSION_KEY, EPOCH)}`,
    )
  })
})

describe('buildSignV2RequestHeaders：query / ticketId / path 边界', () => {
  it('query 按原文进 canonical（不重编码）；空 routePath 回落 `/`；显式空 query 保留尾随 `?`', () => {
    const query = buildSignV2RequestHeaders({
      method: 'GET',
      routePath: '/system/log?page=1&keyword=%E4%B8%AD',
      wireBody: null,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: UA,
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
    })
    expect(query.raw.split('\n')[3]).toBe('24:page=1&keyword=%E4%B8%AD')

    const root = buildSignV2RequestHeaders({
      method: 'GET',
      routePath: '',
      wireBody: null,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: UA,
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
    })
    expect(root.raw.split('\n')[2]).toBe('1:/')

    const bareQuestion = buildSignV2RequestHeaders({
      method: 'GET',
      routePath: '/system/log?',
      wireBody: null,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: UA,
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
    })
    expect(bareQuestion.raw.split('\n')[3]).toBe('0:')
  })

  it('ticketId 原值进 canonical：带票 / 不带票的 raw 与签名不同', () => {
    const base = {
      method: 'POST',
      routePath: '/system/user/mfa/totp/unbind',
      wireBody: '{}',
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: UA,
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
    }
    const withoutTicket = buildSignV2RequestHeaders(base)
    const withTicket = buildSignV2RequestHeaders({ ...base, ticketId: 'st_abc.def' })

    // canonical 字段顺序：method / path / query / content-type / bodySha / timestamp / nonce / kid /
    // ticketId / ua —— 行号 0 是 `v2` 首行。
    expect(withoutTicket.raw.split('\n')[9]).toBe('0:')
    expect(withTicket.raw.split('\n')[9]).toBe('10:st_abc.def')
    expect(withTicket.raw).not.toBe(withoutTicket.raw)
    expect(withTicket.headers['X-Sign']).not.toBe(withoutTicket.headers['X-Sign'])
    expect(withTicket.headers['X-Sign']).toBe(
      `v2.${KID}.${nodeSignature(withTicket.raw, SESSION_KEY, EPOCH)}`,
    )
  })

  it('ua 原文进 canonical（中文 / 竖线不做转义）', () => {
    const ua = 'Custom-UA/1.0 中文 | with pipes'
    const result = buildSignV2RequestHeaders({
      method: 'GET',
      routePath: '/x',
      wireBody: null,
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua,
      aesKey: AES_KEY,
      sessionKey: SESSION_KEY,
    })
    expect(result.raw.endsWith(`\n${Buffer.byteLength(ua, 'utf8')}:${ua}\n`)).toBe(true)
  })
})
