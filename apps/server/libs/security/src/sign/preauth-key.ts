import { SIGN_PREAUTH_KEY_TTL_SECONDS } from '@walnut-server/const/app/sign-v3'
import { SIGN_V3_ALG } from '@walnut/contract'
import { isP256Spki, verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import {
  buildPreAuthKeyPopRaw,
  preAuthKeyFingerprint,
  preAuthKeyKidForSpki,
} from '@walnut/sign-sdk/protocol'

/**
 * 设备级 pre-auth P-256 公钥（`pk1-`）——未登录 v3-pre 请求的验签根（pre-auth 设计 §5.2 / §5.4）。
 * 与设备 RSA 同生命周期（30 天）；不派生自任何既有材料；与会话 `sk1-` 存储 / 生命周期隔离。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md §3
 */
export { SIGN_PREAUTH_KEY_TTL_SECONDS }

export interface ISignPreAuthKeyRecord {
  v: 1
  state: 'active'
  activeKid: string
  alg: 'ES256'
  /** base64url(SPKI DER) */
  spki: string
  /** sha256(SPKI DER) 64hex */
  spkiSha256Hex: string
  /** 登记时设备 RSA 公钥指纹（换 RSA / reset 时随记录清除） */
  rsaFingerprint: string
  registeredAt: number
  expiresAt: number
}

export interface IParsedPreAuthKeyMaterial {
  kid: string
  alg: 'ES256'
  spki: string
  spkiSha256Hex: string
}

/**
 * 校验并归一 preAuthKey 的 `{kid, alg, publicKey}`（登记 challenge / initial 复用）。
 * `alg` 只允许 ES256；SPKI 走 crypto-sdk canonical P-256 校验；`kid` 必须等于 pk1 指纹派生值。
 * 非法 → null（调用方映射 40099）。
 */
export function parsePreAuthKeyMaterial(input: unknown): IParsedPreAuthKeyMaterial | null {
  if (input === null || typeof input !== 'object') return null
  const candidate = input as { kid?: unknown; alg?: unknown; publicKey?: unknown }
  if (candidate.alg !== SIGN_V3_ALG) return null
  if (typeof candidate.kid !== 'string' || typeof candidate.publicKey !== 'string') return null
  if (!isP256Spki(candidate.publicKey)) return null

  try {
    const kid = preAuthKeyKidForSpki(candidate.publicKey)
    const spkiSha256Hex = preAuthKeyFingerprint(candidate.publicKey)
    if (kid !== candidate.kid) return null
    return { kid, alg: SIGN_V3_ALG, spki: candidate.publicKey, spkiSha256Hex }
  } catch {
    return null
  }
}

/**
 * 校验设备 pre-auth key PoP（新私钥签 `walnut-preauth-key-pop-v1`；同一次 RSA challenge 的
 * nonce / deviceId / challengeId / 时间窗绑定）。失败 / 异常 → false（**先验后写**，失败不写状态）。
 */
export async function verifyPreAuthKeyPop(input: {
  material: IParsedPreAuthKeyMaterial
  signature: unknown
  deviceId: string
  challengeId: string
  nonce: string
  issuedAt: number
  expiresAt: number
}): Promise<boolean> {
  if (typeof input.signature !== 'string' || input.signature === '') return false

  let raw: string
  try {
    raw = buildPreAuthKeyPopRaw({
      purpose: 'register',
      deviceId: input.deviceId,
      kid: input.material.kid,
      alg: input.material.alg,
      spkiSha256Hex: input.material.spkiSha256Hex,
      challengeId: input.challengeId,
      nonce: input.nonce,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
    })
  } catch {
    return false
  }

  return verifyP256Sha256(input.material.spki, raw, input.signature)
}
