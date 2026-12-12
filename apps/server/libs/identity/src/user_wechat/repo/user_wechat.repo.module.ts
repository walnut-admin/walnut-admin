import { Module } from '@nestjs/common'
import { SysUserWechatRepositoryService } from './user_wechat.repo.service'

/**
 * 微信绑定仓库模块。
 *
 * **不是 @Global**：消费方模块只有 auth 的微信登录模块（= 1 < 2，判据见
 * `apps/server/AGENTS.md`「Repository 与 Shared Service」）。实体注册在
 * `SysUserWechatModule` 的 PG forFeature；本模块只提供 DataSource 仓库，
 * 由消费方经 imports 显式看见（`SysUserWechatModule` re-export 本模块）。
 */
@Module({
  imports: [],
  controllers: [],
  providers: [SysUserWechatRepositoryService],
  exports: [SysUserWechatRepositoryService],
})
export class SysUserWechatRepoModule {}
