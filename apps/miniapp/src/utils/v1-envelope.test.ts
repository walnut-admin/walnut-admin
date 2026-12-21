import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import {
  aesGcmEncrypt,
  bytesToBase64,
  createRsaProvider,
  CryptoError,
  decodeV1RequestEnvelope,
  encodeV1ResponseEnvelope,
  exportAesKeyToRaw,
  generateAes256Key,
  generateRsaOaepKeyPairPem,
  openV1Envelope,
  wrapV1KeyMaterial,
} from '@walnut/crypto-sdk'
import { createPureJsRsaProvider } from '@walnut/crypto-sdk/rsa-purejs'
import { describe, expect, it } from 'vitest'
import { decryptV1ResponseField, encryptV1RequestField } from './device-v1'

/**
 * 小程序纯 JS v1 信封编解码与 server / admin（WebCrypto）逐字节互通：
 * - 响应：admin/WebCrypto 加密（wrapV1KeyMaterial + AES-GCM）→ 小程序 RsaProvider + 纯 JS AES-GCM 解；
 * - 请求：小程序纯 JS 加密 → crypto-sdk WebCrypto `openV1Envelope`（server 同 wire）解；
 * - 篡改 / 错 key / 畸形 → CryptoError（stage parse/rsa/aes；fail-closed，不返回半成品）。
 *   v1 编解码 / RSA-OAEP / 明文校验归 `@walnut/crypto-sdk` 的 provider 句柄入口；本测试覆盖小程序的
 *   纯 JS AES-GCM 端口 + 薄封装。
 */

function pureJsProvider() {
  return createRsaProvider({
    prefer: 'pure-js',
    fallback: () =>
      createPureJsRsaProvider({
        random: {
          ensureCapacity: async () => undefined,
          fillRandom: (target: Uint8Array) => {
            target.set(randomBytes(target.length))
          },
        },
      }),
  })
}

async function makeResponseEnvelope(clientPublicPem: string, plaintext: string): Promise<string> {
  const rawKey = await generateAes256Key({ extractable: true })
  const keyBytes = await exportAesKeyToRaw(rawKey)
  const parts = await aesGcmEncrypt({ key: rawKey, plaintext })
  const wrapped = await wrapV1KeyMaterial(
    { key: keyBytes, iv: parts.iv, tag: parts.tag },
    clientPublicPem,
  )
  return encodeV1ResponseEnvelope({ cipher: bytesToBase64(parts.ct), key: wrapped })
}

describe('v1 响应信封（/sign/aes-key 与 @EncryptResponse 字段）', () => {
  it('webCrypto / admin 加密 → 小程序纯 JS RsaProvider + 纯 JS AES-GCM 解密（含 utf8）', async () => {
    const { publicKey, privateKey } = await generateRsaOaepKeyPairPem()
    const provider = pureJsProvider()
    const privateHandle = await provider.importPrivateKey(privateKey)

    const plaintext = 'walnut-admin-api-sign-v1-aes-key-测试'
    const encoded = await makeResponseEnvelope(publicKey, plaintext)
    await expect(decryptV1ResponseField(encoded, provider, privateHandle)).resolves.toBe(plaintext)
  }, 30_000)

  it('篡改 cipher / key 或换错私钥 → 抛 CryptoError（stage aes / rsa），绝不返回半成品', async () => {
    const { publicKey, privateKey } = await generateRsaOaepKeyPairPem()
    const other = await generateRsaOaepKeyPairPem()
    const provider = pureJsProvider()
    const privateHandle = await provider.importPrivateKey(privateKey)
    const otherHandle = await provider.importPrivateKey(other.privateKey)

    const encoded = await makeResponseEnvelope(publicKey, 'secret-aes-key')
    const decoded = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as {
      cipher: string
      key: string
    }
    const cipherBytes = Buffer.from(decoded.cipher, 'base64')
    cipherBytes[0] = (cipherBytes[0] ?? 0) ^ 0xff
    const tampered = encodeV1ResponseEnvelope({
      cipher: cipherBytes.toString('base64'),
      key: decoded.key,
    })

    await expect(decryptV1ResponseField(tampered, provider, privateHandle)).rejects.toMatchObject({
      name: 'CryptoError',
      stage: 'aes',
    })
    await expect(decryptV1ResponseField(encoded, provider, otherHandle)).rejects.toMatchObject({
      name: 'CryptoError',
      stage: 'rsa',
    })
    await expect(
      decryptV1ResponseField('not-base64!', provider, privateHandle),
    ).rejects.toBeInstanceOf(CryptoError)
  }, 30_000)
})

describe('v1 请求信封（字段加密 beforeSign）', () => {
  it('小程序纯 JS 加密 → crypto-sdk WebCrypto openV1Envelope（server wire）还原明文', async () => {
    const server = await generateRsaOaepKeyPairPem()
    const provider = pureJsProvider()
    const plaintext = '{"lockPwdHash":"hash-测试"}'
    const encoded = await encryptV1RequestField(
      plaintext,
      server.publicKey,
      provider,
      async (length) => new Uint8Array(randomBytes(length)),
    )

    const envelope = decodeV1RequestEnvelope(encoded)
    expect(envelope.enc).toBe('AES_256_GCM')
    await expect(openV1Envelope(envelope, server.privateKey)).resolves.toBe(plaintext)
  }, 30_000)

  it('每次加密使用 fresh key / iv（同明文两次密文不同）', async () => {
    const server = await generateRsaOaepKeyPairPem()
    const provider = pureJsProvider()
    const random = async (length: number) => new Uint8Array(randomBytes(length))
    const a = decodeV1RequestEnvelope(
      await encryptV1RequestField('same', server.publicKey, provider, random),
    )
    const b = decodeV1RequestEnvelope(
      await encryptV1RequestField('same', server.publicKey, provider, random),
    )
    expect(a.key).not.toBe(b.key)
    expect(a.iv).not.toBe(b.iv)
    expect(a.ct).not.toBe(b.ct)
  }, 30_000)
})
