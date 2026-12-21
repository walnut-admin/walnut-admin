import type { SecuritySignChallenge } from '@walnut/api-types'
import type { P256PrivateKeyInput } from '@walnut/crypto-sdk/p256'
import type { DeviceHandshakeTransport, DevicePopExtensions } from '@walnut/device-identity-sdk'
import { signP256Sha256 } from '@walnut/crypto-sdk/p256'
import { createWebCryptoDeviceKeyCryptoPort, runSignInitialPop } from '@walnut/device-identity-sdk'
import { isDeviceIdentityError } from '@walnut/device-identity-sdk/errors'
import { buildPreAuthKeyPopRaw } from '@walnut/sign-sdk/protocol'

/**
 * admin 设备 PoP 适配层（**不是**状态机）：challenge → 解 nonce → initial 与 R2-B 旧钥 proof 已归
 * `@walnut/device-identity-sdk` 的 `runSignInitialPop`。本文件只保留：
 * - pre-auth B2 `preAuthKey` 扩展（同 challenge 绑定 P-256 公钥 + P-256 PoP 签名，经 `popExtensions`
 *   透传；SDK 只透传 `extra`，不覆盖核心 PoP 字段）；
 * - `SignInitialProofError` 兼容错误面（bootstrap / 旧 code 依赖），由 SDK 错误归一映射而来；
 * - `registerSignPublicKeyWithProof` 兼容入口：仅 pre-auth 登记与单测用（PoP 仍由 SDK 执行）。
 * 标准登记 / 换钥 / reset 走 `device-identity.ts` 的 SDK root（`registerKey` / `rotateKey` / `resetKey`）。
 */

export type SignInitialProofErrorCode =
  | 'challenge-decrypt-failed'
  | 'previous-challenge-decrypt-failed'
  | 'old-key-proof-unavailable'
  | 'preauth-challenge-issued-at-missing'
  | 'preauth-pop-sign-failed'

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
  /** pre-auth B2：随同一次 RSA challenge 绑定的设备级 P-256 公钥 + PoP */
  preAuthKey?: SignInitialPreAuthKeyPayload
}

/** `preAuthKey` 登记载荷（与 server `SecuritySignPreAuthKeyDTO` 对齐；signature 仅 initial 用）。 */
export interface SignInitialPreAuthKeyPayload {
  kid: string
  alg: 'ES256'
  publicKey: string
  signature?: string
}

/** 客户端侧待登记的 pre-auth P-256 材料（新候选在 manifest 成功前不落盘）。 */
export interface SignInitialPreAuthKeyInput {
  kid: string
  spki: string
  fp: string
  /** 不可导出私钥句柄（`@walnut/crypto-sdk/p256` private handle） */
  material: unknown
  /** canonical 的 deviceId（服务端签名 DEVICE_ID cookie 的客户端同源值） */
  deviceId: string
  /** 单测注入：对 PoP 原文签名；缺省用真实 P-256 provider */
  sign?: (raw: string) => Promise<string>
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
  /** pre-auth B2：同一 challenge 绑定设备级 P-256 公钥并证明持有（可选；不影响旧路径）。 */
  preAuthKey?: SignInitialPreAuthKeyInput
  requestChallenge: (
    rsaPubKey: string,
    force: boolean,
    preAuthKey?: SignInitialPreAuthKeyPayload,
  ) => Promise<SecuritySignChallenge>
  requestInitial: (input: SignInitialRequestInput) => Promise<unknown>
  /** 测试注入点 / 纯 JS 兜底 provider */
  crypto?: Crypto
}

/** 把 SDK 的 v1 信封 challenge 校验结果收敛为 admin `SignInitialRequestInput` 形状（无 extra）。 */
function toLegacyInitialRequest(
  rsaPubKey: string,
  input: {
    force: boolean
    challengeId: string
    nonce: string
    previousNonce?: string
    extra?: Record<string, unknown>
  },
): SignInitialRequestInput {
  const preAuthKey =
    input.extra !== undefined && input.extra.preAuthKey !== undefined
      ? (input.extra.preAuthKey as SignInitialPreAuthKeyPayload)
      : undefined
  return {
    rsaPubKey,
    force: input.force,
    challengeId: input.challengeId,
    nonce: input.nonce,
    ...(input.previousNonce === undefined ? {} : { previousNonce: input.previousNonce }),
    ...(preAuthKey === undefined ? {} : { preAuthKey }),
  }
}

/**
 * admin pre-auth B2 扩展：challenge 带 `preAuthKey` 公钥绑定，initial 带 P-256 PoP 签名。
 * P-256 的生成 / 存储 / 清理由 `preauth-key.ts` 拥有；本 hook 只做「签名并拼字段」。
 */
export function buildPreAuthKeyPopExtensions(
  preAuthKey: SignInitialPreAuthKeyInput,
): DevicePopExtensions {
  const publicPart: SignInitialPreAuthKeyPayload = {
    kid: preAuthKey.kid,
    alg: 'ES256',
    publicKey: preAuthKey.spki,
  }
  return {
    challengeExtra: () => ({ preAuthKey: publicPart }),
    initialExtra: async ({ challenge, nonce }) => {
      if (typeof challenge.issuedAt !== 'number' || !Number.isFinite(challenge.issuedAt)) {
        throw new SignInitialProofError(
          'preauth-challenge-issued-at-missing',
          '服务端挑战缺少 issuedAt，无法构造 pre-auth P-256 持有证明；请确认服务端已升级后重试。',
        )
      }
      let signature: string
      try {
        const popRaw = buildPreAuthKeyPopRaw({
          purpose: 'register',
          deviceId: preAuthKey.deviceId,
          kid: preAuthKey.kid,
          alg: 'ES256',
          spkiSha256Hex: preAuthKey.fp,
          challengeId: challenge.challengeId,
          nonce,
          issuedAt: challenge.issuedAt,
          // 与旧实现同语义：服务端 `expiresAt` 缺席时按原值传 undefined → build 抛错 → 归
          // preauth-pop-sign-failed（`SignInitialProofError`），不伪造过期时间。
          expiresAt: challenge.expiresAt as number,
        })
        signature = preAuthKey.sign
          ? await preAuthKey.sign(popRaw)
          : await signP256Sha256(preAuthKey.material as P256PrivateKeyInput, popRaw)
      } catch {
        throw new SignInitialProofError(
          'preauth-pop-sign-failed',
          '无法对 pre-auth P-256 持有证明签名（本机密钥不可用或挑战数据异常）。',
        )
      }
      return { preAuthKey: { ...publicPart, signature } }
    },
  }
}

