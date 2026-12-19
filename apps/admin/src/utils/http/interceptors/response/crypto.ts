import type { CipherResponseEnvelope } from '@walnut/contract/crypto-wire'
import type { ResponseDecryptStage } from './crypto-error'
import {
  importAesKeyFromRaw,
  importRsaPrivateKey,
  rsaOaepDecrypt,
} from '@walnut/client/browser/crypto/shared'
import { aesGcmDecrypt } from '@walnut/client/browser/crypto/symmetric/aes-gcm'
import { base64ToUint8Array } from '@walnut/client/browser/crypto/transformer'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { ResponseDecryptError } from './crypto-error'

export { isResponseDecryptError, ResponseDecryptError } from './crypto-error'
export type { ResponseDecryptStage } from './crypto-error'

/**
 * 解密响应里由客户端 RSA 公钥保护的字段；任何失败都抛 `ResponseDecryptError`
 * （fail-closed），不再吞成 null 让拦截器按成功 resolve。错误只带失败阶段，
 * 不含密文 / 密钥 / 底层错误原文；成功路径不变。`/security/sign/aes-key`
 * 的既有自愈由 `store/modules/app/sign-aes-key-recovery.ts` 显式接住。
 */
export async function decryptResponseValue(encryptedBase64: string): Promise<string> {
  let stage: ResponseDecryptStage = 'parse'

  try {
    // 1. Parse encrypted payload
    const payloadStr = atob(encryptedBase64)
    const payload = JSON.parse(payloadStr) as CipherResponseEnvelope
    const ct = base64ToUint8Array(payload.cipher)
    const encKey = base64ToUint8Array(payload.key)

    // 2. Import RSA private key and decrypt to get AES-related data
    stage = 'rsa'
    const appStoreSecurity = useAppStoreSecurity()
    const rsaPrivateKey = await importRsaPrivateKey(appStoreSecurity.getClientPrivKey)
    const keyBlobBuf = await rsaOaepDecrypt(rsaPrivateKey, encKey)
    const keyBlob = new Uint8Array(keyBlobBuf)

    // 3. Split AES key, IV, and tag
    const aesKeyBytes = keyBlob.slice(0, 32) // 256-bit AES key
    const iv = keyBlob.slice(32, 44) // 12-byte IV
    const tag = keyBlob.slice(44, 60) // 16-byte tag

    // 4. Import AES key and decrypt
    stage = 'aes'
    const aesKey = await importAesKeyFromRaw(aesKeyBytes.buffer)
    const plainText = await aesGcmDecrypt(aesKey, { iv, ct, tag })

    // `aesGcmDecrypt` 内部把 WebCrypto 失败吞成 null —— 这里必须再判一次，
    // 否则认证失败会以 null 漏出本函数（旧实现的同一个漏洞）。
    if (plainText === null) throw new ResponseDecryptError('aes')

    return plainText
  } catch (error) {
    if (error instanceof ResponseDecryptError) throw error
    throw new ResponseDecryptError(stage)
  }
}
