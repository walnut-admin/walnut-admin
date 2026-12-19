import type { AesGcmRawInput, AesGcmRawResult } from '../const'
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  concatBytes,
  aesGcmDecrypt as sdkAesGcmDecrypt,
  aesGcmEncrypt as sdkAesGcmEncrypt,
} from '@walnut/crypto-sdk'
import { AES_GCM } from '../const'

/**
 * 浏览器侧 AES-GCM 兼容接口（`@walnut/client/browser/crypto/symmetric/aes-gcm`）。
 * 加解密原语改为 `@walnut/crypto-sdk`；保留既有调用形状：
 * - `aesGcmEncrypt(key, plaintext)` → base64(`iv | ct | tag`)
 * - `aesGcmEncrypt(key, plaintext, true)` → `{ iv, ciphertext, tag }`
 * - `aesGcmDecrypt(key, input)` → 明文 / 失败返回 null（历史契约，供 URL 掩码 / localStorage 兼容路径）。
 * 新代码（尤其 admin 请求字段加密 / 响应解密）直接消费 SDK：失败抛 typed error 不吞 null。
 */

/** Unified AES-256-GCM Encryption Interface (legacy wrapper over crypto-sdk). */
export async function aesGcmEncrypt(key: CryptoKey, plaintext: string, raw?: false): Promise<string>
export async function aesGcmEncrypt(
  key: CryptoKey,
  plaintext: string,
  raw: true,
): Promise<AesGcmRawResult>
export async function aesGcmEncrypt(key: CryptoKey, plaintext: string, raw = false) {
  if (key.algorithm.name !== AES_GCM.NAME) {
    throw new TypeError('Key must be AES-GCM')
  }

  const { iv, ct, tag } = await sdkAesGcmEncrypt({ key, plaintext })

  if (raw) {
    return { iv, ciphertext: ct, tag }
  }

  return bytesToBase64(concatBytes(iv, ct, tag))
}

/** Unified AES-256-GCM Decryption Interface (legacy null-on-failure contract). */
export async function aesGcmDecrypt(key: CryptoKey, encoded: string): Promise<string | null>
export async function aesGcmDecrypt(key: CryptoKey, parts: AesGcmRawInput): Promise<string | null>
export async function aesGcmDecrypt(
  key: CryptoKey,
  input: string | AesGcmRawInput,
): Promise<string | null> {
  if (key.algorithm.name !== AES_GCM.NAME) {
    console.warn('Key must be AES-GCM')
    return null
  }

  try {
    let iv: Uint8Array
    let ct: Uint8Array
    let tag: Uint8Array

    if (typeof input === 'string') {
      const data = base64ToBytes(input)
      if (data.length < AES_GCM.MIN_PAYLOAD_LENGTH) {
        console.warn(
          `Invalid payload length: ${data.length}, expected at least ${AES_GCM.MIN_PAYLOAD_LENGTH}`,
        )
        return null
      }
      iv = data.slice(0, AES_GCM.IV_LENGTH)
      ct = data.slice(AES_GCM.IV_LENGTH, data.length - AES_GCM.TAG_LENGTH)
      tag = data.slice(data.length - AES_GCM.TAG_LENGTH)
    } else {
      ;({ iv, ct, tag } = input)
    }

    const plainBuffer = await sdkAesGcmDecrypt({ key, iv, ct, tag })
    return bytesToUtf8(plainBuffer)
  } catch (e) {
    console.warn('AES-GCM decryption failed', e)
    return null
  }
}
