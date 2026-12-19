import { Buffer } from 'node:buffer'
import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

/**
 * 小程序 headless runtime（weapp-vite/test 模拟器）的「登录后 RSA 握手」host mock。
 *
 * Round6 起旧 `/security/sign/miniapp/key`（signKey）已删除：已登录业务请求会先走
 * `challenge → initial → /aes-key`（RSA PoP + v1 信封）。运行时测试的 wx 随机池需要
 * `wx.getRandomValues`（模拟器未内建），所以同时在 reLaunch 钩子里注入一个 Node CSPRNG 实现。
 *
 * 响应格式与真实 server 同 wire：challenge = base64(RSA-OAEP(clientPub, nonce))；
 * aesKey = base64(JSON{cipher,key})，key = RSA-OAEP(clientPub, key(32)|iv(12)|tag(16))。
 */

/** 必须满足 miniapp `assertPlainAesKey`（`/^[\w-]{16,128}$/`）。 */
export const RUNTIME_HANDSHAKE_AES_KEY = 'test-miniapp-aes-key-0123456789'
const CHALLENGE_NONCE = 'runtime-sign-challenge-nonce'

function success(data: unknown): string {
  return JSON.stringify({
    code: WalnutAdminConstAppResponseCode.SUCCESS,
    msg: 'ok',
    data,
  })
}

function bodyOf(options: { data?: unknown }): Record<string, unknown> {
  const raw = options.data
  if (raw === undefined || raw === null || raw === '') return {}
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Record<string, unknown>
    } catch {
      return {}
    }
  }
  if (typeof raw === 'object') return raw as Record<string, unknown>
  return {}
}

function rsaOaepEncrypt(publicKeyPem: string, plaintext: Buffer): string {
  return publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    plaintext,
  ).toString('base64')
}

function encryptAesKeyEnvelope(publicKeyPem: string, plaintext: string): string {
  const key = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.from(
    JSON.stringify({
      cipher: ct.toString('base64'),
      key: rsaOaepEncrypt(publicKeyPem, Buffer.concat([key, iv, tag])),
    }),
  ).toString('base64')
}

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

/**
 * 模拟器没有 `wx.getRandomValues`（RSA keygen / nonce 的 CSPRNG 来源）。在会话首次
 * reLaunch（页面加载前）给 wx 对象挂一个 Node CSPRNG 实现；已有实现时不覆盖。
 */
export function installRuntimeWxRandomValues(session: { getWx?: () => unknown }): void {
  const wx = session.getWx?.() as
    | {
        getRandomValues?: (options: {
          length: number
          success: (result: { randomValues: ArrayBuffer }) => void
          fail?: () => void
        }) => void
      }
    | undefined
  if (wx === undefined || typeof wx.getRandomValues === 'function') return
  wx.getRandomValues = ({ length, success }) => {
    const bytes = randomBytes(length)
    success({
      randomValues: bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer,
    })
  }
}
