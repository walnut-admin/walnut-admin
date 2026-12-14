import { DeviceKeyStatus } from '@walnut-server/auth'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { DESKTOP_DEVICE_KEY_ALG } from '@walnut/contract/desktop'

/**
 * 桌面设备密钥（注册 / 轮换 / 吊销 / 列表）的 wire DTO。
 *
 * 请求体永不含 `deviceId`：设备身份只取 AT 会话（controller 从 `req.auth.subject`
 * 解析），body 里出现同名字段会被全局白名单校验直接拒绝（40099）。`alg` 故意用普通
 * 字符串而不是 enum：非法算法要收敛到业务码 40065（`assertDeviceKeyMaterial`），
 * 不能先被 DTO enum 校验打成 40000。
 * `deviceLabel` 允许超过 64（service 按码点截断），但设 256 的长度上限避免超大请求体。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

/** 响应里的算法取值（`auth_device_key.alg` 的 CHECK 值，当前只有 ed25519） */
export const DeviceKeyAlg = {
  ED25519: DESKTOP_DEVICE_KEY_ALG,
} as const

const KEY_ID_VALIDATE = { minLen: 1, maxLen: 128 } as const
const PUBLIC_KEY_VALIDATE = { minLen: 1, maxLen: 128 } as const
const ALG_VALIDATE = { minLen: 1, maxLen: 32 } as const
const DEVICE_LABEL_VALIDATE = { minLen: 0, maxLen: 256 } as const

// ── 请求 DTO ──────────────────────────────────────────────────────────────────

export class DeviceKeyRegisterRequestDTO {
  /** 公钥摘要（base64url(sha256(rawPublicKey)) 前段；service 校验与 publicKey 一致） */
  @WalnutAdminDecoratorFieldString({
    validateOptions: KEY_ID_VALIDATE,
    swaggerOptions: { title: 'device key id (base64url sha256 prefix of publicKey)' },
  })
  keyId: string

  /** base64url 原始 32 字节 Ed25519 公钥 */
  @WalnutAdminDecoratorFieldString({
    validateOptions: PUBLIC_KEY_VALIDATE,
    swaggerOptions: { title: 'base64url raw Ed25519 public key (32 bytes)' },
  })
  publicKey: string

  /** 算法标识（当前只接受 `ed25519`；非法值 → 40065） */
  @WalnutAdminDecoratorFieldString({
    validateOptions: ALG_VALIDATE,
    swaggerOptions: { title: 'algorithm (ed25519)' },
  })
  alg: string

  /** 用户可读设备名（去控制字符 / 截断 64；缺省 / 空串 = 未命名） */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { ...DEVICE_LABEL_VALIDATE, optional: true },
    swaggerOptions: { required: false, nullable: true, title: 'human-readable device label' },
  })
  deviceLabel?: string | null
}

export class DeviceKeyRotateRequestDTO extends DeviceKeyRegisterRequestDTO {
  /** 当前设备现役密钥的 keyId（必须属于 AT 会话设备且 status=active） */
  @WalnutAdminDecoratorFieldString({
    validateOptions: KEY_ID_VALIDATE,
    swaggerOptions: { title: 'current active key id of this device' },
  })
  oldKeyId: string
}

export class DeviceKeyRevokeRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: KEY_ID_VALIDATE,
    swaggerOptions: { title: 'device key id to revoke (must belong to this device)' },
  })
  keyId: string
}

// ── 响应 DTO ─────────────────────────────────────────────────────────────────

/** 单把密钥的元数据（不返回 publicKey 原文，也不返回登记用户） */
export class DeviceKeyMetadataDTO {
  constructor(partial: Partial<DeviceKeyMetadataDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  keyId: string

  /** 服务端签发的 `d1_` 设备 id（只回显当前设备，不接受客户端指定） */
  @WalnutAdminDecoratorFieldString({})
  deviceId: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true },
  })
  deviceLabel: string | null

  @WalnutAdminDecoratorFieldEnum(() => DeviceKeyAlg, {
    swaggerOptions: { title: 'device key algorithm' },
  })
  alg: (typeof DeviceKeyAlg)[keyof typeof DeviceKeyAlg]

  @WalnutAdminDecoratorFieldEnum(() => DeviceKeyStatus, {
    swaggerOptions: { title: 'active / rotated / revoked' },
  })
  status: (typeof DeviceKeyStatus)[keyof typeof DeviceKeyStatus]

  /** epoch ms */
  @WalnutAdminDecoratorFieldNumber({})
  createdAt: number

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true, title: 'last successful signature use (epoch ms)' },
  })
  lastUsedAt: number | null

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true },
  })
  revokedAt: number | null

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true },
  })
  expiresAt: number | null
}

export class DeviceKeyRotateResponseDTO {
  constructor(partial: Partial<DeviceKeyRotateResponseDTO>) {
    Object.assign(this, partial)
  }

  /** 被轮换的旧 keyId（状态已变为 rotated） */
  @WalnutAdminDecoratorFieldString({})
  previousKeyId: string

  /** 新登记的现役密钥 */
  @WalnutAdminDecoratorFieldObject(DeviceKeyMetadataDTO, {})
  key: DeviceKeyMetadataDTO
}

export class DeviceKeyRevokeResponseDTO {
  constructor(partial: Partial<DeviceKeyRevokeResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  keyId: string

  @WalnutAdminDecoratorFieldEnum(() => DeviceKeyStatus, {
    swaggerOptions: { title: 'revoked (idempotent)' },
  })
  status: (typeof DeviceKeyStatus)[keyof typeof DeviceKeyStatus]

  /** 本次调用是否真的触发了状态迁移（重复吊销为 false，`revokedAt` 保持不变） */
  @WalnutAdminDecoratorFieldBoolean({})
  revokedNow: boolean

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true, title: 'first revocation time (epoch ms)' },
  })
  revokedAt: number | null
}

export class DeviceKeyListResponseDTO {
  constructor(partial: Partial<DeviceKeyListResponseDTO>) {
    Object.assign(this, partial)
  }

  /** 当前设备的全部密钥（新→旧，含 rotated / revoked） */
  @WalnutAdminDecoratorFieldObject(DeviceKeyMetadataDTO, { isArray: true })
  items: DeviceKeyMetadataDTO[]
}
