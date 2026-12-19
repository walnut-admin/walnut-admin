import type { SecuritySignAesKey } from '@walnut/api-types'
import { isResponseDecryptError } from '@/utils/http/interceptors/response/crypto-error'

/**
 * 取 `/security/sign/aes-key` 响应体；把「响应字段解密失败」折算成 `null`。
 * `getSignAesKey` 的既有自愈依赖「拿不到 aesKey」触发 force 重登记客户端公钥；
 * 解密 fail-closed 后只有该端点有对应自愈，故仅捕获 `ResponseDecryptError`，
 * 其它错误（网络 / 业务码 / 取消）原样抛出，不误触发重登记。
 */
export async function fetchSignAesKeyPayload(
  request: () => Promise<SecuritySignAesKey>,
): Promise<SecuritySignAesKey | null> {
  try {
    return await request()
  } catch (error) {
    if (isResponseDecryptError(error)) return null
    throw error
  }
}
