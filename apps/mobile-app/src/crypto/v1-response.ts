import type { Bytes, RsaPrivateKeyHandle, RsaProvider } from '@walnut/crypto-sdk'
import type { MobileCryptoMode } from './webcrypto'
import { base64ToBytes, bytesToUtf8, CryptoError } from '@walnut/crypto-sdk'

/**
 * v1 响应信封解密（`/security/sign/aes-key` 的 `aesKey` 字段）：
 * wire = base64(JSON { cipher, key })；key = base64(RSA-OAEP-SHA256(设备公钥, 60B = key|iv|tag))；
 * cipher = base64(AES-256-GCM 密文；空 AAD)；明文 = aesKey（base64url 32B → 43 字符）。
 * 与 admin `response/crypto.ts` / `@walnut/crypto-sdk` 同格式；按 mobile RsaProvider + 选定模式
 * 实现（WebCrypto 或纯 JS AES-GCM）；解析 / RSA / AES 任一失败直接抛错（fail-closed）。
 */

const AES_KEY_BYTES = 32
const AES_IV_BYTES = 12
const AES_TAG_BYTES = 16
const V1_KEY_BLOB_BYTES = AES_KEY_BYTES + AES_IV_BYTES + AES_TAG_BYTES

interface ParsedResponseEnvelope {
  cipherBytes: Bytes
  wrappedKeyBytes: Bytes
}

function parseError(): CryptoError {
  return new CryptoError('invalid-input', { stage: 'parse' })
}

export function parseV1ResponseEnvelope(encoded: string): ParsedResponseEnvelope {
  if (typeof encoded !== 'string' || encoded.trim() === '') throw parseError()
  let parsed: unknown
  try {
    parsed = JSON.parse(bytesToUtf8(base64ToBytes(encoded)))
  } catch (error) {
    if (error instanceof CryptoError) throw parseError()
    throw parseError()
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw parseError()
  const record = parsed as Record<string, unknown>
  if (typeof record.cipher !== 'string' || typeof record.key !== 'string') throw parseError()
  if (record.cipher === '' || record.key === '') throw parseError()
  try {
    return {
      cipherBytes: base64ToBytes(record.cipher),
      wrappedKeyBytes: base64ToBytes(record.key),
    }
  } catch {
    throw parseError()
  }
}

async function openAesGcmWebCrypto(
  key: Bytes,
  iv: Bytes,
  ciphertext: Bytes,
  tag: Bytes,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (subtle === undefined || subtle === null) {
    throw new CryptoError('unsupported', { stage: 'aes' })
  }
  const cryptoKey = await subtle.importKey('raw', key, { name: 'AES-GCM' }, false, ['decrypt'])
  const combined = new Uint8Array(ciphertext.length + tag.length)
  combined.set(ciphertext)
  combined.set(tag, ciphertext.length)
  const plaintext = await subtle.decrypt(
    { name: 'AES-GCM', iv, tagLength: AES_TAG_BYTES * 8 },
    cryptoKey,
    combined,
  )
  return bytesToUtf8(new Uint8Array(plaintext))
}

async function openAesGcmPureJs(
  key: Bytes,
  iv: Bytes,
  ciphertext: Bytes,
  tag: Bytes,
): Promise<string> {
  // 仅 pure-js 模式才加载纯 JS AES-GCM chunk（WebCrypto 可用时主包不带这段实现）。
  const { aesGcmOpenParts } = await import('./purejs-aes-gcm')
  const plaintext = aesGcmOpenParts(key, { iv, ct: ciphertext, tag })
  if (plaintext === null) throw new CryptoError('decrypt-failed', { stage: 'aes' })
  return plaintext
}

export interface OpenV1ResponseOptions {
  mode: MobileCryptoMode
  provider: RsaProvider
  privateKey: RsaPrivateKeyHandle
}

/** 解开 v1 响应信封字段；返回 UTF-8 明文。任何失败抛 `CryptoError`。 */
export async function openV1ResponseField(
  encoded: string,
  options: OpenV1ResponseOptions,
): Promise<string> {
  const { cipherBytes, wrappedKeyBytes } = parseV1ResponseEnvelope(encoded)

  let blob: Bytes
  try {
    blob = new Uint8Array(
      await options.provider.decryptOaep({
        privateKey: options.privateKey,
        ciphertext: wrappedKeyBytes,
      }),
    )
  } catch (error) {
    if (error instanceof CryptoError) throw error
    throw new CryptoError('decrypt-failed', { stage: 'rsa' })
  }
  if (blob.length !== V1_KEY_BLOB_BYTES) throw new CryptoError('decrypt-failed', { stage: 'rsa' })

  const key = blob.slice(0, AES_KEY_BYTES)
  const iv = blob.slice(AES_KEY_BYTES, AES_KEY_BYTES + AES_IV_BYTES)
  const tag = blob.slice(AES_KEY_BYTES + AES_IV_BYTES, V1_KEY_BLOB_BYTES)

  return options.mode === 'webcrypto'
    ? openAesGcmWebCrypto(key, iv, cipherBytes, tag)
    : openAesGcmPureJs(key, iv, cipherBytes, tag)
}
