import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { AuthRoutes } from '@walnut/contract'
import { buildSignV2Raw } from '@walnut/sign-sdk/sign-raw'
import { describe, expect, it } from 'vitest'
import { createMiniAppSigner } from '../request'

/**
 * miniapp SignerPort（浏览器式 Sign v2）：material = `{ aesKey, hkdfInfo, sessionKey }`；
 * 发 `X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>` + `X-Timestamp` + `X-Nonce`；
 * raw = `buildSignV2Raw`（长度前缀 canonical：method/path/query/content-type/bodySha256/ts/nonce/kid/ua）；
 * 双因子 key = HKDF(SHA256(sessionKey), aesKey, `walnut-reqsign-v2:req:<epoch>`)。
 */

const SESSION_KEY = Buffer.alloc(32, 5).toString('base64')
const AES_KEY = Buffer.alloc(32, 7).toString('base64url')
const HKDF_INFO = 'walnut-admin-api-sign-v1'
const UA = 'walnut-miniapp'
const EMPTY_BODY_SHA256 = createHash('sha256').update('', 'utf8').digest('hex')

function material() {
  return {
    kind: 'miniapp-browser-sign',
    aesKey: AES_KEY,
    hkdfInfo: HKDF_INFO,
    sessionKey: SESSION_KEY,
  }
}

function signerInput(overrides: Record<string, unknown>) {
  return {
    method: 'GET',
    url: '/x',
    path: '/x',
    headers: {},
    material: material(),
    now: 0,
    ...overrides,
  }
}

function kidOf(headers: Record<string, string>): string {
  const matched = /^v2\.(e\d+)\.[0-9a-f]{64}$/.exec(headers['X-Sign'] ?? '')
  if (matched === null) throw new Error(`not a v2 envelope: ${headers['X-Sign']}`)
  return matched[1]!
}

function expectedSign(raw: string, epoch: number): string {
  const ikm = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      Buffer.from(AES_KEY, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:req:${epoch}`, 'utf8'),
      32,
    ),
  )
  return createHmac('sha256', key).update(raw, 'utf8').digest('hex')
}

describe('createMiniAppSigner：Sign v2（params 进 raw，与 server 同口径）', () => {
  it('get 请求 params 序列化后与 url 自带 query 合并进 canonical；v2 信封与双因子 HKDF 向量一致', async () => {
    const signer = createMiniAppSigner()
    const headers = (await signer.sign(
      signerInput({
        url: '/x?y=1',
        path: '/x',
        query: 'y=1',
        params: { a: 1, b: 'x y', skip: undefined },
      }) as never,
    )) as Record<string, string>

    const timestamp = Number(headers['X-Timestamp'])
    const nonce = String(headers['X-Nonce'])
    const kid = kidOf(headers)
    const epoch = Number(kid.slice(1))
    expect(headers['X-Sign-Version']).toBe('2')

    const serverRaw = buildSignV2Raw({
      method: 'GET',
      path: '/x',
      query: 'y=1&a=1&b=x%20y',
      bodySha256Hex: EMPTY_BODY_SHA256,
      timestamp,
      nonce,
      kid,
      ua: UA,
    })
    expect(headers['X-Sign']).toBe(`v2.${kid}.${expectedSign(serverRaw, epoch)}`)
    expect(headers['X-Sign']).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
    expect(headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(Object.keys(headers).sort()).toEqual([
      'X-Nonce',
      'X-Sign',
      'X-Sign-Version',
      'X-Timestamp',
    ])
  })

  it('post 请求 body 以 wire JSON 的 SHA-256 进 canonical（content-type application/json）', async () => {
    const signer = createMiniAppSigner()
    const headers = (await signer.sign(
      signerInput({
        method: 'POST',
        url: '/x?y=1',
        path: '/x',
        query: 'y=1',
        body: { a: 1 },
      }) as never,
    )) as Record<string, string>

    const kid = kidOf(headers)
    const serverRaw = buildSignV2Raw({
      method: 'POST',
      path: '/x',
      query: 'y=1',
      contentType: 'application/json',
      bodySha256Hex: createHash('sha256').update('{"a":1}', 'utf8').digest('hex'),
      timestamp: Number(headers['X-Timestamp']),
      nonce: String(headers['X-Nonce']),
      kid,
      ua: UA,
    })
    expect(headers['X-Sign']).toBe(`v2.${kid}.${expectedSign(serverRaw, Number(kid.slice(1)))}`)
  })

  it('无 material（未登录 / 无 aesKey / 无 sessionKey）返回空头，不降级单因子或旧 signKey', async () => {
    const signer = createMiniAppSigner()
    expect(await signer.sign(signerInput({ material: null }) as never)).toEqual({})
    expect(
      await signer.sign(
        signerInput({ material: { aesKey: '', sessionKey: SESSION_KEY } }) as never,
      ),
    ).toEqual({})
    expect(
      await signer.sign(signerInput({ material: { aesKey: AES_KEY, sessionKey: '' } }) as never),
    ).toEqual({})
  })

  it('sign-free 端点不签名（登录 / 刷新 / 握手 / 公钥 / 设备登记）', async () => {
    const signer = createMiniAppSigner()
    for (const url of [
      AuthRoutes.OTP_VERIFY,
      AuthRoutes.REFRESH,
      '/security/sign/challenge',
      '/security/sign/initial',
      '/security/sign/aes-key',
      '/security/rsa/public-key',
    ]) {
      expect(await signer.sign(signerInput({ url }) as never), url).toEqual({})
    }
  })
})
