import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { buildSignRaw } from '@walnut/sign-sdk/sign-raw'
import { describe, expect, it } from 'vitest'
import { AxiosQsParamsSerializer } from '../../params'
import { signAdminBrowserRequest, toAdminSignableRequest } from '../admin-browser-sign'

const TIMESTAMP = 1_760_000_000_000
const NONCE = 'e'.repeat(32)
const UA = 'Mozilla/5.0 AdminParity'
const AES_KEY = 'aes-key-测试'
const HKDF_INFO = 'walnut-admin-api-sign-v1'
const SESSION_KEY = Buffer.from('session-key-bytes-0123456789abcdef', 'utf8').toString('base64')

interface AdminConfigCase {
  method: string
  url: string
  params?: Record<string, unknown>
  data?: unknown
}

/** 模拟服务端：`req.url` = axios 拼接后的 wire URL；`req.body` = express.json() 后的 JSON。 */
function serverRaw(config: AdminConfigCase, nonce = NONCE): string {
  const paramsStr = config.params === undefined ? '' : AxiosQsParamsSerializer(config.params)
  const queryIndex = config.url.indexOf('?')
  const path = queryIndex === -1 ? config.url : config.url.slice(0, queryIndex)
  const urlQuery = queryIndex === -1 ? undefined : config.url.slice(queryIndex + 1)
  const wireQuery =
    paramsStr === '' ? urlQuery : urlQuery === undefined ? paramsStr : `${urlQuery}&${paramsStr}`
  const body = config.data === undefined ? undefined : JSON.parse(JSON.stringify(config.data))

  return buildSignRaw({
    method: config.method,
    path,
    ...(wireQuery === undefined ? {} : { query: wireQuery }),
    body,
    timestamp: TIMESTAMP,
    nonce,
    ua: UA,
  })
}

const nodeHmac = (raw: string, key: string | Buffer) =>
  createHmac('sha256', key).update(raw, 'utf8').digest('hex')

const dualKey = () =>
  Buffer.from(
    hkdfSync(
      'sha256',
      createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest(),
      Buffer.from(AES_KEY, 'utf8'),
      Buffer.from(HKDF_INFO, 'utf8'),
      32,
    ),
  )

describe('admin 浏览器签名 ↔ SDK ↔ 服务端同 raw', () => {
  it('path 自带 query、params、尾随 ?、对象 body 与 server buildSignRaw 逐字节一致', async () => {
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
      expect(result.factor).toBe('single-factor')
      expect(result.raw).toBe(serverRaw(config))
      expect(result.signature).toBe(nodeHmac(result.raw!, AES_KEY))
      expect(result.headers).toEqual({
        'X-Sign': result.signature,
        'X-Nonce': NONCE,
        'X-Timestamp': String(TIMESTAMP),
      })
    }
  })

  it('body 的 undefined / NaN / Date 按 wire JSON 归一后与 server 同 raw（旧实现会签出不存在于 wire 的字段）', async () => {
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

    expect(result.raw).toBe(serverRaw(config))
    expect(result.raw!.split('|')[2]).toBe('a=1&at=2026-01-01T00:00:00.000Z&n=null')
  })

  it('json 字符串 body 与对象 body 同 raw；非 json 字符串 body 不抛错', async () => {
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

    // 旧 store 的 JSON.parse(config.data) 会在这里抛 SyntaxError；SDK normalizeSignBody 保留原串。
    await expect(
      signAdminBrowserRequest(
        { method: 'POST', url: '/x', data: 'plain-text-body' },
        { aesKey: AES_KEY },
        { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
      ),
    ).resolves.toMatchObject({ raw: expect.stringContaining('|=plain-text-body|') })
  })

  it('双因子：HKDF(SHA256(sessionKey), aesKey, hkdfInfo) + HMAC 与服务端 deriveApiSignKey 对拍', async () => {
    const config: AdminConfigCase = {
      method: 'POST',
      url: '/x?y=1',
      params: { a: 1 },
      data: { p: 1 },
    }
    const result = await signAdminBrowserRequest(
      config,
      { aesKey: AES_KEY, sessionKey: SESSION_KEY, hkdfInfo: HKDF_INFO },
      { ua: UA, timestamp: TIMESTAMP, nonce: NONCE },
    )

    expect(result.factor).toBe('dual-factor')
    expect(result.raw).toBe(serverRaw(config))
    expect(result.signature).toBe(nodeHmac(result.raw!, dualKey()))
    expect(result.signature).not.toBe(nodeHmac(result.raw!, AES_KEY))
  })

  it('空 aesKey：保持旧 wire（X-Sign 为空串，仍带 timestamp/nonce）且不产 HMAC', async () => {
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
