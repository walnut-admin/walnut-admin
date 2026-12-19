/**
 * 响应字段解密失败的受控错误（fail-closed）。
 *
 * 单独成模块是为了让 `store/modules/app` 等调用方可以只依赖错误类型做恢复判断，
 * 而不必 import `crypto.ts`（后者 import 了 app-security，会形成循环）。
 */

/** 解密失败发生在哪一步：信封/编码解析 → RSA 解包 → AES-GCM 解密。 */
export type ResponseDecryptStage = 'parse' | 'rsa' | 'aes'

export class ResponseDecryptError extends Error {
  /** 稳定错误码，供调用方 / 埋点按类型判断，不依赖 message。 */
  readonly code = 'RESPONSE_DECRYPT_FAILED'
  readonly stage: ResponseDecryptStage

  constructor(stage: ResponseDecryptStage) {
    // message 只含阶段，不含密文 / 信封 / 密钥 / 底层错误原文（避免随错误对象进日志）。
    super(`Failed to decrypt response value (${stage})`)
    this.name = 'ResponseDecryptError'
    this.stage = stage
  }
}

export function isResponseDecryptError(error: unknown): error is ResponseDecryptError {
  return error instanceof ResponseDecryptError
}
