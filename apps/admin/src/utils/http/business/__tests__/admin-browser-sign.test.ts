import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { buildSignV2Raw, signV2EpochForTimestamp, splitPathAndQuery } from '@walnut/sign-sdk'
import { describe, expect, it } from 'vitest'
import { AxiosQsParamsSerializer } from '../../params'
import { signAdminBrowserRequest, toAdminSignableRequest } from '../admin-browser-sign'

const TIMESTAMP = 1_760_000_000_000
const NONCE = 'e'.repeat(32)
const UA = 'Mozilla/5.0 AdminParity'
const AES_KEY = 'aes-key-测试'
const SESSION_KEY = Buffer.from('session-key-bytes-0123456789abcdef', 'utf8').toString('base64')
const EPOCH = signV2EpochForTimestamp(TIMESTAMP)
const KID = `e${EPOCH}`

interface AdminConfigCase {
  method: string
  url: string
  params?: Record<string, unknown>
  data?: unknown
}

/** 模拟服务端 v2 canonical：wire URL（url query + params）与「实际发送的 body 字节」SHA-256。 */
function serverV2Raw(config: AdminConfigCase, headers: Record<string, string> = {}): string {
  const paramsStr = config.params === undefined ? '' : AxiosQsParamsSerializer(config.params)
  const { path, query: urlQuery } = splitPathAndQuery(config.url)
  const wireQuery =
    paramsStr === '' ? urlQuery : urlQuery === undefined ? paramsStr : `${urlQuery}&${paramsStr}`
  const wireBody =
    config.data === undefined || config.data === null || config.data === ''
      ? null
      : typeof config.data === 'string'
        ? config.data
        : JSON.stringify(config.data)
  const ticketEntry = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === 'x-sign-ticket',
  )

  return buildSignV2Raw({
    method: config.method,
    path: path || '/',
    ...(wireQuery === undefined ? {} : { query: wireQuery }),
    ...(wireBody === null ? {} : { contentType: 'application/json' }),
    bodySha256Hex: createHash('sha256')
      .update(wireBody ?? '', 'utf8')
      .digest('hex'),
    timestamp: TIMESTAMP,
    nonce: NONCE,
    kid: KID,
    ...(ticketEntry === undefined ? {} : { ticketId: ticketEntry[1] }),
    ua: UA,
  })
}

const nodeHmacV2 = (raw: string, dual: boolean): string => {
  const info = dual ? `walnut-reqsign-v2:req:${EPOCH}` : `walnut-reqsign-v2:anon:req:${EPOCH}`
  let key: Buffer
  if (dual) {
    key = Buffer.from(
      hkdfSync(
        'sha256',
        createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest(),
        Buffer.from(AES_KEY, 'utf8'),
        Buffer.from(info, 'utf8'),
        32,
      ),
    )
  } else {
    const aes = Buffer.from(AES_KEY, 'utf8')
    key = Buffer.from(
      hkdfSync(
        'sha256',
        createHash('sha256').update(aes).digest(),
        aes,
        Buffer.from(info, 'utf8'),
        32,
      ),
    )
  }
  return createHmac('sha256', key).update(raw, 'utf8').digest('hex')
}

