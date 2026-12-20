import type {
  IWalnutAdminConstSessionKeyPurpose,
  IWalnutAdminConstSessionKeyState,
  IWalnutAdminConstSignV3Mode,
  IWalnutAdminSignVersion,
  IWalnutAdminSignVersionsCapability,
} from '@walnut/contract'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import {
  WalnutAdminConstSessionKeyPurpose,
  WalnutAdminConstSessionKeyState,
} from '@walnut/contract'

/**
 * Sign v3 会话 P-256 密钥生命周期 wire DTO（ADR 0055 §5.2）。
 * 候选字段名按 ADR 落盘；服务端是 SPKI / kid 的唯一校验权威，请求中的形态错误在
 * service 层映射 40128，不交给 DTO 校验（避免把「换 challenge 重试」误报成 40099）。
 */

export class SessionKeyChallengeRequestDTO {
  /** register = 首次登记（仅 fresh-login / 无旧 key）；rotate = 轮换（需旧 key proof） */
  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstSessionKeyPurpose, {
    swaggerOptions: {
      description: 'challenge purpose: register (first enrollment) or rotate (old-key proof)',
    },
  })
  purpose: IWalnutAdminConstSessionKeyPurpose

  /** 可选提示：rotate 时客户端认为的当前 activeKid；服务端只以会话记录为准 */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true, minLen: 1, maxLen: 32 },
    swaggerOptions: {
      required: false,
      description:
        'optional rotate hint: the caller expected active kid (server state remains authoritative)',
    },
  })
  previousKid: string
}

export class SessionKeyChallengeResponseDTO {
  constructor(partial: Partial<SessionKeyChallengeResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  challengeId: string

  /** 32B CSPRNG → base64url(43)；客户端用共享 `buildSessionKeyPopRaw` 拼待签原文 */
  @WalnutAdminDecoratorFieldString({})
  challenge: string

  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstSessionKeyPurpose, {})
  purpose: IWalnutAdminConstSessionKeyPurpose

  @WalnutAdminDecoratorFieldString({})
  sid: string

  @WalnutAdminDecoratorFieldString({})
  userId: string

  @WalnutAdminDecoratorFieldString({})
  deviceId: string

  @WalnutAdminDecoratorFieldNumber({})
  issuedAt: number

  @WalnutAdminDecoratorFieldNumber({})
  expiresAt: number
}

/** `POST /auth/session-key/register`：新公钥 + 新私钥 PoP 签名 */
export class SessionKeyRegisterRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 64 },
  })
  challengeId: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 32 },
  })
  kid: string

  /** 只接受 ES256（服务端校验；不接受其它算法 / 曲线） */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 16 },
  })
  alg: string

  /** base64url(SPKI DER)，P-256 通常 91 字节（~122 字符） */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 512 },
  })
  publicKey: string

  /** 新私钥对 PoP 原文的 ES256 签名：base64url(64B r||s) 86 字符 */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 128 },
  })
  signature: string
}

/** `POST /auth/session-key/rotate`：新公钥 PoP + 旧私钥对同一 PoP 原文的 proof */
export class SessionKeyRotateRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 64 },
  })
  challengeId: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 32 },
  })
  kid: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 16 },
  })
  alg: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 512 },
  })
  publicKey: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 128 },
  })
  signature: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 32 },
  })
  previousKid: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 128 },
  })
  previousSignature: string
}

export class SessionKeyRegisterResponseDTO {
  constructor(partial: Partial<SessionKeyRegisterResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  sid: string

  @WalnutAdminDecoratorFieldString({})
  kid: string

  @WalnutAdminDecoratorFieldString({})
  alg: 'ES256'

  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstSessionKeyState, {})
  state: IWalnutAdminConstSessionKeyState

  @WalnutAdminDecoratorFieldNumber({})
  registeredAt: number
}

export class SessionKeyRotateResponseDTO {
  constructor(partial: Partial<SessionKeyRotateResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  activeKid: string

  @WalnutAdminDecoratorFieldString({})
  previousKid: string

  @WalnutAdminDecoratorFieldNumber({})
  previousRetireAt: number
}

export class SessionKeyStatusKeyDTO {
  constructor(partial: Partial<SessionKeyStatusKeyDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstSessionKeyState, {})
  state: IWalnutAdminConstSessionKeyState

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { required: false, nullable: true } })
  activeKid: string | null

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { required: false, nullable: true } })
  alg: 'ES256' | null

  @WalnutAdminDecoratorFieldNumber({ swaggerOptions: { required: false, nullable: true } })
  registeredAt: number | null

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { required: false, nullable: true } })
  previousKid: string | null

  @WalnutAdminDecoratorFieldNumber({ swaggerOptions: { required: false, nullable: true } })
  previousRetireAt: number | null
}

export class SessionKeyStatusRegistrationDTO {
  constructor(partial: Partial<SessionKeyStatusRegistrationDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({})
  allowed: boolean

  /** 受控枚举：fresh_login_ok / already_registered / register_not_fresh / key_state_revoked / v3_disabled */
  @WalnutAdminDecoratorFieldString({})
  reason: string
}

export class SessionKeyStatusSignVersionsDTO {
  constructor(partial: Partial<SessionKeyStatusSignVersionsDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  mode: IWalnutAdminConstSignV3Mode

  @WalnutAdminDecoratorFieldNumber({ isArray: true })
  accepted: IWalnutAdminSignVersion[]

  @WalnutAdminDecoratorFieldNumber({})
  recommended: IWalnutAdminSignVersion

  @WalnutAdminDecoratorFieldBoolean({})
  required: boolean
}

/**
 * `GET /auth/session-key/status` 响应：当前会话 key 状态 + 登记预检 + 服务端版本能力。
 * `registration` 只是减少无效尝试的提示；服务端 register 仍独立强制全部条件。
 */
export class SessionKeyStatusResponseDTO {
  constructor(partial: Partial<SessionKeyStatusResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldObject(SessionKeyStatusKeyDTO, {})
  key: SessionKeyStatusKeyDTO

  @WalnutAdminDecoratorFieldObject(SessionKeyStatusRegistrationDTO, {})
  registration: SessionKeyStatusRegistrationDTO

  @WalnutAdminDecoratorFieldObject(SessionKeyStatusSignVersionsDTO, {})
  signVersions: SessionKeyStatusSignVersionsDTO
}

/** 便于 service 复用 contract 能力形状（字段与 `IWalnutAdminSignVersionsCapability` 对齐）。 */
export type SessionKeyStatusSignVersionsShape = IWalnutAdminSignVersionsCapability
