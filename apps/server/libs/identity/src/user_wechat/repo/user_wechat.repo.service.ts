import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { DataSource } from 'typeorm'

import { SysUserWechatEntity } from '../entity/user-wechat.entity'

/**
 * 微信绑定仓库（跨模块消费：auth 的微信登录服务）。
 *
 * 事务句柄 `em?: EntityManager` 是最后一个可选参数，由调用方从
 * `@WalnutTxSession()` / `withWalnutRlsTransaction` 透传 —— 绑定与建号必须同一事务。
 */
@Injectable()
export class SysUserWechatRepositoryService {
  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
  ) {}

  private getManager(em?: EntityManager) {
    return em ?? this.dataSource.manager
  }

  private getRepository(em?: EntityManager) {
    return this.getManager(em).getRepository(SysUserWechatEntity)
  }

  /** `(app_id, openid)` 唯一键点查 —— 登录入口的第一跳 */
  async findByAppIdAndOpenId(appId: string, openid: string, em?: EntityManager) {
    return this.getRepository(em).findOne({ where: { appId, openid } })
  }

  /** 用户当前全部微信绑定（一个 app 用户可绑多个微信） */
  async findByUserId(userId: string, em?: EntityManager) {
    return this.getRepository(em).find({ where: { userId }, order: { createdAt: 'ASC' } })
  }

  async countByUserId(userId: string, em?: EntityManager): Promise<number> {
    return this.getRepository(em).count({ where: { userId } })
  }

  /**
   * unionid 的跨小程序归并提示：返回所有持有该 unionid 的绑定行。
   * 0 行 = 无证据；1 行 = 唯一指向；多行（不同 userId）= 歧义，调用方拒绝。
   */
  async findByUnionId(unionid: string, em?: EntityManager) {
    return this.getRepository(em).find({ where: { unionid } })
  }

  /** 绑定 openid（`(app_id, openid)` 唯一，由 DB 兜底；调用方先查冲突） */
  async bind(
    payload: { userId: string; appId: string; openid: string; unionid: string | null },
    em?: EntityManager,
  ) {
    const repository = this.getRepository(em)
    return repository.save(
      repository.create({
        userId: payload.userId,
        appId: payload.appId,
        openid: payload.openid,
        unionid: payload.unionid,
        status: true,
        lastLoginAt: new Date(),
      }),
    )
  }

  /** 解绑：删除该 `(app_id, openid)` 行（返回删除前行，未命中 null） */
  async unbind(appId: string, openid: string, em?: EntityManager) {
    const repository = this.getRepository(em)
    const target = await repository.findOne({ where: { appId, openid } })
    if (target === null) {
      return null
    }
    await repository.remove(target)
    return target
  }

  /** 登录成功时刷新最近登录时间（best-effort，调用方不依赖其失败） */
  async touchLastLogin(id: string, em?: EntityManager) {
    await this.getRepository(em).update({ id }, { lastLoginAt: new Date() })
  }

  /** 解绑/换绑后的绑定计数（用于「至少保留一种登录方式」判断的可读入口） */
  async existsByUserIdType(userId: string, em?: EntityManager) {
    return (await this.countByUserId(userId, em)) > 0
  }
}
