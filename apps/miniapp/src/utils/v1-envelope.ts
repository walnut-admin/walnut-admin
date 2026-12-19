import type { CipherEnvelope, CipherResponseEnvelope } from '@walnut/contract/crypto-wire'
import type { RsaPrivateKeyInput, RsaProvider } from '@walnut/crypto-sdk'
import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  utf8ToBytes,
  V1_KEY_BLOB_BYTES,
} from '@walnut/crypto-sdk'
import { aesGcmOpenParts, aesGcmSealParts } from './aes-gcm'

/**
 * 小程序版 v1 字段信封（与 admin / server `libs/rsa/src/rsa.service.ts` 逐字节同 wire）。
 * 无 WebCrypto：RSA 段走端侧注入的纯 JS `RsaProvider`（OAEP-SHA256），AES 段走 `utils/aes-gcm.ts`
 * （纯 JS AES-256-GCM）。request = base64(JSON{enc:'AES_256_GCM',key,iv,ct,tag})，key =
 * RSA-OAEP(serverPub, 32B key)、iv/tag 在顶层；response = base64(JSON{cipher,key})，key =
 * RSA-OAEP(clientPub, key(32)|iv(12)|tag(16))、cipher 只装密文（server 响应加密同口径）。
 * 任何畸形输入 / RSA 失败 / GCM tag 不符都 fail-closed 抛 `V1EnvelopeError`（带 stage）。
 * 不读 storage / 不发请求 / 不缓存密钥。
 */

export type V1EnvelopeStage = 'parse' | 'rsa' | 'aes'

export class V1EnvelopeError extends Error {
  readonly stage: V1EnvelopeStage

  constructor(stage: V1EnvelopeStage, message: string) {
    super(message)
    this.name = 'V1EnvelopeError'
    this.stage = stage
  }
}

function parseEnvelopeObject(encoded: unknown): Record<string, unknown> {
  if (typeof encoded !== 'string' || encoded.length === 0) {
    throw new V1EnvelopeError('parse', '[miniapp] v1 envelope is empty')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(bytesToUtf8(base64ToBytes(encoded)))
  } catch {
    throw new V1EnvelopeError('parse', '[miniapp] v1 envelope is not base64 JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new V1EnvelopeError('parse', '[miniapp] v1 envelope must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

/** 解析并校验响应信封（只解格式，不做密码学）。 */
export function decodeV1ResponseEnvelope(encoded: string): CipherResponseEnvelope {
  const record = parseEnvelopeObject(encoded)
  const { cipher, key } = record
  if (typeof cipher !== 'string' || cipher.length === 0 || typeof key !== 'string' || key === '') {
    throw new V1EnvelopeError('parse', '[miniapp] v1 response envelope is malformed')
  }
  return { cipher, key }
}

/**
 * 解 v1 响应信封（`/sign/aes-key` 的 `aesKey` 字段与 `@EncryptResponse` 字段同一格式）。
 * `privateKey` 是设备 RSA 私钥句柄；`provider` 必须是生成 / 导入它的同一个 RsaProvider。
 */
export async function decryptV1ResponseField(
  encoded: string,
  provider: RsaProvider,
  privateKey: RsaPrivateKeyInput,
): Promise<string> {
  const envelope = decodeV1ResponseEnvelope(encoded)
  let keyBytes: Uint8Array
  try {
    keyBytes = base64ToBytes(envelope.key)
  } catch {
    throw new V1EnvelopeError('parse', '[miniapp] v1 response key is not base64')
  }
  let ct: Uint8Array
  try {
    ct = base64ToBytes(envelope.cipher)
  } catch {
    throw new V1EnvelopeError('parse', '[miniapp] v1 response cipher is not base64')
  }

  let blob: Uint8Array
  try {
    blob = await provider.decryptOaep({ privateKey, ciphertext: keyBytes })
  } catch {
    throw new V1EnvelopeError('rsa', '[miniapp] v1 response key could not be decrypted')
  }
  if (blob.length !== V1_KEY_BLOB_BYTES) {
    throw new V1EnvelopeError('aes', '[miniapp] v1 response key blob has an unexpected length')
  }

  const key = blob.slice(0, AES_GCM_WIRE.KEY_LENGTH)
  const iv = blob.slice(AES_GCM_WIRE.KEY_LENGTH, AES_GCM_WIRE.KEY_LENGTH + AES_GCM_WIRE.IV_LENGTH)
  const tag = blob.slice(AES_GCM_WIRE.KEY_LENGTH + AES_GCM_WIRE.IV_LENGTH)
  const plaintext = aesGcmOpenParts(key, { iv, ct, tag })
  if (plaintext === null) {
    throw new V1EnvelopeError('aes', '[miniapp] v1 response field failed AES-GCM authentication')
  }
  return plaintext
}

/**
 * v1 请求字段加密（`beforeSign` 用）：fresh 32B AES key + 12B IV，RSA-OAEP(serverPub) 包
 * 32B key，AES-GCM 加密明文；返回 `base64(JSON{enc,key,iv,ct,tag})`。`randomBytes` 必须
 * 是 CSPRNG（miniapp 注入 wx 随机池，绝不 Math.random）。
 */
export async function encryptV1RequestField(
  plaintext: string,
  serverPublicKeyPem: string,
  provider: RsaProvider,
  randomBytes: (length: number) => Promise<Uint8Array>,
): Promise<string> {
  if (typeof plaintext !== 'string') {
    throw new V1EnvelopeError('parse', '[miniapp] v1 request field must be a string')
  }
  const key = await randomBytes(AES_GCM_WIRE.KEY_LENGTH)
  const iv = await randomBytes(AES_GCM_WIRE.IV_LENGTH)
  const parts = aesGcmSealParts(key, plaintext, iv)

  let wrapped: Uint8Array
  try {
    // 请求方向：RSA 只包 32B AES key；iv / tag 是 envelope 顶层字段（server
    // `decryptRequestValueWIthServerRsaPrivKey` 与 `openV1Envelope` 都要求 rawKey 恰好 32B）。
    wrapped = await provider.encryptOaep({ publicKey: serverPublicKeyPem, plaintext: key })
  } catch {
    throw new V1EnvelopeError('rsa', '[miniapp] v1 request key could not be encrypted')
  }

  const envelope: CipherEnvelope = {
    enc: 'AES_256_GCM',
    key: bytesToBase64(wrapped),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(parts.ct),
    tag: bytesToBase64(parts.tag),
  }
  return bytesToBase64(utf8ToBytes(JSON.stringify(envelope)))
}
