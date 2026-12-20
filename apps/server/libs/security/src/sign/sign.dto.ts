import type { IWalnutAdminConstVerifyMethod } from '@walnut/contract/security'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminConstVerifyMethod } from '@walnut/contract/security'

/**
 * 设备级 pre-auth P-256 公钥（`pk1-`）登记片段：挂在既有 `/sign/challenge` + `/sign/initial`
 * 的可选 `preAuthKey` 上（pre-auth B2 设计 §5.4）。`signature` 仅 `/initial` 需要（P-256 PoP）。
 */
export class SecuritySignPreAuthKeyDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 32 },
    swaggerOptions: {
      description: 'device pre-auth P-256 key id (pk1-<16 base64url>; fingerprint-derived)',
    },
  })
  kid: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 16 },
    swaggerOptions: { description: 'only ES256 is accepted' },
  })
  alg: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 512 },
    swaggerOptions: {
      description: 'base64url(SPKI DER) of the device pre-auth P-256 public key',
    },
  })
  publicKey: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true, minLen: 1, maxLen: 128 },
    swaggerOptions: {
      required: false,
      description:
        'P-256 PoP signature over walnut-preauth-key-pop-v1 (required on POST /security/sign/initial)',
    },
  })
  signature: string
}

/**
 * `POST /security/sign/initial` 请求。
 *
 * R2 PoP（持有证明）：需要写入（首次登记 / force 覆盖）时，必须先调
 * `POST /security/sign/challenge` 拿一次性 challenge，再带回 `challengeId` + 解密出的
 * `nonce`（证明持有**本次提交的**私钥）。字段保持 optional 是为了兼容「已登记且
 * force=false / 同钥 force」这类**不写缓存**的幂等读路径（旧客户端仍可走）；任何写路径
 * 缺证明都会被服务端以 40099 拒绝。
 */
export class SecuritySignHandShakeRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 8192 },
    swaggerOptions: {
      description: 'rsa pubkey (SPKI PEM, RSA 2048-4096)',
    },
  })
  rsaPubKey: string

  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    swaggerOptions: {
      description:
        'force update client rsa pub key in cache (still requires proof of possession of the submitted key)',
    },
  })
  force: boolean

  /** `POST /security/sign/challenge` 返回的一次性 challenge id（写路径必填） */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true, minLen: 1, maxLen: 128 },
    swaggerOptions: {
      required: false,
      description:
        'one-time challenge id issued by POST /security/sign/challenge (required for writes)',
    },
  })
  challengeId?: string

  /** 用**本次提交的私钥**解 `challenge`（RSA-OAEP-SHA256 密文）得到的明文 nonce */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true, minLen: 1, maxLen: 256 },
    swaggerOptions: {
      required: false,
      description: 'plaintext nonce decrypted from `challenge` with the submitted private key',
    },
  })
  nonce?: string

  /**
   * R2-B：`challenge.previousChallenge`（旧公钥 RSA-OAEP 密文）用**已登记旧私钥**解出的明文 nonce。
   * 仅当 `force` 覆盖一把已登记且与本次提交不同的公钥时必填；首次登记 / 同钥 force 忽略。
   */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true, minLen: 1, maxLen: 256 },
    swaggerOptions: {
      required: false,
      description:
        'plaintext nonce decrypted from `previousChallenge` with the currently registered (old) private key; required when force replaces a different registered key',
    },
  })
  previousNonce?: string

  /**
   * 可选：同一次 RSA PoP 登记中一并登记设备级 pre-auth P-256 公钥（未登录 v3-pre 请求验签用）。
   * 带此字段时须带 challengeId + nonce + `force=true`（RSA 已登记时）；P-256 PoP 失败 40099 且不写任何状态。
   */
  @WalnutAdminDecoratorFieldObject(SecuritySignPreAuthKeyDTO, {
    validateOptions: { required: false, nestedWhenPresent: true },
    swaggerOptions: {
      required: false,
      description:
        'optional device pre-auth P-256 public key enrollment (kid/alg/publicKey/signature over the same RSA challenge)',
    },
  })
  preAuthKey?: SecuritySignPreAuthKeyDTO
}

/** `POST /security/sign/challenge` 请求：PoP 挑战申请（不写公钥缓存，只落一次性挑战记录） */
export class SecuritySignChallengeRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 8192 },
    swaggerOptions: {
      description: 'rsa pubkey the caller wants to prove possession of (SPKI PEM, RSA 2048-4096)',
    },
  })
  rsaPubKey: string

  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    swaggerOptions: {
      description: 'whether the follow-up initial call will force-replace the registered key',
    },
  })
  force: boolean

  /** 可选：为同一次 RSA PoP 登记绑定设备级 pre-auth P-256 公钥（指纹写入 challenge 记录）。 */
  @WalnutAdminDecoratorFieldObject(SecuritySignPreAuthKeyDTO, {
    validateOptions: { required: false, nestedWhenPresent: true },
    swaggerOptions: {
      required: false,
      description:
        'optional device pre-auth P-256 public key (kid/alg/publicKey) to bind into this challenge',
    },
  })
  preAuthKey?: SecuritySignPreAuthKeyDTO
}

