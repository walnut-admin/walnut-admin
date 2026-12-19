import type { SignableRequest, SignatureContext } from './types'
import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { hmacSha256Hex } from './hmac-sha256'
import { buildRequestRaw, createRequestSigner } from './request-signer'
import { buildSignRaw, MINIAPP_SIGN_UA } from './sign-raw'

const TIMESTAMP = 1_760_000_000_000
const NONCE = 'f'.repeat(32)

describe('buildRequestRaw', () => {
  it('path/query 归一 + JSON body 归一 + ua 段', () => {
    expect(
      buildRequestRaw(
        {
          method: 'post',
          path: '/system/user/me?b=2',
          query: 'a=1',
          body: '{"b":{"d":4,"c":3},"a":1}',
        },
        { timestamp: TIMESTAMP, nonce: NONCE },
        MINIAPP_SIGN_UA,
      ),
    ).toBe(
      [
        'POST',
        '/system/user/me?b=2&a=1',
        'a=1&b.c=3&b.d=4',
        `timestamp=${TIMESTAMP}`,
        `nonce=${NONCE}`,
        `ua=${MINIAPP_SIGN_UA}`,
      ].join('|'),
    )
  })
})

describe('wire JSON 归一（与服务端 req.body 对拍）', () => {
  it('对象 body 的 undefined/NaN/Date 按 JSON.stringify 后与服务端 buildSignRaw 同 raw', () => {
    const body = {
      a: 1,
      opt: undefined,
      n: Number.NaN,
      at: new Date('2026-01-01T00:00:00.000Z'),
    }
    const clientRaw = buildRequestRaw(
      { method: 'post', path: '/x', body },
      { timestamp: TIMESTAMP, nonce: NONCE },
      MINIAPP_SIGN_UA,
    )
    // 服务端 express.json() 看到的正是 wire JSON.parse 后的 req.body。
    const serverRaw = buildSignRaw({
      method: 'POST',
      path: '/x',
      body: JSON.parse(JSON.stringify(body)),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      ua: MINIAPP_SIGN_UA,
    })

    expect(clientRaw).toBe(serverRaw)
    expect(clientRaw.split('|')[2]).toBe('a=1&at=2026-01-01T00:00:00.000Z&n=null')
  })

  it('数组 body 的稀疏/undefined/NaN 与 wire 对齐；非 JSON 字符串体不抛错', () => {
    const arrayBody = [1, undefined, Number.NaN]
    const clientRaw = buildRequestRaw(
      { method: 'POST', path: '/x', body: arrayBody },
      { timestamp: TIMESTAMP, nonce: NONCE },
      MINIAPP_SIGN_UA,
    )
    expect(clientRaw.split('|')[2]).toBe('[0]=1&[1]=null&[2]=null')
    expect(
      buildRequestRaw(
        { method: 'POST', path: '/x', body: 'not-json' },
        { timestamp: TIMESTAMP, nonce: NONCE },
        MINIAPP_SIGN_UA,
      ).split('|')[2],
    ).toBe('=not-json')
  })

  it('path 尾随 ? 与显式 query 合并后保留问号（服务端 req.url 口径）', () => {
    expect(
      buildRequestRaw(
        { method: 'GET', path: '/x?', query: 'a=1' },
        { timestamp: TIMESTAMP, nonce: NONCE },
        MINIAPP_SIGN_UA,
      ).split('|')[1],
    ).toBe('/x?&a=1')
  })
})

describe('createRequestSigner（keyProvider + signer 端口）', () => {
  it('默认 HMAC-SHA256：每次重新解析 key / 时钟 / nonce，不缓存', async () => {
    let keyVersion = 0
    let tick = 0
    const keyProvider = vi.fn((_request: SignableRequest, _context: SignatureContext) => {
      keyVersion += 1
      return `key-${keyVersion}`
    })
    const sign = createRequestSigner({
      keyProvider,
      ua: MINIAPP_SIGN_UA,
      now: () => TIMESTAMP + tick,
      nonce: () => NONCE,
    })

    const first = await sign({ method: 'GET', path: '/a' })
    tick = 1
    const second = await sign({ method: 'GET', path: '/a' })

    expect(keyProvider).toHaveBeenCalledTimes(2)
    expect(keyProvider.mock.calls[0]?.[1]).toEqual({ timestamp: TIMESTAMP, nonce: NONCE })
    expect(keyProvider.mock.calls[1]?.[1]).toEqual({ timestamp: TIMESTAMP + 1, nonce: NONCE })
    expect(first.signature).toBe(
      createHmac('sha256', 'key-1').update(first.raw, 'utf8').digest('hex'),
    )
    expect(second.signature).toBe(
      createHmac('sha256', 'key-2').update(second.raw, 'utf8').digest('hex'),
    )
    expect(first.signature).not.toBe(second.signature)
    expect(first.raw).not.toBe(second.raw)
  })

  it('uA 支持函数形式；keyProvider 可异步；signer 可替换', async () => {
    const sign = createRequestSigner({
      keyProvider: async () => ({ label: 'async-key' }),
      ua: (request) => `ua:${request.path}`,
      now: () => TIMESTAMP,
      nonce: () => NONCE,
      signer: async (raw, key) => `${key.label}:${raw.length}:${raw.split('|')[5]}`,
    })

    const result = await sign({ method: 'GET', path: '/ua-test' })
    expect(result.raw).toContain('|ua=ua:/ua-test')
    expect(result.signature).toBe(`async-key:${result.raw.length}:ua=ua:/ua-test`)
  })

  it('buildRaw 可替换（保持默认 raw 口径可单独用 buildRequestRaw）', async () => {
    const sign = createRequestSigner({
      keyProvider: () => 'k',
      ua: MINIAPP_SIGN_UA,
      now: () => TIMESTAMP,
      nonce: () => NONCE,
      buildRaw: (request, context, ua) =>
        `${request.method}|${request.path}|${context.timestamp}|${context.nonce}|${ua}`,
      signer: (raw, key) => `${key}:${raw}`,
    })

    const result = await sign({ method: 'POST', path: '/custom' })
    expect(result.raw).toBe(`POST|/custom|${TIMESTAMP}|${NONCE}|${MINIAPP_SIGN_UA}`)
    expect(result.signature).toBe(`k:${result.raw}`)
    expect(result.timestamp).toBe(TIMESTAMP)
    expect(result.nonce).toBe(NONCE)
  })

  it('签名器返回 Promise 时也正确等待', async () => {
    const sign = createRequestSigner({
      keyProvider: () => 'key',
      ua: 'ua',
      now: () => 1,
      nonce: () => NONCE,
      signer: async (raw, key) => hmacSha256Hex(raw, key),
    })
    const result = await sign({ method: 'GET', path: '/x' })
    expect(result.signature).toBe(hmacSha256Hex(result.raw, 'key'))
  })
})
