import { Buffer } from 'node:buffer'
import { bodyOf, encryptAesKeyEnvelope, rsaOaepEncrypt, success } from './harness'

/**
 * 小程序 headless runtime（weapp-vite/test 模拟器）的「登录后 RSA 握手」host mock。
 *
 * 已登录业务请求先走 `challenge → initial → /aes-key`（RSA PoP + v1 信封）；响应格式与真实
 * server 同 wire：challenge = base64(RSA-OAEP(clientPub, nonce))；aesKey = base64(JSON{cipher,key})。
 * success/bodyOf/RSA 信封与 wx CSPRNG 注入都已收进 harness。
 */

/** 必须满足 miniapp `assertPlainAesKey`（`/^[\w-]{16,128}$/`）。 */
export const RUNTIME_HANDSHAKE_AES_KEY = 'test-miniapp-aes-key-0123456789'
const CHALLENGE_NONCE = 'runtime-sign-challenge-nonce'

export interface HostRequestMock {
  url: RegExp
  method: string
  statusCode: number
  response: (options: { data?: unknown }) => string
}

/**
 * challenge / initial / aes-key 三个 host mock。要在 host.request 列表里放在业务请求之前
 * （或在 mock 列表内任意位置——模拟器按 URL 匹配，不依赖顺序）。
 */
export function createSignHandshakeHostMocks(): HostRequestMock[] {
  let clientPublicKey = ''
  let challengeCount = 0

  return [
    {
      url: /\/security\/sign\/challenge$/,
      method: 'POST',
      statusCode: 200,
      response: (options) => {
        const body = bodyOf(options)
        if (typeof body.rsaPubKey === 'string' && body.rsaPubKey !== '') {
          clientPublicKey = body.rsaPubKey
        }
        challengeCount += 1
        if (clientPublicKey === '') {
          throw new Error(
            '[runtime-mock] challenge 请求缺少 rsaPubKey（握手顺序 / 请求体不符合预期）',
          )
        }
        return success({
          challengeId: `runtime-challenge-${challengeCount}`,
          challenge: rsaOaepEncrypt(clientPublicKey, Buffer.from(CHALLENGE_NONCE, 'utf8')),
          expiresAt: Date.now() + 60_000,
        })
      },
    },
    {
      url: /\/security\/sign\/initial$/,
      method: 'POST',
      statusCode: 200,
      response: () => success(true),
    },
    {
      url: /\/security\/sign\/aes-key$/,
      method: 'POST',
      statusCode: 200,
      response: () => {
        if (clientPublicKey === '') {
          throw new Error('[runtime-mock] /aes-key 之前没有 challenge 提供 client rsaPubKey')
        }
        return success({
          aesKey: encryptAesKeyEnvelope(clientPublicKey, RUNTIME_HANDSHAKE_AES_KEY),
          hkdfInfo: 'walnut-admin-api-sign-v1',
        })
      },
    },
  ]
}
