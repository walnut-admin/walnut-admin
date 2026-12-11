import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { IWalnutAdminConstRevokeRTType } from '@walnut-server/const/app/setting'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { DataSource, LessThan } from 'typeorm'

import { AuthRefreshTokenEntity } from '../entity/refresh-token.entity'

/**
 * 迁移：Mongo model → PG 命名连接 DataSource（同款形态）。
 * - 事务句柄 `dbSession?: ClientSession` → `em?: EntityManager`（缺省连接级 manager）；
 * 20 / :34 / :126 三处 `new Types.ObjectId(userId)` 全部摘除，uuid 直传
 * （phase3-plan §4 项 —— userId 列本就是 uuid，refresh 轮换事务随之全 PG 化）；
 * - findExpiredTokens 走 idx_rt_expired (expired_at) 索引，判据列与实体/purge job 一致；
 * - deviceId 是业务键（FK → sys_device.device_id），引用与查询一律按业务键。
 */
@Injectable()
export class AuthRefreshRepositoryService {
  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
  ) {}

  private getManager(em?: EntityManager) {
    return em ?? this.dataSource.manager
  }

  private getRepository(em?: EntityManager) {
    return this.getManager(em).getRepository(AuthRefreshTokenEntity)
  }

  /**
   * @description find all refresh token for user
   */
  async findAllRTForUser(userId: string, em?: EntityManager) {
    return this.getRepository(em).find({ where: { userId } })
  }

  /**
   * @description 某用户某端的全部现役 RT 行（max_sessions / 并发策略判定）
   */
  async findActiveByUserIdAndClientType(
    userId: string,
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ) {
    return this.getRepository(em).find({
      where: { userId, clientType, revoked: false },
      order: { createdAt: 'ASC' },
    })
  }

  /**
   * @description 某用户全部现役 RT 行（会话列表 / revoke-all）
   */
  async findActiveByUserId(userId: string, em?: EntityManager) {
    return this.getRepository(em).find({
      where: { userId, revoked: false },
      order: { createdAt: 'ASC' },
    })
  }

  /**
   * @description find refresh token by device id and user id revoke-and-insert后同 (user, device) 维度是多行（历轮 revoked 旧行 +
   * 恰一行未撤销现役行），无 order 的 findOne 取行不确定 —— 恒按 created_at 取最新一行，
   * 让「登录复签 revive」「撤销判据」等调用方稳定落在最近一轮。判「设备是否活会话」不要用本方法（会命中 revoked 旧行），用 findActiveByDeviceIdAndUserId。
   * `clientType` 可选 —— 同设备多端并存时，登录 revive 必须限定本端，否则会把另一端的行改写成当前端（jti 被两端共享）。
   */
  async findByDeviceIdAndUserId(
    deviceId: string,
    userId: string,
    em?: EntityManager,
    clientType?: IWalnutAdminClientType,
  ) {
    return this.getRepository(em).findOne({
      where: { deviceId, userId, ...(clientType !== undefined ? { clientType } : {}) },
      order: { createdAt: 'DESC' },
    })
  }

  /**
   * @description find the active (non-revoked) refresh token by device id and user id
   * revoke-and-insert 后「未撤销行恒恰一行」，但必须显式筛 `revoked=false` 才保证取到它（裸 findOne 在多行下取行不确定）—— duplicate sign-in 判据与 monitor 的
   * 撤销判据都走这里。登录链的 duplicate-signin 判定是 check-then-act，读腿必须能持锁 —— `{ lock: true }` 在**活跃事务**里下悲观写锁（`SELECT ... FOR UPDATE`），把「判现役行 → 插/复活行」这组写串行化；并发首插（该维度还没有任何行）锁不到行，
   * 由部分唯一索引 uq_rt_active_device_user 兜底（23505 → 受控 40109）。非事务上下文无法提供并发保护，退化为普通读（与 findByJti 的 lock 口径一致）。
   */
  async findActiveByDeviceIdAndUserId(
    deviceId: string,
    userId: string,
    em?: EntityManager,
    options?: { lock?: boolean },
    clientType?: IWalnutAdminClientType,
  ) {
    const lock =
      options?.lock && em?.queryRunner?.isTransactionActive
        ? { mode: 'pessimistic_write' as const }
        : undefined

    return this.getRepository(em).findOne({
      where: {
        deviceId,
        userId,
        revoked: false,
        ...(clientType !== undefined ? { clientType } : {}),
      },
      order: { createdAt: 'DESC' },
      ...(lock ? { lock } : {}),
    })
  }

  /**
   * find refresh token by jti。轮换读腿必须传 `{ lock: true }`：revoke-and-insert
   * 是「读校验 + 撤销旧行 + 插入新行」的复合写，锁串行化这组写，防并发双插破坏
   * 「未撤销行恒恰一行」。锁不构成重放拦截，等锁者读到的旧行已撤销 → 调用方拒绝。
   * jti 为空按「查无此 jti」收 nil → null（PG 不接受 undefined 绑定参数，否则 50000）。
   */
  async findByJti(jti: string, em?: EntityManager, options?: { lock?: boolean }) {
    if (jti === undefined || jti === null || jti === '') {
      return null
    }
    // 悲观锁只在活跃事务里有意义：生产轮换路径恒在 @WalnutTx 内；
    // 非事务上下文（连接级 manager）无法提供并发保护，退化为普通读
    const lock =
      options?.lock && em?.queryRunner?.isTransactionActive
        ? { mode: 'pessimistic_write' as const }
        : undefined
    return this.getRepository(em).findOne({ where: { jti }, ...(lock ? { lock } : {}) })
  }

  /**
   * @description find expired refresh tokens（expired_at < now，idx_rt_expired 通道）
   */
  async findExpiredTokens(now: Date) {
    return this.getRepository().find({
      where: { expiredAt: LessThan(now) },
    })
  }

  /**
   * @description update revoked status（修复：全量撤销） revoke-and-insert后同 (user, device) 维度恒多行（历轮 rotate 旧行 +
   * 现役行），撤销必须一次撤干净。**只更新未撤销行**：历史 rotate 行是「旧 jti 一次性」
   * 的证据，覆盖它们的 revoke_reason 会让 reuse detection 失去判据（收口）。
   * `clientType` 可选 —— 同设备可并存多端会话；按端撤销（signout / sid 踢）时只动该端的现役行，不再连带另一端。
   */
  async updateRevokedAndReason(
    userId: string,
    deviceId: string,
    revoked: boolean,
    em?: EntityManager,
    revokeReason?: IWalnutAdminConstRevokeRTType,
    clientType?: IWalnutAdminClientType,
  ) {
    const result = await this.getRepository(em).update(
      {
        userId,
        deviceId,
        revoked: false,
        ...(clientType !== undefined ? { clientType } : {}),
      },
      {
        revoked,
        ...(revokeReason !== undefined ? { revokeReason } : {}),
      },
    )
    return (result.affected ?? 0) > 0
  }

  /**
   * @description 按**设备**撤销该设备上所有用户的现役 refresh token（封禁踢下线）
   * 与 updateRevokedAndReason（(user, device) 单维度）不同：封禁的语义是「这台设备上的
   * 所有会话都断」，而调用方并不知道都谁登录过 —— 按 device_id 一次撤干净。只动 `revoked = false` 的现役行（历轮 rotate 旧行的既定语义不被覆盖）。
   * @returns 受影响的 userId（去重）—— 调用方据此清各用户的会话 / 权限 / MFA 缓存键
   */
  async updateRevokedByDeviceId(
    deviceId: string,
    revokeReason: IWalnutAdminConstRevokeRTType,
    em?: EntityManager,
  ): Promise<string[]> {
    const repository = this.getRepository(em)

    // 先取 userId 集合（撤销后就分不出「谁受影响」了）：只取现役行的 owner
    const activeRows = await repository.find({
      where: { deviceId, revoked: false },
      select: { userId: true },
    })
    const userIds = [...new Set(activeRows.map((row) => row.userId))]

    await repository.update({ deviceId, revoked: false }, { revoked: true, revokeReason })

    return userIds
  }

  /**
   * @description update token data (expiredAt, encryptedToken, revoked, revokeReason)
   */
  async saveRefreshTokenDoc(
    document: AuthRefreshTokenEntity,
    data: {
      expiredAt?: Date
      encryptedToken?: string
      revoked?: boolean
      revokeReason?: IWalnutAdminConstRevokeRTType
      // 轮换/回填会话归属
      sessionId?: string
      // 端类型与绝对上限（登录/轮换写入）
      clientType?: IWalnutAdminClientType
      realm?: IWalnutAdminRealm
      absoluteExpiresAt?: Date
    },
    em?: EntityManager,
  ) {
    if (data.expiredAt !== undefined) {
      document.expiredAt = data.expiredAt
    }
    if (data.encryptedToken !== undefined) {
      document.encryptedToken = data.encryptedToken
    }
    if (data.revoked !== undefined) {
      document.revoked = data.revoked
    }
    if (data.revokeReason !== undefined) {
      document.revokeReason = data.revokeReason
    }
    if (data.sessionId !== undefined) {
      document.sessionId = data.sessionId
    }
    if (data.clientType !== undefined) {
      document.clientType = data.clientType
    }
    if (data.realm !== undefined) {
      document.realm = data.realm
    }
    if (data.absoluteExpiresAt !== undefined) {
      document.absoluteExpiresAt = data.absoluteExpiresAt
    }

    await this.getRepository(em).save(document)
    return document
  }

  /**
   * @description create new refresh token（PK 缺省由 DB 端 uuidv7 生成，save 后回带 id）
   */
  async create(
    data: {
      jti: string
      deviceId: string
      encryptedToken: string
      userId: string
      expiredAt: Date
      // 新行必写 session_id（旧行可空）
      sessionId: string
      // 登录跳板写入端类型与绝对上限
      clientType?: IWalnutAdminClientType
      realm?: IWalnutAdminRealm
      absoluteExpiresAt?: Date
    },
    em?: EntityManager,
  ) {
    const repository = this.getRepository(em)
    return repository.save(repository.create(data))
  }
}
