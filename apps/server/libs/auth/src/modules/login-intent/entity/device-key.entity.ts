import type { ValueOf } from 'easy-fns-ts'
import { DESKTOP_DEVICE_KEY_ALG } from '@walnut/contract/desktop'
import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm'

/**
 * `auth_device_key.status` 的取值（ADR 0042 Decision 4）：
 * - `active`：当前可用于验签的现役密钥（同设备至多一把，部分唯一索引在 migration）；
 * - `rotated`：轮换后的旧密钥，不再接受新签名（保留审计 / 展示）；
 * - `revoked`：吊销，不可复活（repo 不提供 `revoked -> active` 的写面）。
 */
export const DeviceKeyStatus = {
  ACTIVE: 'active',
  ROTATED: 'rotated',
  REVOKED: 'revoked',
} as const

export type IDeviceKeyStatus = ValueOf<typeof DeviceKeyStatus>

/**
 * auth_device_key —— 桌面设备密钥（ADR 0042 Decision 4 / 计划 §4.5）。
 *
 * 只由 auth 模块以系统通道读写；`synchronize` 关闭，索引 / CHECK 的真源是
 * migration `1793530000000-AuthDeviceKey`。
 * - `key_id` = base64url(sha256(公钥原始 32 字节)) 前段，全局唯一；
 * - `public_key` = base64url 原始公钥，验签时导入；
 * - `user_id` 是最后一次批准的用户（松引用，不建 FK，用户删除后仍可解释归属）；
 * - `expires_at` 目前只服务轮换 / 清理策略，鉴权以 `status` 为权威（批准验签的校验顺序）。
 */
@Entity({ name: 'auth_device_key' })
export class AuthDeviceKeyEntity {
  @PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'uuidv7()' })
  id: string

  @Index('idx_device_key_device')
  @Column({ type: 'text', name: 'device_id' })
  deviceId: string

  @Index('uq_device_key_key_id', { unique: true })
  @Column({ type: 'text', name: 'key_id' })
  keyId: string

  /** base64url(Ed25519 原始 32 字节公钥)；私钥永远不会出现在本表 / 本实体 */
  @Column({ type: 'text', name: 'public_key' })
  publicKey: string

  /** 用户可读设备名；注册时清洗（去控制字符 / 截断 64），不再另建设备表 */
  @Column({ type: 'varchar', length: 64, name: 'device_label', nullable: true })
  deviceLabel: string | null

  @Column({ type: 'varchar', length: 16, name: 'alg', default: DESKTOP_DEVICE_KEY_ALG })
  alg: typeof DESKTOP_DEVICE_KEY_ALG

  /**
   * 现役状态。部分唯一索引 `uq_device_key_active_device`（migration 里声明，
   * 不是本装饰器：TypeORM 的 `@Index({ where })` 在 synchronize 关闭时只是元数据）
   * 保证同设备至多一把 active。
   */
  @Column({ type: 'varchar', length: 16, name: 'status', default: DeviceKeyStatus.ACTIVE })
  status: IDeviceKeyStatus

  /** 最后一次批准的用户（审计 / 展示，松引用） */
  @Index('idx_device_key_user')
  @Column({ type: 'uuid', name: 'user_id', nullable: true })
  userId: string | null

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date

  @Column({ type: 'timestamptz', name: 'last_used_at', nullable: true })
  lastUsedAt: Date | null

  @Column({ type: 'timestamptz', name: 'revoked_at', nullable: true })
  revokedAt: Date | null

  @Column({ type: 'timestamptz', name: 'expires_at', nullable: true })
  expiresAt: Date | null
}
