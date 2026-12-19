import type { CryptoError } from '@walnut/crypto-sdk'
import type { ResponseDecryptStage } from './crypto-error'
import { decryptResponseField, isCryptoError } from '@walnut/crypto-sdk'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { ResponseDecryptError } from './crypto-error'

export { isResponseDecryptError, ResponseDecryptError } from './crypto-error'
export type { ResponseDecryptStage } from './crypto-error'

function toResponseStage(error: CryptoError): ResponseDecryptStage {
  if (error.stage === 'parse' || error.stage === 'rsa' || error.stage === 'aes') {
    return error.stage
  }
  return 'parse'
}

/**
 * 解密响应受保护字段；任何失败都抛 `ResponseDecryptError`（fail-closed，不吞 null）。
 * 原语与 v1 信封由 `@walnut/crypto-sdk` 的 `decryptResponseField` 提供；本文件只做
 * 「store 取私钥 → 调 SDK → 将 typed error 映射为既有 stage (parse|rsa|aes)」。
 * `/security/sign/aes-key` 自愈由 `sign-aes-key-recovery.ts` 显式接住。
 */
export async function decryptResponseValue(encryptedBase64: string): Promise<string> {
  try {
    const appStoreSecurity = useAppStoreSecurity()
    return await decryptResponseField(encryptedBase64, appStoreSecurity.getClientPrivKey)
  } catch (error) {
    if (error instanceof ResponseDecryptError) throw error
    if (isCryptoError(error)) throw new ResponseDecryptError(toResponseStage(error))
    throw new ResponseDecryptError('parse')
  }
}
