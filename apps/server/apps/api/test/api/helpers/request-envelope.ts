import { Buffer } from 'node:buffer'
import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto'

/**
 * 与 admin `encryptRequestValue`（`@walnut/crypto-sdk`）逐字节同构：
 * base64(JSON{ enc, key, iv, ct, tag })，`key = RSA-OAEP-SHA256(serverRsaPubKey, aesKey|32B)`。
 * R4 起锁屏口令三端点严格只收此信封；公钥从运行中的 app key 现读（不出现真实密钥字面量）。
 */
export function encryptRequestEnvelope(serverRsaPubKeyPem: string, plaintext: string): string {
  const aesKey = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const key = publicEncrypt(
    { key: serverRsaPubKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    aesKey,
  )

  return Buffer.from(
    JSON.stringify({
      enc: 'AES_256_GCM',
      key: key.toString('base64'),
      iv: iv.toString('base64'),
      ct: ct.toString('base64'),
      tag: tag.toString('base64'),
    }),
  ).toString('base64')
}