describe('admin 浏览器 Sign v2 ↔ SDK ↔ 服务端同 canonical', () => {
  it('path 自带 query、params、尾随 ?、对象 body 与 server v2 canonical 逐字节一致', async () => {
    const cases: AdminConfigCase[] = [
      {
        method: 'POST',
        url: '/system/user/me?b=2',
        params: { a: 1, b: 'x y', skip: undefined },
        data: { b: { d: 4, c: 3 }, a: 1 },
      },
      { method: 'GET', url: '/x?', params: { a: 1 } },
      { method: 'GET', url: '/x?' },
      { method: 'GET', url: '/x', params: { a: undefined } },
      { method: 'DELETE', url: '/x', params: { ids: ['a', 'b'] } },
    ]

    for (const config of cases) {
      const result = await signAdminBrowserRequest(
        config,
        { aesKey: AES_KEY },
        { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
      )
      const raw = serverV2Raw(config)
      expect(result.factor).toBe('single-factor')
      expect(result.kid).toBe(KID)
      expect(result.version).toBe('2')
      expect(result.raw).toBe(raw)
      expect(result.signature).toBe(nodeHmacV2(raw, false))
      expect(result.headers).toEqual({
        'X-Sign-Version': '2',
        'X-Sign': `v2.${KID}.${result.signature}`,
        'X-Nonce': NONCE,
        'X-Timestamp': String(TIMESTAMP),
      })
      // 不再发送旧头 / v1 裸 hex
      expect(result.headers).not.toHaveProperty('X-Sign-Mode')
      expect(result.headers).not.toHaveProperty('X-Sign-Key-Id')
    }
  })

  it('body 的 undefined / NaN / Date 按实际 wire JSON 字节取 SHA-256（不扁平化；旧实现会签出不存在于 wire 的字段）', async () => {
    const config: AdminConfigCase = {
      method: 'POST',
      url: '/x',
      data: {
        a: 1,
        opt: undefined,
        n: Number.NaN,
        at: new Date('2026-01-01T00:00:00.000Z'),
      },
    }
    const result = await signAdminBrowserRequest(
      config,
      { aesKey: AES_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )

    const wire = JSON.stringify(config.data)
    expect(wire).toBe('{"a":1,"n":null,"at":"2026-01-01T00:00:00.000Z"}')
    expect(result.raw).toBe(serverV2Raw(config))
    expect(result.raw).toContain(`64:${createHash('sha256').update(wire, 'utf8').digest('hex')}\n`)
    expect(result.raw).not.toContain('a=1')
  })

  it('jSON 字符串 body 与对象 body 得到相同 canonical（按原样字节，不二次 stringify）；非 JSON 字符串 body 明确拒绝', async () => {
    const objectConfig: AdminConfigCase = { method: 'POST', url: '/x', data: { a: 1 } }
    const stringConfig: AdminConfigCase = { method: 'POST', url: '/x', data: '{"a":1}' }
    const fromObject = await signAdminBrowserRequest(
      objectConfig,
      { aesKey: AES_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )
    const fromString = await signAdminBrowserRequest(
      stringConfig,
      { aesKey: AES_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )
    expect(fromString.raw).toBe(fromObject.raw)
    expect(fromString.signature).toBe(fromObject.signature)

    // v2 只签 JSON / 空 body：非 JSON 字符串 body 明确 prepare 失败（不再静默签扁平串）。
    await expect(
      signAdminBrowserRequest(
        { method: 'POST', url: '/x', data: 'plain-text-body' },
        { aesKey: AES_KEY },
        { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
      ),
    ).rejects.toThrow(/valid JSON/)
  })

  it('双因子：HKDF(sha256(sessionKey), aesKey, "walnut-reqsign-v2:req:<epoch>") + HMAC 与服务端同公式对拍', async () => {
    const config: AdminConfigCase = {
      method: 'POST',
      url: '/x?y=1',
      params: { a: 1 },
      data: { p: 1 },
    }
    const result = await signAdminBrowserRequest(
      config,
      { aesKey: AES_KEY, sessionKey: SESSION_KEY, hkdfInfo: 'ignored-in-v2' },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )
    const raw = serverV2Raw(config)

    expect(result.factor).toBe('dual-factor')
    expect(result.raw).toBe(raw)
    expect(result.signature).toBe(nodeHmacV2(raw, true))
    expect(result.signature).not.toBe(nodeHmacV2(raw, false))
    // epoch 轮换：同一请求换 timestamp（下一 epoch）签名不同。
    const next = await signAdminBrowserRequest(
      config,
      { aesKey: AES_KEY, sessionKey: SESSION_KEY },
      { ua: UA, timestamp: TIMESTAMP + 12 * 60 * 60 * 1000, nonce: NONCE },
    )
    expect(next.kid).not.toBe(result.kid)
  })

  it('wireBody + headers（内容型 / X-Sign-Ticket）：签请求层实际发送字节，ticketId 进 canonical', async () => {
    const config: AdminConfigCase = {
      method: 'POST',
      url: '/x',
      data: { a: 1 },
    }
    const wireBody = '{ "a" : 1 }'
    const result = await signAdminBrowserRequest(
      config,
      { aesKey: AES_KEY, sessionKey: SESSION_KEY },
      {
        ua: UA,
        timestamp: TIMESTAMP,
        nonce: NONCE,
        wireBody,
        headers: { 'content-type': 'application/json', 'X-Sign-Ticket': 'st_unit' },
      },
    )
    // 期望 canonical：body 用请求层给的 wireBody（带空格），而不是重新 stringify 的紧凑 JSON。
    const raw = buildSignV2Raw({
      method: 'POST',
      path: '/x',
      contentType: 'application/json',
      bodySha256Hex: createHash('sha256').update(wireBody, 'utf8').digest('hex'),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: KID,
      ticketId: 'st_unit',
      ua: UA,
    })
    expect(raw).not.toBe(serverV2Raw(config))
    expect(raw).not.toBe(serverV2Raw(config, { 'X-Sign-Ticket': 'st_unit' }))
    expect(result.raw).toBe(raw)
    expect(result.raw).toContain(
      `\n64:${createHash('sha256').update(wireBody, 'utf8').digest('hex')}\n`,
    )
    expect(result.raw).not.toContain(wireBody)
    expect(result.signature).toBe(nodeHmacV2(raw, true))
  })

  it('空 aesKey：保持旧 wire（X-Sign 为空串，仍带 timestamp/nonce、无 X-Sign-Version）且不产 HMAC', async () => {
    const result = await signAdminBrowserRequest(
      { method: 'POST', url: '/x', data: { a: 1 } },
      { aesKey: '', sessionKey: SESSION_KEY },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )

    expect(result).toMatchObject({
      timestamp: TIMESTAMP,
      nonce: NONCE,
      signature: '',
      headers: { 'X-Sign': '', 'X-Nonce': NONCE, 'X-Timestamp': String(TIMESTAMP) },
    })
    expect(result.factor).toBeUndefined()
    expect(result.raw).toBeUndefined()
    expect(result.headers['X-Sign-Version']).toBeUndefined()
  })

  it('toAdminSignableRequest：params 走与 axios 实例相同的 AxiosQsParamsSerializer；url 原样作 path', () => {
    expect(
      toAdminSignableRequest({
        method: 'post',
        url: '/x?y=1',
        params: { a: 1, skip: undefined, b: 'x y' },
        data: { a: 1 },
      }),
    ).toEqual({
      method: 'post',
      path: '/x?y=1',
      query: AxiosQsParamsSerializer({ a: 1, b: 'x y' }),
      body: { a: 1 },
    })
  })
})
