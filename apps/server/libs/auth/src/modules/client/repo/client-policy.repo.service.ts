import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { DataSource } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { ClientTypeList, getRealmByClientType } from '@walnut/contract'
import { In } from 'typeorm'
import { AuthClientPolicyEntity } from '../entity/client-policy.entity'

/**
 * auth_client_policy 读腿（P1-3，179346 去重后 realm 由 clientType 推导）。
 *
 * 表是「改配置即可切策略」的落点，但登录链不能因表缺失/查询失败而不可用 ——
 * 调用方（AuthClientPolicyService）捕获异常后回落内置默认 + env。
 */
@Injectable()
export class AuthClientPolicyRepositoryService {
  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,
  ) {}

  /** 唯一键是 client_type（realm 不再落库，由 contract 映射推导） */
  async findByClientType(clientType: IWalnutAdminClientType) {
    return this.dataSource.manager.getRepository(AuthClientPolicyEntity).findOne({
      where: { clientType },
    })
  }

  /**
   * 某 realm 下的全部策略行（「不弱于同 realm 最严配置」地板计算）。
   *
   * realm 是派生维度：先按 contract 映射把 realm 展开成 clientType 集合再查，
   * 不依赖任何落库的 realm 列。
   */
  async findByRealm(realm: IWalnutAdminRealm) {
    const clientTypes = ClientTypeList.filter(
      (clientType) => getRealmByClientType(clientType) === realm,
    )

    if (clientTypes.length === 0) {
      return []
    }

    return this.dataSource.manager.getRepository(AuthClientPolicyEntity).find({
      where: { clientType: In([...clientTypes]) },
    })
  }

  async findAll() {
    return this.dataSource.manager.getRepository(AuthClientPolicyEntity).find()
  }
}
