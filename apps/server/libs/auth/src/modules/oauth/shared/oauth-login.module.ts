import { Module } from '@nestjs/common'
import { SysUserIdentitySharedModule } from '@walnut-server/identity'
import { AuthSharedModule } from '../../shared/shared.module'
import { OAuthLoginService } from './oauth-login.service'

/**
 * OAuth 登录编排的唯一装配点：Gitee / GitHub / Google 三个 provider 门面共用
 * 同一个 `OAuthLoginService` 实例与自管 system RLS 事务流程。
 */
@Module({
  imports: [AuthSharedModule, SysUserIdentitySharedModule],
  providers: [OAuthLoginService],
  exports: [OAuthLoginService],
})
export class OAuthLoginModule {}
