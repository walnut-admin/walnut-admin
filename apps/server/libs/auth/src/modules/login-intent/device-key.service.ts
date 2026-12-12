import type { DataSource } from 'typeorm'
import type { AuthDeviceKeyEntity, IDeviceKeyStatus } from './entity/device-key.entity'
import { Buffer } from 'node:buffer'
import { createHash, createPublicKey } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminExceptionDeviceKeyConflict,
  WalnutAdminExceptionDeviceKeyInvalid,
} from '@walnut-server/exceptions/business/login-intent'
import { DESKTOP_DEVICE_KEY_ALG } from '@walnut/contract/desktop'
import { AuthDeviceKeyRepositoryService } from './device-key.repo'
import { DeviceKeyStatus } from './entity/device-key.entity'
import { LoginIntentSettingService } from './login-intent.setting.service'

/**
 * 桌面设备密钥端点编排（数据面在 `device-key.repo`）：设备身份只取 AT 会话 deviceId，
 * 同设备至多一把 active（冲突 40066），轮换单事务，revoked 幂等且不可复活。
 * `user_id` 只是登记账号的审计引用，不参与授权；跨设备统一 40065。
 * `app.auth.deviceLogin=0` → 50301（ADR 0042 Decision 6：/auth/device/* 整体不可用）。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

const BASE64URL_PATTERN = /^[\w-]+$/
const ED25519_PUBLIC_KEY_BYTES = 32
/** keyId = base64url(sha256(rawPublicKey)) 的前段：最短 16，最长等于 sha256 的 base64url 全文 */
export const DEVICE_KEY_ID_MIN_LENGTH = 16
export const DEVICE_KEY_ID_MAX_LENGTH = 43
/** `auth_device_key.device_label` 的列宽（varchar(64)）；超长截断而不是拒绝 */
export const DEVICE_KEY_LABEL_MAX_LENGTH = 64
const DEVICE_KEY_MATERIAL_MAX_LENGTH = 128

/** 返回给桌面端的密钥元数据（不含 publicKey 原文；公钥由桌面端自己持有） */
export interface IDeviceKeyMetadata {
  keyId: string
  deviceId: string
  deviceLabel: string | null
  alg: typeof DESKTOP_DEVICE_KEY_ALG
  status: IDeviceKeyStatus
  createdAt: number
  lastUsedAt: number | null
  revokedAt: number | null
  expiresAt: number | null
}

export interface IDeviceKeyRegisterInput {
  /** AT 会话设备 id（服务端校验过，不来自 body） */
  deviceId: string
  /** 登记密钥的登录用户（审计松引用，可为空） */
  userId?: string | null
  keyId: string
  publicKey: string
  alg: string
  deviceLabel?: string | null
}

export interface IDeviceKeyRotateInput extends IDeviceKeyRegisterInput {
  oldKeyId: string
}

export interface IDeviceKeyRevokeInput {
  deviceId: string
  keyId: string
}

export interface IDeviceKeyRotateResult {
  previousKeyId: string
  key: IDeviceKeyMetadata
}

export interface IDeviceKeyRevokeResult {
  keyId: string
  status: IDeviceKeyStatus
  /** 本次调用是否真的把行迁到 revoked（幂等重放为 false） */
  revokedNow: boolean
  revokedAt: number | null
}

/**
 * 设备名清洗：去控制字符（与 DB `ck_device_key_device_label` 同口径，另收 C1 区）、
 * trim、按 Unicode 码点截断 64。空串按未命名（NULL）处理。
 */
export function normalizeDeviceKeyLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null

  // eslint-disable-next-line no-control-regex -- 与列 CHECK / UA 清洗同口径
  const cleaned = raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, '').trim()

  if (cleaned === '') return null

  return Array.from(cleaned).slice(0, DEVICE_KEY_LABEL_MAX_LENGTH).join('')
}

/**
 * 校验算法 / 公钥 / keyId 的一致性（任何一项不满足都是 40065）。
 *
 * keyId 必须等于 `base64url(sha256(rawPublicKey))` 的同长度前缀：既拦住「keyId 与公钥
 * 不匹配」的误配，也避免用别人的 keyId 去抢全局唯一索引（keyId 是公开摘要，不是秘密）。
 */
