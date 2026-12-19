import type { SecuritySignChallenge } from '@walnut/api-types'
import { base64ToBytes, bytesToUtf8, rsaOaepDecrypt } from '@walnut/crypto-sdk'

/**
 * `/security/sign/initial` 的持有证明（PoP）客户端编排（R2，用户拍板方案 A）：
 * `POST challenge {rsaPubKey,force}` → 本机 non-extractable RSA-OAEP 私钥解 challenge
 * 得 nonce → `POST initial {rsaPubKey,force,challengeId,nonce}`；首次登记与 force 覆盖都必须 PoP。
 * 用 OAEP 解密而非 RSA 签名：WebCrypto 设备私钥是 OAEP-only（不能改做 RSASSA/PSS），解挑战证明
 * 的正是「能打开 `/aes-key` 信封的那把私钥」；纯 JS fallback 走同一 `rsaOaepDecrypt`。
 * 边界（A）：只证明新私钥；旧公钥 proof / 设备绑定是后续 B 类加固。
 */

export type SignInitialProofErrorCode = 'challenge-decrypt-failed'

/** 客户端 PoP 受控错误：message 只含类别 + 可操作提示，不携带 nonce / 密钥材料。 */
export class SignInitialProofError extends Error {
  readonly code: SignInitialProofErrorCode

  constructor(code: SignInitialProofErrorCode, message: string) {
    super(message)
    this.name = 'SignInitialProofError'
    this.code = code
  }
}

/** `/security/sign/initial` 请求体（PoP 字段：challengeId + 解出的 nonce） */
export interface SignInitialRequestInput {
  rsaPubKey: string
  force: boolean
  challengeId: string
  nonce: string
}

export interface RegisterSignPublicKeyWithProofInput {
  rsaPubKey: string
  privateKey: CryptoKey
  force: boolean
  requestChallenge: (rsaPubKey: string, force: boolean) => Promise<SecuritySignChallenge>
  requestInitial: (input: SignInitialRequestInput) => Promise<unknown>
  /** 测试注入点 / 纯 JS 兜底 provider */
  crypto?: Crypto
}

/**
 * 解 RSA-OAEP 挑战密文 → 明文 nonce（UTF-8 字符串）。
 * base64 密文按标准 base64 解；`rsaOaepDecrypt` 失败抛 `CryptoError`，由调用方归一成受控错误。
 */
export async function decryptSignInitialNonce(
  privateKey: CryptoKey,
  challengeBase64: string,
  crypto?: Crypto,
): Promise<string> {
  const plaintext = await rsaOaepDecrypt(
    privateKey,
    base64ToBytes(challengeBase64),
    crypto === undefined ? {} : { crypto },
  )

  return bytesToUtf8(plaintext)
}

/**
 * 申请挑战 → 解 nonce → 提交 initial。
 * 失败不吞错：网络 / 业务码原样抛给调用方（store 的 40012 / 40112 自愈依赖错误形状）。
 */
export async function registerSignPublicKeyWithProof(
  input: RegisterSignPublicKeyWithProofInput,
): Promise<void> {
  const challenge = await input.requestChallenge(input.rsaPubKey, input.force)

  const nonce = await decryptChallenge(input.privateKey, challenge.challenge, input.crypto)

  await input.requestInitial({
    rsaPubKey: input.rsaPubKey,
    force: input.force,
    challengeId: challenge.challengeId,
    nonce,
  })
}

async function decryptChallenge(
  privateKey: CryptoKey,
  challengeBase64: string,
  crypto: Crypto | undefined,
): Promise<string> {
  try {
    return await decryptSignInitialNonce(privateKey, challengeBase64, crypto)
  } catch {
    throw new SignInitialProofError(
      'challenge-decrypt-failed',
      '无法解开服务端下发的签名初始化挑战（本机密钥与挑战不匹配或响应损坏），请重试。',
    )
  }
}
