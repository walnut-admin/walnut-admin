import { createHmac } from 'node:crypto'
import { buildSignRaw } from '@walnut/sign-sdk/sign-raw'
import { describe, expect, it } from 'vitest'
import { createMiniAppSigner } from '../request'

const SIGN_KEY = 'mini-sign-key-测试'
const SIGN_KEY_ID = 'kid-1'

function signerInput(overrides: {
  url: string
  path: string
  query?: string
  params?: Record<string, unknown>
}) {
  return {
    method: 'GET',
    headers: {},
    material: { signKey: SIGN_KEY, signKeyId: SIGN_KEY_ID },
    now: 0,
    ...overrides,
  }
}

describe('createMiniAppSigner：params 进入签名 raw（与 server req.url 同口径）', () => {
  it('axios params 序列化后与 url 自带 query 合并签名；与 buildSignRaw 服务端向量一致', async () => {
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
      ua: 'walnut-miniapp',
    })
    const expected = `v1.${SIGN_KEY_ID}.${createHmac('sha256', SIGN_KEY).update(serverRaw, 'utf8').digest('hex')}`

    expect(headers['X-Sign']).toBe(expected)
    expect(headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
  })

  it('无 params 时保持旧 raw（url 自带 query 不变）', async () => {
    const signer = createMiniAppSigner()
    const headers = (await signer.sign(
      signerInput({ url: '/x?y=1', path: '/x', query: 'y=1' }) as never,
    )) as Record<string, string>

    const serverRaw = buildSignRaw({
      method: 'GET',
      path: '/x',
      query: 'y=1',
      timestamp: Number(headers['X-Timestamp']),
      nonce: String(headers['X-Nonce']),
      ua: 'walnut-miniapp',
    })
    expect(headers['X-Sign']).toBe(
      `v1.${SIGN_KEY_ID}.${createHmac('sha256', SIGN_KEY).update(serverRaw, 'utf8').digest('hex')}`,
    )
  })
})
