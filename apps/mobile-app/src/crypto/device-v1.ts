import type { RsaPrivateKeyInput, RsaProvider } from '@walnut/crypto-sdk'
import type { DeviceV1AesGcmPort } from '@walnut/device-identity-sdk'
import type { MobileCryptoMode } from './webcrypto'
import { bytesToUtf8, decryptResponseFieldWithProvider, utf8ToBytes } from '@walnut/crypto-sdk'

/**
 * mobile 的 v1 响应字段解包平台适配（**不是**第二套编解码实现）：
 * wire 解析 / RSA-OAEP（RsaProvider 句柄）/ 60B key blob / AES-GCM 都走 `@walnut/crypto-sdk`
 * `decryptResponseFieldWithProvider`；本文件只按 mobile 选定模式注入 AES-256-GCM：
 * - `webcrypto`：用 crypto-sdk 的 WebCrypto AES-GCM（不注入端口）；
 * - `pure-js`：动态 import `purejs-aes-gcm`（只进 fallback chunk）作为纯 JS AES 端口。
 * 失败为 typed `CryptoError`（stage parse / rsa / aes）。
 */

let pureJsAesPort: DeviceV1AesGcmPort | null = null

function getPureJsAesPort(): DeviceV1AesGcmPort {
  pureJsAesPort ??= {
    async encrypt({ key, iv, plaintext }) {
      const { aesGcmSealParts } = await import('./purejs-aes-gcm')
      const parts = aesGcmSealParts(key, bytesToUtf8(plaintext), iv)
      return { ct: parts.ct, tag: parts.tag }
    },
    async decrypt({ key, iv, ct, tag }) {
      const { aesGcmOpenParts } = await import('./purejs-aes-gcm')
      const plaintext = aesGcmOpenParts(key, { iv, ct, tag })
      return plaintext === null ? null : utf8ToBytes(plaintext)
    },
  }
  return pureJsAesPort
}

export interface OpenV1ResponseOptions {
  mode: MobileCryptoMode
  provider: RsaProvider
  privateKey: RsaPrivateKeyInput
}

/** 解开 v1 响应信封字段；返回 UTF-8 明文。任何失败抛 `CryptoError`。 */
export async function openV1ResponseField(
  encoded: string,
  options: OpenV1ResponseOptions,
): Promise<string> {
  return await decryptResponseFieldWithProvider(encoded, options.privateKey, {
    rsaProvider: options.provider,
    ...(options.mode === 'webcrypto' ? {} : { aesGcm: getPureJsAesPort() }),
  })
}
