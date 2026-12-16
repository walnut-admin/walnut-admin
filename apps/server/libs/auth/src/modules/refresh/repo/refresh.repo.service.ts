import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { IWalnutAdminConstRevokeRTType } from '@walnut-server/const/app/setting'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { extractPgReturningRows } from '@walnut-server/utils/pg-query-result'
import { DataSource, LessThan, MoreThan } from 'typeorm'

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
   * 事务级用户会话写链互斥锁：串行化同一用户的 refresh 轮换与各类会话撤销
   * （revoke-all / 按 sid 踢 / signout / security-policy / 设备封禁），避免
   * READ COMMITTED 撤销快照漏掉并发轮换新插入的现役行；用户级粒度（不同用户
   * 互不阻塞），锁序恒为 advisory 用户锁 → RT 行锁；仅活跃事务内生效，否则 no-op。
   */
  async lockUserSessionScope(userId: string, em?: EntityManager): Promise<void> {
    if (em?.queryRunner?.isTransactionActive !== true) {
      return
    }

    await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `auth.session:${userId}`,
    ])
  }

  /**
   * @description find all refresh token for user
   */
  async findAllRTForUser(userId: string, em?: EntityManager) {
    return this.getRepository(em).find({ where: { userId } })
  }

  /**
   * @description 某用户某端的全部现役 RT 行（max_sessions / 并发策略判定）
   * 「现役」与 findActiveByUserId 同口径：未撤销 **且未过期**。过期未 purge 的行
   * 仍是 revoked=false，但既不能刷新、也不该占 max_sessions / 触发 40109。
   */
  async findActiveByUserIdAndClientType(
    userId: string,
    clientType: IWalnutAdminClientType,
    em?: EntityManager,
  ) {
    return this.getRepository(em).find({
      where: {
        userId,
        clientType,
        revoked: false,
        expiredAt: MoreThan(new Date()),
      },
      order: { createdAt: 'ASC' },
    })
  }

  /**
   * @description 某用户全部现役 RT 行（会话列表 / revoke-all）
   * 「现役」= 未撤销 **且未过期**：过期行在 purge job 跑到之前仍是 revoked=false，
   * 但它们已不能刷新（refresh 校验 expiredAt），不应出现在会话列表里、也不该被
   * revoke-all 当成可踢会话计数。purge job 仍按 expired_at 通道清理这些行。
   */
  async findActiveByUserId(userId: string, em?: EntityManager) {
    return this.getRepository(em).find({
      where: { userId, revoked: false, expiredAt: MoreThan(new Date()) },
      order: { createdAt: 'ASC' },
    })
  }

  /**
   * find refresh token by device/user：revoke-and-insert 后同维度多行，恒按 created_at
   * 取最新一行；判「设备是否活会话」不要用本方法，用 findActiveByDeviceIdAndUserId。
   * 登录签发已不再复用历史行（登录一律新 jti）；`clientType` 用于同设备多端时限定该端。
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
   * duplicate-signin 的读腿：「现役」= 未撤销 **且未过期**（与 findActiveByUserId 同口径）；
   * 过期未 purge 行仍是 revoked=false，若算现役会把重登误判 40109。
   * 事务内 `{ lock: true }` 下悲观写锁串行化「判现役 → INSERT」；无行可锁时由部分唯一
   * 索引 uq_rt_active_device_user 兜底（23505 → 40109）。非事务上下文退化为普通读。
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
        expiredAt: MoreThan(new Date()),
        ...(clientType !== undefined ? { clientType } : {}),
      },
      order: { createdAt: 'DESC' },
      ...(lock ? { lock } : {}),
    })
  }

  /**
   * 登录写腿的「过期行让位」：部分唯一索引只收 revoked=false，过期未 purge 行仍占
   * 同维度现役名额 —— 读腿排除后必须在这里撤销，否则 INSERT 仍撞 23505 → 40109。
   * 只动 expired_at < now：并发新插入的现役行不在清理范围（让它撞唯一索引受控拒绝）。
   */
  async revokeExpiredByDeviceIdAndUserId(
    userId: string,
    deviceId: string,
    em?: EntityManager,
    clientType?: IWalnutAdminClientType,
  ) {
    const result = await this.getRepository(em).update(
      {
        userId,
        deviceId,
        revoked: false,
        expiredAt: LessThan(new Date()),
        ...(clientType !== undefined ? { clientType } : {}),
      },
      { revoked: true },
    )
    return result.affected ?? 0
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
   * R3-B2：只取 `revoked = false`（已撤销行不再重复保存）+ 批量上限；批处理消费方
   * 应使用 `revokeExpiredTokensBatch`（单语句 UPDATE + SKIP LOCKED）。
   */
  async findExpiredTokens(now: Date, limit = 1000) {
    return this.getRepository().find({
      where: { revoked: false, expiredAt: LessThan(now) },
      order: { expiredAt: 'ASC' },
      take: limit,
    })
  }

  /**
   * 过期行批量标撤销（R3-B2）：UPDATE ... SKIP LOCKED；判据只用 DB now()；
   * 返回被撤销行的最小字段集（monitor 在线态更新用）。
   */
  async revokeExpiredTokensBatch(
    limit: number,
  ): Promise<Array<{ id: string; userId: string; deviceId: string; sessionId: string | null }>> {
    const rawResult: unknown = await this.dataSource.query(
      `UPDATE auth_refresh_token
          SET revoked = true
        WHERE id IN (
          SELECT id
            FROM auth_refresh_token
           WHERE revoked = false
             AND expired_at < now()
           ORDER BY expired_at
           LIMIT $1::int
           FOR UPDATE SKIP LOCKED
        )
        RETURNING id, user_id, device_id, session_id`,
      [limit],
    )

    const rows = extractPgReturningRows<{
      id: string
      user_id: string
      device_id: string
      session_id: string | null
    }>(rawResult)

    return rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      deviceId: row.device_id,
      sessionId: row.session_id,
    }))
  }

  /**
   * legacy `session_id IS NULL` 行计数（R3-B2 只读报告）：
   * 分成现役（未过期）/ 已过期两桶，供日志与指标判断「还剩多少、是否该告警」。
   * 不做任何回填（刷新链已在回填，绝对 TTL 会让 legacy 行自然淘汰）。
   */
  async countLegacyRows(): Promise<{ active: number; expired: number }> {
    const rows: Array<{ active: number; expired: number }> = await this.dataSource.query(
      `SELECT count(*) FILTER (WHERE expired_at > now())::int AS active,
              count(*) FILTER (WHERE expired_at <= now())::int AS expired
         FROM auth_refresh_token
        WHERE session_id IS NULL`,
    )

    return rows[0] ?? { active: 0, expired: 0 }
  }

  /**
   * 全量撤销该维度（只动 revoked=false）：历轮 rotate 旧行的 revoke_reason 是 reuse 判据，不得覆盖。
   * `clientType` 限定该端（signout / sid 踢不连带同设备另一端）；`sessionId` 再收窄到重放会话。
   */
  async updateRevokedAndReason(
    userId: string,
    deviceId: string,
    revoked: boolean,
    em?: EntityManager,
    revokeReason?: IWalnutAdminConstRevokeRTType,
    clientType?: IWalnutAdminClientType,
    sessionId?: string,
  ) {
    const result = await this.getRepository(em).update(
      {
        userId,
        deviceId,
        revoked: false,
        ...(clientType !== undefined ? { clientType } : {}),
        ...(sessionId !== undefined ? { sessionId } : {}),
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
    // 按 userId 排序加锁：多用户设备封禁与并发轮换/撤销共享同一把用户级锁，
    // 固定顺序避免两笔设备封禁互相持锁对方用户的死锁；锁后再 UPDATE，语句新快照
    // 能看见等待期间轮换提交的新现役行。
    const userIds = [...new Set(activeRows.map((row) => row.userId))].sort()
    for (const userId of userIds) {
      await this.lockUserSessionScope(userId, em)
    }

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
