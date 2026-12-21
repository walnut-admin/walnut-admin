import type { RsaPrivateKeyInput, RsaProvider } from '@walnut/crypto-sdk'
import type { DeviceV1AesGcmPort } from '@walnut/device-identity-sdk'
import {
  bytesToUtf8,
  CryptoError,
  decryptResponseFieldWithProvider,
  encryptRequestFieldWithProvider,
  utf8ToBytes,
} from '@walnut/crypto-sdk'
import { aesGcmOpenParts, aesGcmSealParts } from './aes-gcm'

/**
 * miniapp 的 v1 字段信封平台适配（**不是**第二套编解码实现）：
 * wire 解析 / RSA-OAEP / 60B key blob / 明文校验全部在 `@walnut/crypto-sdk` 的
 * `encryptRequestFieldWithProvider` / `decryptResponseFieldWithProvider`（RsaProvider 句柄入口）；
 * 本文件只提供小程序没有 WebCrypto 的纯 JS AES-256-GCM 分段端口（`utils/aes-gcm.ts`），
 * 以及把当前 `RsaProvider` + 设备私钥句柄接到 crypto-sdk 的薄封装。
 *
 * 失败均为 typed `CryptoError`（`stage: parse | rsa | aes`），不返回半成品 / 不把密文当明文。
 */

/** 小程序纯 JS AES-256-GCM 端口（无 AAD；v1 固定 12B IV / 16B tag）。 */
export const miniAppAesGcmPort: DeviceV1AesGcmPort = {
  encrypt({ key, iv, plaintext }) {
    const sealed = aesGcmSealParts(key, bytesToUtf8(plaintext), iv)
    return { ct: sealed.ct, tag: sealed.tag }
  },
  decrypt({ key, iv, ct, tag }) {
    const plaintext = aesGcmOpenParts(key, { iv, ct, tag })
    return plaintext === null ? null : utf8ToBytes(plaintext)
  },
}

/**
 * v1 响应字段解包（`/sign/aes-key` 的 `aesKey` 字段与 `@EncryptResponse` 字段同格式）：
 * `provider` 必须是生成 / 导入 `privateKey` 句柄的同一个 RsaProvider。
 */
export async function decryptV1ResponseField(
  encoded: string,
  provider: RsaProvider,
  privateKey: RsaPrivateKeyInput,
): Promise<string> {
  return await decryptResponseFieldWithProvider(encoded, privateKey, {
    rsaProvider: provider,
    aesGcm: miniAppAesGcmPort,
  })
}

/**
 * v1 请求字段加密（`beforeSign` 用）：fresh 32B AES key + 12B IV，`provider.encryptOaep` 包 key，
 * AES-256-GCM 加密明文；返回 `base64(JSON{enc,key,iv,ct,tag})`。`randomBytes` 必须是 CSPRNG
 * （miniapp 注入 wx 随机池，绝不 Math.random）。
 */
export async function encryptV1RequestField(
  plaintext: string,
  serverPublicKeyPem: string,
  provider: RsaProvider,
  randomBytes: (length: number) => Promise<Uint8Array>,
): Promise<string> {
  if (typeof plaintext !== 'string') {
    throw new CryptoError('invalid-input', { stage: 'parse' })
  }
  return await encryptRequestFieldWithProvider(plaintext, serverPublicKeyPem, {
    rsaProvider: provider,
    aesGcm: miniAppAesGcmPort,
    random: randomBytes,
  })
}
