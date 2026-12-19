/**
 * 浏览器侧加密原语兼容层：真实实现已收口到 `@walnut/crypto-sdk`；本文件只保留
 * `@walnut/client/browser/crypto/shared` 既有导出名与返回类型（ArrayBuffer）。
 * `generateAes256Key` 保持 extractable=true（请求一次性 key 需导出供 RSA 包裹；
 * Web vault 现状不变）；`generateRsaOaepKeyPairCore` 保持可导出 PEM。SDK 自身默认
 * non-extractable；新代码直接消费 `@walnut/crypto-sdk`。
 */

import type { PEMKeyType } from './const'
import {
  exportKeyToPem,
  generateRsaOaepKeyPair,
  importAesGcmKey,
  importRsaPrivateKey,
  importRsaPublicKey,
  aesGcmDecrypt as sdkAesGcmDecrypt,
  aesGcmEncrypt as sdkAesGcmEncrypt,
  exportAesKeyToRaw as sdkExportAesKeyToRaw,
  generateAes256Key as sdkGenerateAes256Key,
  rsaOaepDecrypt as sdkRsaOaepDecrypt,
  rsaOaepEncrypt as sdkRsaOaepEncrypt,
} from '@walnut/crypto-sdk'

export { importRsaPrivateKey, importRsaPublicKey }

function toBytes(data: BufferSource): Uint8Array {
  if (data instanceof Uint8Array) return data
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  return new Uint8Array(data)
}

/** Export a CryptoKey to PEM (SPKI / PKCS#8), byte-compatible with existing admin records. */
export async function exportKeyToPEM(key: CryptoKey, type: PEMKeyType): Promise<string> {
  return exportKeyToPem(key, type)
}

/** RSA-OAEP-SHA256 encrypt (legacy ArrayBuffer signature; delegates to crypto-sdk). */
export async function rsaOaepEncrypt(
  publicKey: CryptoKey,
  data: BufferSource,
): Promise<ArrayBuffer> {
  const encrypted = await sdkRsaOaepEncrypt(publicKey, toBytes(data))
  return encrypted.buffer
}

/** RSA-OAEP-SHA256 decrypt (legacy ArrayBuffer signature; delegates to crypto-sdk). */
export async function rsaOaepDecrypt(
  privateKey: CryptoKey,
  encryptedData: BufferSource,
): Promise<ArrayBuffer> {
  const decrypted = await sdkRsaOaepDecrypt(privateKey, toBytes(encryptedData))
  return decrypted.buffer
}

/** Generates AES-256-GCM key — keeps the legacy extractable=true contract. */
export async function generateAes256Key(): Promise<CryptoKey> {
  return sdkGenerateAes256Key({ extractable: true })
}

/** Core RSA key generation — keeps extractable=true so PEM export still works. */
export async function generateRsaOaepKeyPairCore(): Promise<CryptoKeyPair> {
  return generateRsaOaepKeyPair({ extractable: true })
}

/** Exports AES key to raw format (ArrayBuffer, legacy signature). */
export async function exportAesKeyToRaw(key: CryptoKey): Promise<ArrayBuffer> {
  return (await sdkExportAesKeyToRaw(key)).buffer
}

/** Imports AES key from raw format (ArrayBuffer, legacy signature). */
export async function importAesKeyFromRaw(rawKey: ArrayBuffer): Promise<CryptoKey> {
  return importAesGcmKey(new Uint8Array(rawKey))
}

/** Core AES-GCM encrypt: returns `ct | tag` (ArrayBuffer), matching the old contract. */
export async function aesGcmEncryptCore(
  key: CryptoKey,
  plaintext: Uint8Array<ArrayBuffer>,
  iv: Uint8Array<ArrayBuffer>,
): Promise<ArrayBuffer> {
  const { ct, tag } = await sdkAesGcmEncrypt({ key, plaintext, iv })
  const cipherWithTag = new Uint8Array(ct.length + tag.length)
  cipherWithTag.set(ct, 0)
  cipherWithTag.set(tag, ct.length)
  return cipherWithTag.buffer
}

/** Core AES-GCM decrypt: accepts `ct | tag` (ArrayBuffer), returns plaintext ArrayBuffer. */
export async function aesGcmDecryptCore(
  key: CryptoKey,
  cipherWithTag: ArrayBuffer,
  iv: Uint8Array<ArrayBuffer>,
): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(cipherWithTag)
  const splitAt = Math.max(0, bytes.length - 16)
  const plaintext = await sdkAesGcmDecrypt({
    key,
    iv,
    ct: bytes.slice(0, splitAt),
    tag: bytes.slice(splitAt),
  })
  return plaintext.buffer
}
