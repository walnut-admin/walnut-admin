import type { DataSource } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { AuthClientPolicyEntity } from '../entity/client-policy.entity'

/**
 * auth_client_policy 读腿（P1-3）。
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

  async findByRealmAndClientType(realm: string, clientType: string) {
    return this.dataSource.manager.getRepository(AuthClientPolicyEntity).findOne({
      where: { realm, clientType },
    })
  }

  /** P1-3：realm 下的全部策略行（「不弱于同 realm 最严配置」地板计算） */
  async findByRealm(realm: string) {
    return this.dataSource.manager.getRepository(AuthClientPolicyEntity).find({
      where: { realm },
    })
  }

  async findAll() {
    return this.dataSource.manager.getRepository(AuthClientPolicyEntity).find()
  }
}