/** 构造只服务本文件 `registerSignPublicKeyWithProof` 的 transport（回调式；标准路径用 API transport）。 */
function createCallbackTransport(
  input: RegisterSignPublicKeyWithProofInput,
): DeviceHandshakeTransport {
  return {
    async challenge(request) {
      const preAuthKey =
        request.extra !== undefined && request.extra.preAuthKey !== undefined
          ? (request.extra.preAuthKey as SignInitialPreAuthKeyPayload)
          : undefined
      return await (preAuthKey === undefined
        ? input.requestChallenge(request.rsaPubKey, request.force)
        : input.requestChallenge(request.rsaPubKey, request.force, preAuthKey))
    },
    async initial(request) {
      return await input.requestInitial(
        toLegacyInitialRequest(request.rsaPubKey, {
          force: request.force,
          challengeId: request.challengeId,
          nonce: request.nonce,
          ...(request.previousNonce === undefined ? {} : { previousNonce: request.previousNonce }),
          ...(request.extra === undefined ? {} : { extra: request.extra }),
        }),
      )
    },
    async aesKey() {
      throw new Error('[admin] callback PoP transport does not fetch aes-key')
    },
    async reset() {
      throw new Error('[admin] callback PoP transport does not reset keys')
    },
  }
}

/** 从错误链中找 `SignInitialProofError` / 带数字业务码的原始错误（adapter 归一后的 cause）。 */
export function findSignInitialCause(error: unknown): unknown {
  let current: unknown = error
  for (let depth = 0; depth < 8; depth += 1) {
    if (current instanceof SignInitialProofError) return current
    if (typeof current === 'object' && current !== null) {
      const code = (current as { code?: unknown }).code
      if (typeof code === 'number' && Number.isFinite(code)) return current
      current = (current as { cause?: unknown }).cause
      continue
    }
    return undefined
  }
  return undefined
}

/** SDK `DeviceIdentityError` → admin 旧错误面（只映射 PoP 类别；其它原样返回给调用方）。 */
export function toSignInitialProofError(error: unknown): unknown {
  if (error instanceof SignInitialProofError) return error
  if (!isDeviceIdentityError(error)) return error
  const cause = findSignInitialCause(error)
  if (cause !== undefined) return cause
  if (error.code === 'old-key-proof-required') {
    return new SignInitialProofError(
      'old-key-proof-unavailable',
      '服务端要求证明持有旧签名私钥才能换钥，但本机没有可用的旧私钥；需要通过安全验证重置签名密钥后重新登记。',
    )
  }
  if (error.code === 'previous-challenge-decrypt-failed') {
    return new SignInitialProofError(
      'previous-challenge-decrypt-failed',
      '无法用本机旧私钥解开换钥挑战（旧密钥不匹配或响应损坏），请重试或重置签名密钥。',
    )
  }
  if (error.code === 'challenge-decrypt-failed') {
    return new SignInitialProofError(
      'challenge-decrypt-failed',
      '无法解开服务端下发的签名初始化挑战（本机密钥与挑战不匹配或响应损坏），请重试。',
    )
  }
  return error
}

/** 是否「旧私钥不可用」类受控错误（调用方据此走 reset / 新设备身份，不重试空转）。 */
export function isOldKeyProofUnavailableError(error: unknown): boolean {
  const candidate = error instanceof SignInitialProofError ? error : findSignInitialCause(error)
  return (
    candidate instanceof SignInitialProofError &&
    (candidate.code === 'old-key-proof-unavailable' ||
      candidate.code === 'previous-challenge-decrypt-failed')
  )
}

/**
 * admin 兼容入口：用 SDK `runSignInitialPop` 执行一轮 PoP（含 pre-auth B2 扩展）。
 * 标准登记 / 换钥不再走这里（`device-identity.ts` 的 `registerKey` / `rotateKey`）；本入口供
 * pre-auth 登记（不换 RSA 钥、不清材料）与 PoP 单测使用。错误已归一为 admin 旧错误面。
 */
export async function registerSignPublicKeyWithProof(
  input: RegisterSignPublicKeyWithProofInput,
): Promise<void> {
  const extensions =
    input.preAuthKey === undefined ? undefined : buildPreAuthKeyPopExtensions(input.preAuthKey)
  try {
    await runSignInitialPop({
      crypto: createWebCryptoDeviceKeyCryptoPort(input.crypto),
      transport: createCallbackTransport(input),
      publicKeyPem: input.rsaPubKey,
      privateKey: input.privateKey,
      force: input.force,
      previousPrivateKey: input.previousPrivateKey ?? null,
      ...(extensions === undefined ? {} : { extensions }),
    })
  } catch (error) {
    throw toSignInitialProofError(error)
  }
}
