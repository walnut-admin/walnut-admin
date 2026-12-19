import type { EntityManager, QueryDeepPartialEntity } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { DataSource, In } from 'typeorm'

import { SysUserIdentityEntity } from '../entity/user-identity.entity'
import {
  IWalnutAdminConstSysUserIdentityPurpose,
  IWalnutAdminConstSysUserIdentityType,
} from '../identity.const'

/**
 * 迁移：Mongo model → PG 命名连接 DataSource（跨模块消费的仓库服务直持 DataSource，
 * / 同款形态）。方法面与 Mongo 版一一对齐：
 * - 事务句柄 `dbSession?: ClientSession` → `em?: EntityManager`（缺省连接级 manager）；
 * - `new Types.ObjectId(userId)` 包装摘除（phase3-plan §4 项），uuid 直传；
 * - value 列 select:false —— 默认查询不出（对齐 Mongo `select: false`），取值走
 * getValueByUserIdTypeAndPurpose 的显式 addSelect 通道；
 * - findOneAndUpdate / findOneAndDelete 的「命中即改、未命中返回 null」语义在方法内
 * 复刻（先 find 后写，null 不抛）。
 */
@Injectable()
export class SysUserIdentityRepositoryService {
  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
  ) {}

  private getManager(em?: EntityManager) {
    return em ?? this.dataSource.manager
  }

  private getRepository(em?: EntityManager) {
    return this.getManager(em).getRepository(SysUserIdentityEntity)
  }

  /**
   * @description get decrypted-able value by userId + type + purpose（select:false 例外通道：
   * 显式 addSelect 把密文列带回实体）
   */
  async getValueByUserIdTypeAndPurpose(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    const row = await this.getManager(em)
      .createQueryBuilder(SysUserIdentityEntity, 'identity')
      .addSelect('identity.value')
      .where('identity.userId = :userId', { userId })
      .andWhere('identity.type = :type', { type })
      .andWhere('identity.purpose = :purpose', { purpose })
      .getOne()

    return row?.value
  }

  /**
   * 读完整 identity 行（含 select:false 的 `value`）—— 与
   * `getValueByUserIdTypeAndPurpose` 同一次查询，但保留 `status` / `verified`，
   * 供登录 finder 在解密凭据前做统一可用性判定（BE-06）。仍只查一行。
   */
  async findByUserIdTypeAndPurposeWithValue(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    return this.getManager(em)
      .createQueryBuilder(SysUserIdentityEntity, 'identity')
      .addSelect('identity.value')
      .where('identity.userId = :userId', { userId })
      .andWhere('identity.type = :type', { type })
      .andWhere('identity.purpose = :purpose', { purpose })
      .getOne()
  }

  // Find identity by userId, type and purpose
  async findByUserIdTypeAndPurpose(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    return this.getRepository(em).findOne({ where: { userId, type, purpose } })
  }

  // Find all identities by userId
  async findByUserId(userId: string, em?: EntityManager) {
    return this.getRepository(em).find({ where: { userId } })
  }

  // Find identity by type, purpose and value hash (for checking existence)
  async findByValueHash(
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    valueHash: string,
    em?: EntityManager,
  ) {
    return this.getRepository(em).findOne({ where: { type, purpose, valueHash } })
  }

  /**
   * 同一 (type, purpose, value_hash) 的全部行 —— 数据完整性审计用。
   * `uq_identity_login_hash`（179349）落地后正常最多 1 行；多于 1 行是历史脏数据，
   * 登录链必须失败告警（50001），不能静默挑一个。
   */
  async findManyByValueHash(
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    valueHash: string,
    em?: EntityManager,
  ) {
    return this.getRepository(em).find({ where: { type, purpose, valueHash } })
  }

  /**
   * 按多个 hash 命中登录身份（canonical + 过渡期 alias 变体，走
   * `idx_identity_type_hash` 的 IN 查询）。返回顺序不保证与入参一致，
   * 调用方按 canonical hash 优先自行挑选。
   */
  async findByValueHashes(
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    valueHashes: readonly string[],
    em?: EntityManager,
  ) {
    if (valueHashes.length === 0) {
      return []
    }

    return this.getRepository(em).find({
      where: { type, purpose, valueHash: In([...valueHashes]) },
    })
  }

  /**
   * 读某一 type + purpose 的全部行（含密文 `value`）—— **只给存量规范化兼容扫描**用：
   * 历史 admin 行按原文 hash 存储，canonical hash 查不到时由调用方解密后重新规范化比对。
   * 返回行数上限由调用方约束；正常登录链不会走到这里（canonical / alias 先命中）。
   */
  async findManyWithValueByTypeAndPurpose(
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    return this.getManager(em)
      .createQueryBuilder(SysUserIdentityEntity, 'identity')
      .addSelect('identity.value')
      .where('identity.type = :type', { type })
      .andWhere('identity.purpose = :purpose', { purpose })
      .limit(5000)
      .getMany()
  }

  // Create identity
  async createIdentity(payload: Partial<SysUserIdentityEntity>, em?: EntityManager) {
    const repository = this.getRepository(em)
    return repository.save(repository.create(payload))
  }

  /**
   * 登录身份「不存在才插入」：`INSERT ... ON CONFLICT DO NOTHING`（计划 §3.3）。
   * 不能用 `save` / `upsert`：并发首登撞 `uq_identity_login_hash` 的 23505 会把事务
   * 置为 aborted；本方法不 abort，返回 false 时调用方回滚（不留孤儿 user）后重试。
   */
  async createIdentityIfAbsent(
    payload: {
      userId: string
      type: IWalnutAdminConstSysUserIdentityType
      purpose: IWalnutAdminConstSysUserIdentityPurpose
      value: string
      valueHash: string
      maskedValue: string
      metadata?: Record<string, unknown>
    },
    em?: EntityManager,
  ): Promise<boolean> {
    const rows: Array<{ id: string }> = await this.getManager(em).query(
      `INSERT INTO sys_user_identity
         (user_id, type, purpose, value, value_hash, masked_value, verified, is_primary, status, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, false, true, true, $7::jsonb)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        payload.userId,
        payload.type,
        payload.purpose,
        payload.value,
        payload.valueHash,
        payload.maskedValue,
        JSON.stringify(payload.metadata ?? {}),
      ],
    )

    return rows.length > 0
  }

  /**
   * Upsert identity by (userId, type, purpose)
   * 用 `ON CONFLICT (user_id, type, purpose)` 原子收敛「补挂口令」：存在即替换
   * value/valueHash（及 verified 等写面），不存在则建。并发补挂不会撞 23505 ——
   * 唯一约束 uq_identity 见实体/迁移。
   */
  async upsertIdentity(
    payload: Partial<SysUserIdentityEntity> & {
      userId: string
      type: IWalnutAdminConstSysUserIdentityType
      purpose: IWalnutAdminConstSysUserIdentityPurpose
    },
    em?: EntityManager,
  ) {
    const repository = this.getRepository(em)

    await repository.upsert(payload as QueryDeepPartialEntity<SysUserIdentityEntity>, {
      conflictPaths: ['userId', 'type', 'purpose'],
      skipUpdateIfNoValuesChanged: false,
    })

    return this.findByUserIdTypeAndPurpose(payload.userId, payload.type, payload.purpose, em)
  }

  // Update identity by userId, type and purpose（returnDocument: 'after' 语义，未命中 null）
  async updateByUserIdTypeAndPurpose(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    payload: Partial<SysUserIdentityEntity>,
    em?: EntityManager,
  ) {
    const repository = this.getRepository(em)

    const target = await repository.findOne({ where: { userId, type, purpose } })
    if (!target) {
      return null
    }

    Object.entries(payload).forEach(([k, v]) => {
      if (k !== 'id') {
        ;(target as unknown as Record<string, unknown>)[k] = v
      }
    })

    return repository.save(target)
  }

  // Delete identity by userId, type and purpose（findOneAndDelete 语义：返回删除前行，未命中 null）
  async deleteByUserIdTypeAndPurpose(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    const repository = this.getRepository(em)

    const target = await repository.findOne({ where: { userId, type, purpose } })
    if (!target) {
      return null
    }

    // remove 会就地清空生成列，返回删除前快照（逐字段显式拷贝：类实例展开会丢原型）
    const snapshot: SysUserIdentityEntity = {
      id: target.id,
      userId: target.userId,
      type: target.type,
      purpose: target.purpose,
      value: target.value,
      valueHash: target.valueHash,
      maskedValue: target.maskedValue,
      verified: target.verified,
      verifiedAt: target.verifiedAt,
      isPrimary: target.isPrimary,
      status: target.status,
      metadata: target.metadata,
      createdAt: target.createdAt,
      updatedAt: target.updatedAt,
    }
    await repository.remove(target)
    return snapshot
  }
}