/**
 * `POST /security/sign/challenge` 响应。
 *
 * `challenge` = RSA-OAEP-SHA256(提交的公钥, nonce) 的 base64 密文；客户端用对应私钥解出
 * nonce 明文回传给 `/sign/initial`（PoP）—— 首次登记与 force 覆盖都要求这一步。
 * 绑定 deviceId + 提交公钥指纹 + force；一次性、短 TTL。
 */
export class SecuritySignChallengeResponseDTO {
  constructor(partial: Partial<SecuritySignChallengeResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { description: 'one-time challenge id (single use, short TTL)' },
  })
  challengeId: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      description:
        'base64 RSA-OAEP-SHA256 ciphertext of the PoP nonce, encrypted to the submitted key',
    },
  })
  challenge: string

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: { description: 'challenge expiry (epoch ms)' },
  })
  expiresAt: number

  /**
   * challenge 签发时刻（epoch ms）——pre-auth P-256 PoP 原文需要 `issuedAt` / `expiresAt` 两值；
   * 既有客户端忽略该新增字段（仅当 `challenge` 请求带 `preAuthKey` 时用于构造 PoP 原文）。
   */
  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      required: false,
      description:
        'challenge issue time (epoch ms); used by pre-auth P-256 PoP when preAuthKey is bound',
    },
  })
  issuedAt?: number

  /**
   * R2-B：`force` 覆盖一把已登记且不同的公钥时，用**旧公钥**加密的 `previousNonce` 密文
   * （RSA-OAEP-SHA256）。旧私钥已丢失 / 损坏的客户端解不开它 → 走 `POST /security/sign/reset`。
   * 首次登记 / 同钥 force 不出现该字段。
   */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true, minLen: 1, maxLen: 4096 },
    swaggerOptions: {
      required: false,
      description:
        'base64 RSA-OAEP-SHA256 ciphertext of the previous-key nonce, encrypted to the currently registered old key (only present when force replaces a different registered key)',
    },
  })
  previousChallenge?: string
}

/**
 * `POST /security/sign/reset` 请求：旧钥丢失 / 损坏时的安全重置（清 RSA 公钥 + aesKey + sign ticket）。
 *
 * 认证：有效 AT + 设备绑定（浏览器签名 DEVICE_ID cookie / native AT 绑定的 x-device-id）。
 * 高敏验证（任一通过即可，服务端按 ACCOUNT_CRITICAL + IDENTITY_MANAGE 口径）：
 * - 本设备已有同口径 sensitive 授权（15 分钟内做过高敏验证）；
 * - **重新登录证明**：当前会话 `createdAt` 在窗口内（登录后立刻丢钥恢复；refresh 不会续期该时间）；
 * - 请求内联 `method + credential`（MFA / SMS / Email 验证码，复用登录链同一验证内核）。
 * 都没有 → 40119（meta 带 level / operationType / availableMethods）。
 */
export class SecuritySignResetRequestDTO {
  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstVerifyMethod, {
    default: null,
    validateOptions: { optional: true },
    swaggerOptions: {
      required: false,
      description:
        'optional inline step-up factor (mfa / sms / email); omit when a fresh login or an existing sensitive grant already covers the reset',
    },
  })
  method: IWalnutAdminConstVerifyMethod | null

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true, minLen: 1, maxLen: 64 },
    swaggerOptions: {
      required: false,
      description: 'step-up credential for `method` (TOTP / backup code / OTP); never logged',
    },
  })
  credential?: string
}

/**
 * `POST /security/sign/aes-key` 响应。`aesKey` 被 `@WalnutAdminDecoratorEncryptResponse`
 * 替换为**握手 RSA 信封字符串**（客户端用本地私钥解密还原明文 AES key）——文档层仍按
 * string 声明，形态由 wire 事实决定（服务端不反序列化信封）。
 */
export class SecuritySignSessionKeyResponseDTO {
  constructor(partial: Partial<SecuritySignSessionKeyResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      description:
        'encrypted aes key payload string (RSA envelope of the session AES key; decrypt with the client private key from the sign handshake)',
    },
  })
  aesKey: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      description: 'hkdf info',
    },
  })
  hkdfInfo: string
}