export function assertDeviceKeyMaterial(input: { alg: string; keyId: string; publicKey: string }): {
  keyId: string
  publicKey: string
} {
  if (input.alg !== DESKTOP_DEVICE_KEY_ALG) {
    throw new WalnutAdminExceptionDeviceKeyInvalid()
  }

  const { keyId, publicKey } = input

  if (
    typeof publicKey !== 'string' ||
    publicKey.length === 0 ||
    publicKey.length > DEVICE_KEY_MATERIAL_MAX_LENGTH ||
    !BASE64URL_PATTERN.test(publicKey)
  ) {
    throw new WalnutAdminExceptionDeviceKeyInvalid()
  }

  const rawPublicKey = Buffer.from(publicKey, 'base64url')

  if (rawPublicKey.length !== ED25519_PUBLIC_KEY_BYTES) {
    throw new WalnutAdminExceptionDeviceKeyInvalid()
  }

  if (
    typeof keyId !== 'string' ||
    keyId.length < DEVICE_KEY_ID_MIN_LENGTH ||
    keyId.length > DEVICE_KEY_ID_MAX_LENGTH ||
    !BASE64URL_PATTERN.test(keyId)
  ) {
    throw new WalnutAdminExceptionDeviceKeyInvalid()
  }

  const digest = createHash('sha256').update(rawPublicKey).digest('base64url')

  if (!digest.startsWith(keyId)) {
    throw new WalnutAdminExceptionDeviceKeyInvalid()
  }

  try {
    createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: rawPublicKey.toString('base64url') },
      format: 'jwk',
    })
  } catch {
    throw new WalnutAdminExceptionDeviceKeyInvalid()
  }

  return { keyId, publicKey }
}

function requireDeviceId(deviceId: string): string {
  if (typeof deviceId !== 'string' || deviceId === '') {
    // 已认证请求拿不到会话设备 id 属于会话损坏：按 40101 处理，不混进 40065。
    throw new WalnutAdminExceptionAccessTokenExpired()
  }

  return deviceId
}

function epochOf(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null

  const time = value instanceof Date ? value.getTime() : new Date(value).getTime()

  return Number.isNaN(time) ? null : time
}

function toMetadata(row: AuthDeviceKeyEntity): IDeviceKeyMetadata {
  return {
    keyId: row.keyId,
    deviceId: row.deviceId,
    deviceLabel: row.deviceLabel ?? null,
    alg: row.alg,
    status: row.status,
    createdAt: epochOf(row.createdAt) ?? 0,
    lastUsedAt: epochOf(row.lastUsedAt),
    revokedAt: epochOf(row.revokedAt),
    expiresAt: epochOf(row.expiresAt),
  }
}

/** PG 唯一冲突（23505）：驱动 / TypeORM 包装层下 code 可能在 `driverError` 上 */
function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; driverError?: { code?: string } } | null

  return candidate?.code === '23505' || candidate?.driverError?.code === '23505'
}

@Injectable()
export class LoginIntentDeviceKeyService {
  constructor(
    private readonly deviceKeyRepoService: AuthDeviceKeyRepositoryService,
    private readonly settingService: LoginIntentSettingService,
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
  ) {}

  /** 注册：同设备已有 active / keyId 已被占用 → 40066 */
  async register(input: IDeviceKeyRegisterInput): Promise<IDeviceKeyMetadata> {
    await this.assertEnabled()

    const deviceId = requireDeviceId(input.deviceId)
    const material = assertDeviceKeyMaterial(input)
    const deviceLabel = normalizeDeviceKeyLabel(input.deviceLabel)

    if ((await this.deviceKeyRepoService.findActiveByDeviceId(deviceId)) !== null) {
      throw new WalnutAdminExceptionDeviceKeyConflict()
    }

    if ((await this.deviceKeyRepoService.findByKeyId(material.keyId)) !== null) {
      throw new WalnutAdminExceptionDeviceKeyConflict()
    }

    try {
      const created = await this.deviceKeyRepoService.create({
        deviceId,
        keyId: material.keyId,
        publicKey: material.publicKey,
        deviceLabel,
        userId: input.userId ?? null,
      })

      return toMetadata(created)
    } catch (error) {
      // 并发注册：后插者撞 `uq_device_key_active_device` / `uq_device_key_key_id`。
      if (isUniqueViolation(error)) {
        throw new WalnutAdminExceptionDeviceKeyConflict()
      }

      throw error
    }
  }

