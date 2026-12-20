import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { buildSignV2Raw } from '@walnut/utils/sign-raw'

import { signBrowserSessionV2 } from './request'

const TIMESTAMP = 1797744000000
const NONCE = '0123456789abcdef0123456789abcdef'
const AES_KEY = 'unit-test-aes-key'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36'
const SESSION_KEY = Buffer.alloc(32, 7).toString('base64')
const EPOCH = Math.floor(TIMESTAMP / (12 * 60 * 60 * 1000))
const KID = `e${EPOCH}`

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex')

function nodeHkdf(ikm: Buffer, salt: string, info: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', ikm, Buffer.from(salt, 'utf8'), Buffer.from(info, 'utf8'), 32),
  )
}

function nodeDualKey(epoch: number): Buffer {
  return nodeHkdf(
    createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest(),
    AES_KEY,
    `walnut-reqsign-v2:req:${epoch}`,
  )
}

function nodeAnonKey(epoch: number): Buffer {
  return nodeHkdf(
    createHash('sha256').update(Buffer.from(AES_KEY, 'utf8')).digest(),
    AES_KEY,
    `walnut-reqsign-v2:anon:req:${epoch}`,
  )
}

describe('signBrowserSessionV2：双因子请求（已登录）', () => {
  it('canonical / body hash / kid / HMAC 与 Node crypto 逐字节一致（含 Date/NaN/undefined/数组）', async () => {
    const body = {
      name: '中文',
      nested: { b: 2, a: 1 },
      nan: Number.NaN,
      at: new Date('2026-12-20T00:00:00.000Z'),
      undef: undefined,
      list: [1, undefined, null, true],
    }
    const wire = JSON.stringify(body)

    const result = await signBrowserSessionV2(
      {
        method: 'post',
        path: '/system/demo',
        query: 'page=1&keyword=%E4%B8%AD',
        body,
      },
      { aesKey: AES_KEY, sessionKey: SESSION_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )

    expect(result.factor).toBe('dual-factor')
    expect(result.epoch).toBe(EPOCH)
    expect(result.kid).toBe(KID)
    expect(result.bodySha256Hex).toBe(sha256(wire))
    expect(result.contentType).toBe('application/json')

    const expectedRaw = buildSignV2Raw({
      method: 'POST',
      path: '/system/demo',
      query: 'page=1&keyword=%E4%B8%AD',
      contentType: 'application/json',
      bodySha256Hex: sha256(wire),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: KID,
      ua: UA,
    })
    expect(result.raw).toBe(expectedRaw)

    const expectedSignature = createHmac('sha256', nodeDualKey(EPOCH))
      .update(expectedRaw)
      .digest('hex')
    expect(result.signature).toBe(expectedSignature)
    expect(result.headers).toEqual({
      'X-Sign-Version': '2',
      'X-Sign': `v2.${KID}.${expectedSignature}`,
      'X-Timestamp': String(TIMESTAMP),
      'X-Nonce': NONCE,
    })
    // 不发送旧头（v1 / 旧 native signKey）
    expect(result.headers).not.toHaveProperty('X-Sign-Mode')
    expect(result.headers).not.toHaveProperty('X-Sign-Key-Id')
  })

  it('空 body：hash 为空字节串 SHA-256，content-type 空串，canonical 对应段为 `0:`', async () => {
    const result = await signBrowserSessionV2(
      { method: 'GET', path: '/system/user/me' },
      { aesKey: AES_KEY, sessionKey: SESSION_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )
    expect(result.bodySha256Hex).toBe(sha256(''))
    expect(result.contentType).toBe('')
    // 字段顺序：method, path, query(空), content-type(空), bodySha256Hex, ...
    expect(result.raw).toContain(`\n0:\n0:\n64:${sha256('')}\n`)
  })

  it('p2-5 反例：`{"a.b":1}` 与 `{"a":{"b":1}}` 的 body hash / 签名不同', async () => {
    const sign = (body: string) =>
      signBrowserSessionV2(
        {
          method: 'POST',
          path: '/system/demo',
          body,
          headers: { 'Content-Type': 'application/json' },
        },
        { aesKey: AES_KEY, sessionKey: SESSION_KEY },
        { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
      )
    const flat = await sign('{"a.b":1}')
    const nested = await sign('{"a":{"b":1}}')
    expect(flat.bodySha256Hex).not.toBe(nested.bodySha256Hex)
    expect(flat.signature).not.toBe(nested.signature)
    // 字符串 JSON body 按原样字节发送，不重新序列化 / 不加引号。
    expect(flat.bodySha256Hex).toBe(sha256('{"a.b":1}'))
    expect(flat.raw).toContain(`\n64:${sha256('{"a.b":1}')}\n`)
  })

  it('键序 / 空白不同 → 签名不同（签实际 wire）', async () => {
    const sign = (body: string) =>
      signBrowserSessionV2(
        {
          method: 'POST',
          path: '/x',
          body,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
        { aesKey: AES_KEY, sessionKey: SESSION_KEY },
        { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
      )
    const a = await sign('{"a":1,"b":2}')
    const b = await sign('{"b":2,"a":1}')
    const c = await sign('{ "a": 1, "b": 2 }')
    expect(new Set([a.signature, b.signature, c.signature]).size).toBe(3)
  })

  it('字符串 body / 数组 / 数字 / 布尔 / null / 空串边界与 wire 一致', async () => {
    const sign = (body: unknown) =>
      signBrowserSessionV2(
        { method: 'POST', path: '/x', body },
        { aesKey: AES_KEY, sessionKey: SESSION_KEY },
        { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
      )

    expect((await sign([1, 2, { a: null }])).bodySha256Hex).toBe(
      sha256(JSON.stringify([1, 2, { a: null }])),
    )
    expect((await sign(42)).bodySha256Hex).toBe(sha256('42'))
    expect((await sign(false)).bodySha256Hex).toBe(sha256('false'))
    // null / 空串 = 无 body
    expect((await sign(null)).bodySha256Hex).toBe(sha256(''))
    expect((await sign('')).bodySha256Hex).toBe(sha256(''))
    // {a: undefined} 在 wire 上就是 `{}`
    expect((await sign({ a: undefined })).bodySha256Hex).toBe(sha256('{}'))
  })

  it('不支持的表单 / 二进制 / 非 JSON content-type：明确抛错，不静默签空 body', async () => {
    const sign = (body: unknown, headers?: Record<string, string>) =>
      signBrowserSessionV2(
        { method: 'POST', path: '/x', body, ...(headers ? { headers } : {}) },
        { aesKey: AES_KEY, sessionKey: SESSION_KEY },
        { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
      )

    await expect(sign(new FormData())).rejects.toThrow(/FormData|not supported/)
    await expect(sign(new URLSearchParams({ a: '1' }))).rejects.toThrow(/not supported/)
    await expect(sign(new Uint8Array([1, 2, 3]))).rejects.toThrow(/not supported/)
    await expect(sign('not-json')).rejects.toThrow(/valid JSON/)
    await expect(sign({ a: 1 }, { 'Content-Type': 'text/plain' })).rejects.toThrow(
      /application\/json/,
    )
    await expect(sign({ big: 1n })).rejects.toThrow(/not JSON-serializable/)
  })

  it('wireBody 与 body 两条输入路径产出一致（请求层预归一场景）', async () => {
    const body = { z: [1, 2], a: '中文' }
    const wire = JSON.stringify(body)
    const fromBody = await signBrowserSessionV2(
      { method: 'POST', path: '/x', body },
      { aesKey: AES_KEY, sessionKey: SESSION_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )
    const fromWire = await signBrowserSessionV2(
      {
        method: 'POST',
        path: '/x',
        body,
        wireBody: wire,
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      },
      { aesKey: AES_KEY, sessionKey: SESSION_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )
    expect(fromWire.raw).toBe(fromBody.raw)
    expect(fromWire.signature).toBe(fromBody.signature)
  })

  it('x-Sign-Ticket 原值进入 canonical 的 ticketId 并改变 HMAC', async () => {
    const base = {
      method: 'POST' as const,
      path: '/system/user/password',
      body: { newPassword: 'x' },
    }
    const without = await signBrowserSessionV2(
      base,
      { aesKey: AES_KEY, sessionKey: SESSION_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )
    const withTicket = await signBrowserSessionV2(
      { ...base, headers: { 'X-Sign-Ticket': 'st_abc.def-GH_1' } },
      { aesKey: AES_KEY, sessionKey: SESSION_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )
    expect(withTicket.ticketId).toBe('st_abc.def-GH_1')
    expect(withTicket.raw).toContain('\n15:st_abc.def-GH_1\n')
    expect(withTicket.signature).not.toBe(without.signature)
  })

  it('query 合并与 path 自带 query 同口径；UA 参与 canonical', async () => {
    const one = await signBrowserSessionV2(
      { method: 'GET', path: '/x?page=1', query: 'size=10' },
      { aesKey: AES_KEY, sessionKey: SESSION_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )
    expect(one.raw).toContain('\n14:page=1&size=10\n')
    const otherUa = await signBrowserSessionV2(
      { method: 'GET', path: '/x?page=1', query: 'size=10' },
      { aesKey: AES_KEY, sessionKey: SESSION_KEY },
      { ua: 'another-ua', timestamp: TIMESTAMP, nonce: NONCE },
    )
    expect(otherUa.raw).not.toBe(one.raw)
    expect(otherUa.signature).not.toBe(one.signature)
  })
})

describe('signBrowserSessionV2：单因子匿名请求（未登录）', () => {
  it('无 sessionKey → anon:req info；与 Node crypto 一致且与双因子域隔离', async () => {
    const result = await signBrowserSessionV2(
      { method: 'POST', path: '/auth/opaque/login/start', body: { userName: 'admin' } },
      { aesKey: AES_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )
    expect(result.factor).toBe('single-factor')
    const expectedSignature = createHmac('sha256', nodeAnonKey(EPOCH))
      .update(result.raw)
      .digest('hex')
    expect(result.signature).toBe(expectedSignature)
    // 同 raw / 同 epoch 下，双因子 key 算出的签名不同（purpose 域隔离）。
    const dual = createHmac('sha256', nodeDualKey(EPOCH)).update(result.raw).digest('hex')
    expect(result.signature).not.toBe(dual)
    // 不是 v1 的单因子 HMAC(raw, aesKey)
    const v1 = createHmac('sha256', AES_KEY).update(result.raw).digest('hex')
    expect(result.signature).not.toBe(v1)
  })

  it('空 aesKey 拒绝（不产空签）', async () => {
    await expect(
      signBrowserSessionV2(
        { method: 'GET', path: '/' },
        { aesKey: '' },
        { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
      ),
    ).rejects.toThrow(/aesKey/)
  })
})

describe('sign v2 golden vector（跨端固定向量；server sign-v2.spec.ts 断言同一组值）', () => {
  const GOLDEN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36'
  const GOLDEN_RAW =
    'v2\n4:POST\n12:/system/demo\n24:page=1&keyword=%E4%B8%AD\n16:application/json\n' +
    '64:db1e1d174330db0f00974178407b16d090326f28edd3798338fe91c275dc5466\n' +
    '13:1797744000000\n32:0123456789abcdef0123456789abcdef\n6:e41614\n7:st_unit\n' +
    '72:Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36\n'

  it('canonical / kid / HMAC 与固定向量逐字节一致', async () => {
    const result = await signBrowserSessionV2(
      {
        method: 'POST',
        path: '/system/demo',
        query: 'page=1&keyword=%E4%B8%AD',
        body: { a: 1, b: '中文' },
        headers: { 'Content-Type': 'application/json', 'X-Sign-Ticket': 'st_unit' },
      },
      { aesKey: 'unit-test-aes-key', sessionKey: Buffer.alloc(32, 7).toString('base64') },
      {
        ua: GOLDEN_UA,
        timestamp: 1797744000000,
        nonce: '0123456789abcdef0123456789abcdef',
      },
    )

    expect(result.epoch).toBe(41614)
    expect(result.kid).toBe('e41614')
    expect(result.bodySha256Hex).toBe(
      'db1e1d174330db0f00974178407b16d090326f28edd3798338fe91c275dc5466',
    )
    expect(result.raw).toBe(GOLDEN_RAW)
    expect(result.signature).toBe(
      '741ca71803f1396477f7d0e81b6e56e9fc5cd99cd1e5c306ccd2e9cba7d3a3fd',
    )
    expect(result.headers['X-Sign']).toBe(
      'v2.e41614.741ca71803f1396477f7d0e81b6e56e9fc5cd99cd1e5c306ccd2e9cba7d3a3fd',
    )
  })
})
