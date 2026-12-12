import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { DESKTOP_DEVICE_KEY_ALG } from '@walnut/contract/desktop'
import { DataSource, Not } from 'typeorm'

import { AuthDeviceKeyEntity, DeviceKeyStatus } from './entity/device-key.entity'

/**
 * auth_device_key 的纯数据访问；写面刻意很窄，生命周期不变量压在 repo 上：
 * `create` 只写 active；`markRotatedByKeyId` 只允许 active→rotated；
 * `revokeByKeyId` 只允许 active|rotated→revoked 且不重复改写已吊销行；
 * 没有 revoked→active / revoked→rotated 的方法（吊销不可复活）。
 * 「同设备至多一把 active」由部分唯一索引兜底，后插者拿 23505，本 repo 不吞异常。
 */
export interface CreateDeviceKeyInput {
  /** 服务端签发的 `d1_` 设备 id */
  deviceId: string
  /** 公钥摘要（base64url(sha256(rawPublicKey)) 前段） */
  keyId: string
  /** base64url(Ed25519 原始 32 字节公钥) */
  publicKey: string
  /** 用户可读设备名；调用方负责去控制字符 / 截断（DB CHECK 兜底） */
  deviceLabel?: string | null
  /** 最后一次批准的用户（松引用） */
  userId?: string | null
  /** 轮换 / 清理策略用；鉴权以 status 为权威 */
  expiresAt?: Date | null
}

@Injectable()
export class AuthDeviceKeyRepositoryService {
  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
  ) {}

  private getRepository(em?: EntityManager) {
    return (em ?? this.dataSource.manager).getRepository(AuthDeviceKeyEntity)
  }

  /** 新建一把现役密钥；PK 由 DB 端 uuidv7() 生成，save 后回带。 */
  async create(input: CreateDeviceKeyInput, em?: EntityManager) {
    const repository = this.getRepository(em)
    return repository.save(
      repository.create({
        deviceId: input.deviceId,
        keyId: input.keyId,
        publicKey: input.publicKey,
        deviceLabel: input.deviceLabel ?? null,
        alg: DESKTOP_DEVICE_KEY_ALG,
        status: DeviceKeyStatus.ACTIVE,
        userId: input.userId ?? null,
        lastUsedAt: null,
        revokedAt: null,
        expiresAt: input.expiresAt ?? null,
      }),
    )
  }

  /**
   * 按 keyId 查（含 rotated / revoked）。批准验签的读腿必须用
   * `findActiveByKeyIdAndDeviceId`，不要用本方法自行判断 status。
   */
  async findByKeyId(keyId: string, em?: EntityManager) {
    return this.getRepository(em).findOne({ where: { keyId } })
  }

  /**
   * 验签读腿：keyId 必须属于该设备且 `status='active'`（ADR 0042 Decision 4 第 1 步）。
   * `expiresAt` 不在本查询里判：鉴权顺序以 status 为权威，过期收敛由批准端点 / 维护任务负责。
   */
  async findActiveByKeyIdAndDeviceId(keyId: string, deviceId: string, em?: EntityManager) {
    return this.getRepository(em).findOne({
      where: { keyId, deviceId, status: DeviceKeyStatus.ACTIVE },
    })
  }

  /** 某设备的现役密钥（部分唯一索引保证至多一行；没有则 null）。 */
  async findActiveByDeviceId(deviceId: string, em?: EntityManager) {
    return this.getRepository(em).findOne({
      where: { deviceId, status: DeviceKeyStatus.ACTIVE },
    })
  }

  /** 设备密钥列表；新→旧，包含历轮 rotated / revoked 行。 */
  async listByDeviceId(deviceId: string, em?: EntityManager) {
    return this.getRepository(em).find({
      where: { deviceId },
      order: { createdAt: 'DESC' },
    })
  }

  /**
   * 轮换写腿：`active -> rotated`。返回是否真的迁移了一行（已 rotated / revoked 返回 false）。
   * 迁移成功后同设备可以插入新的 active 行（部分唯一索引只管 active）。
   */
  async markRotatedByKeyId(keyId: string, em?: EntityManager): Promise<boolean> {
    const result = await this.getRepository(em).update(
      { keyId, status: DeviceKeyStatus.ACTIVE },
      { status: DeviceKeyStatus.ROTATED },
    )
    return (result.affected ?? 0) > 0
  }

  /**
   * 吊销写腿：`active|rotated -> revoked`，同时写 revoked_at。
   * 已 revoked 的行不再改写（幂等返回 false，不刷新撤销时间）。
   */
  async revokeByKeyId(keyId: string, em?: EntityManager): Promise<boolean> {
    const result = await this.getRepository(em).update(
      { keyId, status: Not(DeviceKeyStatus.REVOKED) },
      { status: DeviceKeyStatus.REVOKED, revokedAt: new Date() },
    )
    return (result.affected ?? 0) > 0
  }

  /** 成功验签后记一次使用时间；只动 active 行，返回是否命中。 */
  async touchLastUsedAt(keyId: string, em?: EntityManager): Promise<boolean> {
    const result = await this.getRepository(em).update(
      { keyId, status: DeviceKeyStatus.ACTIVE },
      { lastUsedAt: new Date() },
    )
    return (result.affected ?? 0) > 0
  }
}