  /**
   * 轮换：旧 key 必须是当前设备的 active；旧行置 rotated 与新行插入在同一事务，
   * 任何一步失败都整体回滚（不会留下「旧 key 已废、新 key 未生效」的空窗）。
   */
  async rotate(input: IDeviceKeyRotateInput): Promise<IDeviceKeyRotateResult> {
    await this.assertEnabled()

    const deviceId = requireDeviceId(input.deviceId)
    const material = assertDeviceKeyMaterial(input)
    const oldKeyId = input.oldKeyId

    if (
      typeof oldKeyId !== 'string' ||
      oldKeyId === '' ||
      oldKeyId.length > DEVICE_KEY_MATERIAL_MAX_LENGTH
    ) {
      throw new WalnutAdminExceptionDeviceKeyInvalid()
    }

    if (material.keyId === oldKeyId) {
      throw new WalnutAdminExceptionDeviceKeyInvalid()
    }

    const oldKey = await this.deviceKeyRepoService.findByKeyId(oldKeyId)

    // 不存在 / 属于别的设备统一 40065；状态不是 active 是状态冲突 40066。
    if (oldKey === null || oldKey.deviceId !== deviceId) {
      throw new WalnutAdminExceptionDeviceKeyInvalid()
    }

    if (oldKey.status !== DeviceKeyStatus.ACTIVE) {
      throw new WalnutAdminExceptionDeviceKeyConflict()
    }

    if ((await this.deviceKeyRepoService.findByKeyId(material.keyId)) !== null) {
      throw new WalnutAdminExceptionDeviceKeyConflict()
    }

    const deviceLabel =
      input.deviceLabel === undefined
        ? (oldKey.deviceLabel ?? null)
        : normalizeDeviceKeyLabel(input.deviceLabel)

    try {
      const created = await this.dataSource.transaction(async (em) => {
        const rotated = await this.deviceKeyRepoService.markRotatedByKeyId(oldKeyId, em)

        if (!rotated) {
          // 并发轮换：另一请求已把旧行迁走（或撤销），本请求不产生第二把 active。
          throw new WalnutAdminExceptionDeviceKeyConflict()
        }

        return this.deviceKeyRepoService.create(
          {
            deviceId,
            keyId: material.keyId,
            publicKey: material.publicKey,
            deviceLabel,
            userId: input.userId ?? null,
          },
          em,
        )
      })

      return { previousKeyId: oldKeyId, key: toMetadata(created) }
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new WalnutAdminExceptionDeviceKeyConflict()
      }

      throw error
    }
  }

  /**
   * 吊销：active / rotated → revoked；已 revoked 幂等成功（`revokedNow=false`，
   * 不刷新 `revoked_at`，repo 不提供复活写面）。不属于当前设备 → 40065。
   */
  async revoke(input: IDeviceKeyRevokeInput): Promise<IDeviceKeyRevokeResult> {
    await this.assertEnabled()

    const deviceId = requireDeviceId(input.deviceId)
    const keyId = input.keyId

    if (
      typeof keyId !== 'string' ||
      keyId === '' ||
      keyId.length > DEVICE_KEY_MATERIAL_MAX_LENGTH
    ) {
      throw new WalnutAdminExceptionDeviceKeyInvalid()
    }

    const current = await this.deviceKeyRepoService.findByKeyId(keyId)

    if (current === null || current.deviceId !== deviceId) {
      throw new WalnutAdminExceptionDeviceKeyInvalid()
    }

    const revokedNow = await this.deviceKeyRepoService.revokeByKeyId(keyId)
    const row = revokedNow ? await this.deviceKeyRepoService.findByKeyId(keyId) : current

    return {
      keyId,
      status: row?.status ?? DeviceKeyStatus.REVOKED,
      revokedNow,
      revokedAt: epochOf(row?.revokedAt),
    }
  }

  /** 列表：只列**当前设备**（含历轮 rotated / revoked；不按 userId 过滤、不跨用户 / 设备） */
  async list(deviceId: string): Promise<IDeviceKeyMetadata[]> {
    await this.assertEnabled()

    const rows = await this.deviceKeyRepoService.listByDeviceId(requireDeviceId(deviceId))

    return rows.map(toMetadata)
  }

  /** `app.auth.deviceLogin=0`（未配置同）→ 50301；与 device intent 同一开关口径 */
  private async assertEnabled(): Promise<void> {
    await this.settingService.assertDeviceLoginEnabled()
  }
}
