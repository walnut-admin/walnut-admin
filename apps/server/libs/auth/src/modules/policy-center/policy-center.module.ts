import { Module } from '@nestjs/common'
import { SysRoleRepoModule } from '@walnut-server/system'
import { AuthClientModule } from '../client/client.module'
import { PolicyCenterRuntimeCache } from './policy-center-runtime.cache'
import { PolicyCenterObservationService } from './policy-center.observation'
import { PolicyCenterService } from './policy-center.service'
import { PolicyCenterRepositoryModule } from './repo/policy-center.repo.module'

/**
 * 内部有类型策略中心（ADR 0045 Phase 0）：
 * - 目录 / 有效值统一读取门面
 * - append-only revision 历史 / diff / 回滚
 * - observe / enforce 模式（带 expiresAt）
 * - simulate / dry-run（复用 auth-policy.resolver 纯函数）
 * - 限时例外只读视图
 * 非 @Global：消费方是 system 的 PolicyCenterController + auth 内部（可选）。
 */
@Module({
  // SysRoleRepoModule 显式 import：PolicyCenterService 的 defaultRole 完整判据需要角色仓库；
  // 不能依赖上层 AppCoreModule 恰好装了 @Global 的它（独立装配 AuthPolicyCenterModule 也要可用）。
  imports: [PolicyCenterRepositoryModule, AuthClientModule, SysRoleRepoModule],
  providers: [PolicyCenterRuntimeCache, PolicyCenterService, PolicyCenterObservationService],
  exports: [PolicyCenterRuntimeCache, PolicyCenterService, PolicyCenterObservationService],
})
export class AuthPolicyCenterModule {}
