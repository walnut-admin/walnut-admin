import { Buffer } from 'node:buffer'
import { SIGN_V3_SIGNATURE_PATTERN } from '@walnut/contract'
import { isP256Spki, p256Fingerprint, verifyP256Sha256 } from '@walnut/crypto-sdk/p256'

/**
 * 会话 P-256（ES256）公钥 / 验签原语（服务端）——直接消费 `@walnut/crypto-sdk/p256`：
 * - SPKI 严格校验（canonical 91B P-256 DER）`isP256Spki`；指纹 / kid `p256Fingerprint`（与
 *   `@walnut/sign-sdk/protocol` 的 `sessionKeyFingerprint` / `sessionKeyKidForSpki` golden 同值）；
 * - ECDSA 验签 `verifyP256Sha256`（P-256 + SHA-256，64B `r||s`，接受 high-S；永不抛）。
 * SPKI / 验签 / 指纹全部走 crypto-sdk，不在 server 自写 P-256 数学或 DER 解析。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md §3.2
 */

/** P-256 未压缩点 SPKI DER 固定 91 字节（canonical；带 padding / 压缩点 / 其它曲线一律拒绝）。 */
export const P256_SPKI_DER_BYTES = 91

export interface IParsedSessionKeyPublicKey {
  /** 原样（base64url 无 padding）SPKI */
  spki: string
  spkiDer: Buffer
  /** sha256(SPKI DER) 64 位小写 hex */
  fp: string
  /** `sk1-` + base64url(SHA-256(SPKI DER)[0..12]) */
  kid: string
}

/**
 * 解析并严格校验 P-256 SPKI（canonical 91B DER、EC、prime256v1、点位合法）。
 * 失败返回 null（由调用方映射 40128 `kid_mismatch` / `pop_invalid` / 40126 `key_invalid`）。
 */
export function parseSessionKeyPublicKey(spkiBase64Url: string): IParsedSessionKeyPublicKey | null {
  if (
    typeof spkiBase64Url !== 'string' ||
    spkiBase64Url.length === 0 ||
    spkiBase64Url.length > 256
  ) {
    return null
  }
  if (!isP256Spki(spkiBase64Url)) return null

  try {
    const { fp, kid } = p256Fingerprint(spkiBase64Url)
    return {
      spki: spkiBase64Url,
      spkiDer: Buffer.from(spkiBase64Url, 'base64url'),
      fp,
      kid,
    }
  } catch {
    return null
  }
}

/**
 * ES256 验签（P-256 + SHA-256；签名 = base64url 64B `r||s`，IEEE P1363）。
 * 只使用服务端会话记录里的 SPKI；不信任客户端自报 alg / 曲线。永不抛：非法输入 / 验签失败 → false。
 * 不强制 low-S（ADR §3.2：标准 ECDSA 验证通过即可）。
 */
export async function verifySessionKeyEs256(
  spkiBase64Url: string,
  message: string,
  signatureBase64Url: string,
): Promise<boolean> {
  if (
    typeof signatureBase64Url !== 'string' ||
    !SIGN_V3_SIGNATURE_PATTERN.test(signatureBase64Url)
  ) {
    return false
  }
  return verifyP256Sha256(spkiBase64Url, message, signatureBase64Url)
}
