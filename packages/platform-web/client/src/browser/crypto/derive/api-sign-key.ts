import { hkdfSha256 } from '../kdf/hkdf-sha256'
import { base64ToArrayBuffer } from '../transformer'

/**
 * 派生 API 签名密钥
 *
 * 算法：sessionDerivedKey = HKDF-SHA256(sessionKeyHash, aesKey, info)
 *
 */
export async function deriveApiSignKey(
  sessionKey: string,
  aesKey: string,
  hkdfInfo: string,
): Promise<ArrayBuffer> {
  // 1. 将 base64 编码的 session key 解码为 ArrayBuffer
  const sessionKeyBytes = base64ToArrayBuffer(sessionKey)

  // 2. 计算 Session Key 的 SHA256 哈希（与服务端保持一致）
  const sessionKeyHash = await crypto.subtle.digest('SHA-256', sessionKeyBytes)

  // 3. 将 AES Key 字符串转换为 ArrayBuffer（作为 salt）
  const aesKeyBytes = new TextEncoder().encode(aesKey).buffer

  // 4. 将用途标识字符串转换为 ArrayBuffer
  const infoBytes = new TextEncoder().encode(hkdfInfo).buffer

  // 5. 使用 HKDF 派生签名密钥
  const derivedKey = await hkdfSha256(
    sessionKeyHash, // IKM
    aesKeyBytes, // salt
    infoBytes, // info
    32, // 输出 32 字节
  )

  return derivedKey
}
