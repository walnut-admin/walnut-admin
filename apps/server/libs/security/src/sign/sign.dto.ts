import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'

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
