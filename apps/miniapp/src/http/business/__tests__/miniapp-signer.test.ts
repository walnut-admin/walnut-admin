import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { AuthRoutes } from '@walnut/contract'
import { buildSignRaw } from '@walnut/sign-sdk/sign-raw'
import { describe, expect, it } from 'vitest'
import { createMiniAppSigner } from '../request'

/**
 * miniapp SignerPort（浏览器式）：material = `{ aesKey, hkdfInfo, sessionKey }`；
 * raw 必须与 server / admin 一致（方法 / 规范 path / 序列化 query / wire body / 固定 UA），
 * `X-Sign` 裸 64 hex 双因子，只有三头（无 X-Sign-Mode / X-Sign-Key-Id）。
 */

const SESSION_KEY = Buffer.alloc(32, 5).toString('base64')
const AES_KEY = Buffer.alloc(32, 7).toString('base64url')
const HKDF_INFO = 'walnut-admin-api-sign-v1'
const UA = 'walnut-miniapp'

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

function expectedSign(raw: string): string {
  const ikm = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
  const key = Buffer.from(
    hkdfSync('sha256', ikm, Buffer.from(AES_KEY, 'utf8'), Buffer.from(HKDF_INFO, 'utf8'), 32),
  )
  return createHmac('sha256', key).update(raw, 'utf8').digest('hex')
}

describe('createMiniAppSigner：浏览器式签名（params 进 raw，与 server req.url 同口径）', () => {
  it('axios params 序列化后与 url 自带 query 合并签名；与 server buildSignRaw 向量一致', async () => {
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
    const serverRaw = buildSignRaw({
      method: 'GET',
      path: '/x',
      query: 'y=1&a=1&b=x%20y',
      timestamp,
      nonce,
      ua: UA,
    })
    expect(headers['X-Sign']).toBe(expectedSign(serverRaw))
    expect(headers['X-Sign']).toMatch(/^[0-9a-f]{64}$/)
    expect(headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(Object.keys(headers).sort()).toEqual(['X-Nonce', 'X-Sign', 'X-Timestamp'])
  })

  it('无 params 时保持 url 自带 query 不变', async () => {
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

    const serverRaw = buildSignRaw({
      method: 'POST',
      path: '/x',
      query: 'y=1',
      body: { a: 1 },
      timestamp: Number(headers['X-Timestamp']),
      nonce: String(headers['X-Nonce']),
      ua: UA,
    })
    expect(headers['X-Sign']).toBe(expectedSign(serverRaw))
  })

  it('无 material（未登录 / 无 aesKey）返回空头，不降级单因子或 signKey', async () => {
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
