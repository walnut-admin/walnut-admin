import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager, QueryDeepPartialEntity } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { ClientTypeList, getRealmByClientType } from '@walnut/contract'
import { DataSource, In } from 'typeorm'
import { AuthClientPolicyEntity } from '../entity/client-policy.entity'

/**
 * auth_client_policy 读写腿（179346 去重后 realm 由 clientType 推导）。
 * - 读腿对登录链保持「失败不阻断」语义：调用方（AuthClientPolicyService）捕获异常后
 *   回落内置默认 + env。
 * - 写腿带乐观锁：`UPDATE ... WHERE client_type = $1 AND version = $2`，affected=0
 *   由 service 转 40003；插入撞唯一键（并发 upsert）同理由 service 转 40003。
 */
@Injectable()
export class AuthClientPolicyRepositoryService {
  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
  ) {}

  private getManager(em?: EntityManager) {
    return em ?? this.dataSource.manager
  }

  private getRepository(em?: EntityManager) {
    return this.getManager(em).getRepository(AuthClientPolicyEntity)
  }

  /** 唯一键是 client_type（realm 不再落库，由 contract 映射推导） */
  async findByClientType(clientType: IWalnutAdminClientType, em?: EntityManager) {
    return this.getRepository(em).findOne({
      where: { clientType },
    })
  }

  /** 含 version / updatedAt 的管理面读腿（当前 findByClientType 已返回完整行） */
  async findRawByClientType(clientType: IWalnutAdminClientType, em?: EntityManager) {
    return this.findByClientType(clientType, em)
  }

  /**
   * 某 realm 下的全部策略行（「不弱于同 realm 最严配置」地板计算 / 自锁保护）。
   * realm 是派生维度：先按 contract 映射把 realm 展开成 clientType 集合再查，
   * 不依赖任何落库的 realm 列。
   */
  async findByRealm(realm: IWalnutAdminRealm, em?: EntityManager) {
    const clientTypes = ClientTypeList.filter(
      (clientType) => getRealmByClientType(clientType) === realm,
    )

    if (clientTypes.length === 0) {
      return []
    }

    return this.getRepository(em).find({
      where: { clientType: In([...clientTypes]) },
    })
  }

  async findAll() {
    return this.getRepository().find()
  }

  /**
   * 本表全部行（自锁保护 / 诊断；显式支持事务 em）。
   * `options.lock` 只在**活跃事务**里下悲观写锁：停用端的自锁保护是跨行不变量
   * （admin realm 至少保留一个启用端），两个并发请求各改一行时行级 version 乐观锁
   * 护不住 —— 必须先锁住 realm 行再判定。非事务上下文退化为普通读（与 refresh repo 同口径）。
   */
  async findAllRows(em?: EntityManager, options?: { lock?: boolean }) {
    const lock =
      options?.lock && em?.queryRunner?.isTransactionActive
        ? { mode: 'pessimistic_write' as const }
        : undefined

    return this.getRepository(em).find(
      lock === undefined ? {} : { lock, order: { clientType: 'ASC' } },
    )
  }

  /**
   * 乐观锁更新：`version = version + 1`、`updated_at = now()`。
   * @returns 更新后的行；`affected === 0`（版本不一致 / 行不存在）返回 null
   */
  async updateByClientTypeWithVersion(
    clientType: IWalnutAdminClientType,
    patch: QueryDeepPartialEntity<AuthClientPolicyEntity>,
    expectedVersion: number,
    em?: EntityManager,
  ) {
    const result = await this.getRepository(em)
      .createQueryBuilder()
      .update(AuthClientPolicyEntity)
      .set({
        ...patch,
        version: () => 'version + 1',
        updatedAt: () => 'now()',
      })
      .where('client_type = :clientType AND version = :expectedVersion', {
        clientType,
        expectedVersion,
      })
      .execute()

    if ((result.affected ?? 0) === 0) {
      return null
    }

    return this.findRawByClientType(clientType, em)
  }

  /** 缺行 upsert 的插入腿；唯一键冲突由 service 识别 23505 后转 40003 */
  async insertPolicy(
    row: Partial<AuthClientPolicyEntity> & { clientType: IWalnutAdminClientType },
    em?: EntityManager,
  ) {
    await this.getRepository(em).insert(row)
    return this.findRawByClientType(row.clientType, em)
  }
}
