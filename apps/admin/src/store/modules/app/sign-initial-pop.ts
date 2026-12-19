import type { SecuritySignChallenge } from '@walnut/api-types'
import { base64ToBytes, bytesToUtf8, rsaOaepDecrypt } from '@walnut/crypto-sdk'

/**
 * `/security/sign/initial` 的持有证明（PoP）客户端编排（R2-A + R2-B）：
 * `POST challenge {rsaPubKey,force}` → 本机 non-extractable RSA-OAEP 私钥解 challenge 得 nonce
 * → `POST initial {rsaPubKey,force,challengeId,nonce}`；首次登记与 force 覆盖都必须 PoP。
 * 用 OAEP 解密而非 RSA 签名：WebCrypto 设备私钥是 OAEP-only（不能改做 RSASSA/PSS），解挑战证明
 * 的正是「能打开 `/aes-key` 信封的那把私钥」；纯 JS fallback 走同一 `rsaOaepDecrypt`。
 * R2-B：`force` 覆盖**已登记且不同**的公钥时，challenge 还带旧公钥密文 `previousChallenge` ——
 * 必须用旧私钥解出 `previousNonce` 一并提交；没有 / 解不开 → `old-key-proof-unavailable` /
 * `previous-challenge-decrypt-failed` → 调用方走 `POST /security/sign/reset` 或重置设备身份，不降级。
 */

export type SignInitialProofErrorCode =
  | 'challenge-decrypt-failed'
  | 'previous-challenge-decrypt-failed'
  | 'old-key-proof-unavailable'

/** 客户端 PoP 受控错误：message 只含类别 + 可操作提示，不携带 nonce / 密钥材料。 */
export class SignInitialProofError extends Error {
  readonly code: SignInitialProofErrorCode

  constructor(code: SignInitialProofErrorCode, message: string) {
    super(message)
    this.name = 'SignInitialProofError'
    this.code = code
  }
}

/** `/security/sign/initial` 请求体（PoP 字段：challengeId + 解出的 nonce；R2-B 另带 previousNonce） */
export interface SignInitialRequestInput {
  rsaPubKey: string
  force: boolean
  challengeId: string
  nonce: string
  /** R2-B：旧公钥 `previousChallenge` 解出的明文 nonce（仅换钥时出现） */
  previousNonce?: string
}

export interface RegisterSignPublicKeyWithProofInput {
  rsaPubKey: string
  privateKey: CryptoKey
  force: boolean
  /**
   * R2-B：已登记的旧私钥（**计划内换钥**时新旧私钥都在手 → 用它解 `previousChallenge`）。
   * 不传（或缺省）而服务端又要求旧 proof → `old-key-proof-unavailable`（旧钥已丢失，需要 reset）。
   */
  previousPrivateKey?: CryptoKey | null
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
 * R2-B：challenge 带 `previousChallenge` 时，必须用 `previousPrivateKey` 解出 `previousNonce`；
 * 没有旧私钥 → `old-key-proof-unavailable`（调用方走 reset / 新设备身份，不重试空转）。
 * 失败不吞错：网络 / 业务码原样抛给调用方（store 的 40012 / 40112 自愈依赖错误形状）。
 */
export async function registerSignPublicKeyWithProof(
  input: RegisterSignPublicKeyWithProofInput,
): Promise<void> {
  const challenge = await input.requestChallenge(input.rsaPubKey, input.force)

  const nonce = await decryptChallenge(input.privateKey, challenge.challenge, input.crypto)

  const previousChallenge = (challenge as SecuritySignChallenge & { previousChallenge?: unknown })
    .previousChallenge
  let previousNonce: string | undefined

  if (typeof previousChallenge === 'string' && previousChallenge !== '') {
    if (input.previousPrivateKey === undefined || input.previousPrivateKey === null) {
      throw new SignInitialProofError(
        'old-key-proof-unavailable',
        '服务端要求证明持有旧签名私钥才能换钥，但本机没有可用的旧私钥；需要通过安全验证重置签名密钥后重新登记。',
      )
    }

    try {
      previousNonce = await decryptSignInitialNonce(
        input.previousPrivateKey,
        previousChallenge,
        input.crypto,
      )
    } catch {
      throw new SignInitialProofError(
        'previous-challenge-decrypt-failed',
        '无法用本机旧私钥解开换钥挑战（旧密钥不匹配或响应损坏），请重试或重置签名密钥。',
      )
    }
  }

  await input.requestInitial({
    rsaPubKey: input.rsaPubKey,
    force: input.force,
    challengeId: challenge.challengeId,
    nonce,
    ...(previousNonce === undefined ? {} : { previousNonce }),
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

/** 是否「旧私钥不可用」类受控错误（调用方据此走 reset / 新设备身份，不重试空转）。 */
export function isOldKeyProofUnavailableError(error: unknown): boolean {
  return (
    error instanceof SignInitialProofError &&
    (error.code === 'old-key-proof-unavailable' ||
      error.code === 'previous-challenge-decrypt-failed')
  )
}
