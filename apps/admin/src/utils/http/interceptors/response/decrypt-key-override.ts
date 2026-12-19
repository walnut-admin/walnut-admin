export type ResponseDecryptKey = CryptoKey | string

let override: readonly ResponseDecryptKey[] | null = null

/**
 * 迁移验证专用：临时把响应解密限制到指定候选密钥（新 non-extractable 私钥或旧 PEM），
 * 不能把双读兜底成功误当成新密钥已生效。迁移在 Web Lock 内串行；其它时刻为 null。
 */
export async function withResponseDecryptKeys<T>(
  keys: readonly ResponseDecryptKey[],
  task: () => Promise<T>,
): Promise<T> {
  const previous = override
  override = [...keys]
  try {
    return await task()
  } finally {
    override = previous
  }
}

export function getResponseDecryptKeyOverride(): readonly ResponseDecryptKey[] | null {
  return override
}
