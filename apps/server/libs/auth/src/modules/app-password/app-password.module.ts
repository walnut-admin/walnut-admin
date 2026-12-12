import { Module } from '@nestjs/common'
import { SysUserIdentitySharedModule } from '@walnut-server/identity'
import { AuthAdmissionModule } from '../admission/auth-policy.module'
import { AuthPasswordModule } from '../password/auth-password.module'
import { AuthRefreshRepositoryModule } from '../refresh/repo/refresh.repo.module'
import { AppPasswordService } from './app-password.service'
import { AppPasswordStrategy } from './app-password.strategy'

/**
 * app realm 账号密码（B4，无 WASM）。
 *
 * 复用 `AuthPasswordService` 的 reauth ticket（TTL / GETDEL / 操作绑定只有一份实现），
 * identity 读写走 `SysUserIdentitySharedModule`（加密 / 哈希 / 规范化唯一真源），
 * 改密后的 RT 撤销直接落到 `AuthRefreshRepositoryService`（保留会话键换 40120 语义）。
 */
@Module({
  imports: [
    AuthAdmissionModule,
    AuthPasswordModule,
    AuthRefreshRepositoryModule,
    SysUserIdentitySharedModule,
  ],
  providers: [AppPasswordService, AppPasswordStrategy],
  exports: [AppPasswordService],
})
export class AppPasswordModule {}
