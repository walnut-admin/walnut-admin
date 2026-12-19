import { Module } from '@nestjs/common'
import { TypeOrmModule } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { PolicyModeEntity } from '../entity/policy-mode.entity'
import { PolicyRevisionEntity } from '../entity/policy-revision.entity'
import { PolicyValueEntity } from '../entity/policy-value.entity'
import { PolicyCenterRepositoryService } from './policy-center.repo.service'

/**
 * Policy Center 数据访问模块。非 @Global：消费方只有 AuthClientModule（写 revision）
 * 与 AuthPolicyCenterModule（完整服务）；两者显式 import。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature(
      [PolicyRevisionEntity, PolicyModeEntity, PolicyValueEntity],
      WalnutPGConnectionName,
    ),
  ],
  providers: [PolicyCenterRepositoryService],
  exports: [PolicyCenterRepositoryService],
})
export class PolicyCenterRepositoryModule {}
