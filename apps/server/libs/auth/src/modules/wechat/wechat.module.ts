import { Module } from '@nestjs/common'
import {
  SysUserIdentitySharedModule,
  SysUserSharedModule,
  SysUserWechatModule,
} from '@walnut-server/identity'

import { AuthAuditModule } from '../audit/audit.module'
import { AuthClientModule } from '../client/client.module'
import { AuthSharedModule } from '../shared/shared.module'
import { AuthSignoutModule } from '../signout/signout.module'
import { WechatApiService, WechatHttpPort } from './wechat-api.service'
import { WechatAuthService } from './wechat-auth.service'
import { WechatTicketService } from './wechat-ticket.service'
import { WechatSettingService } from './wechat.setting.service'

/**
 * 小程序微信登录 / 绑定模块（app realm）。
 * 依赖：identity 的 `SysUserWechatModule` / `SysUserSharedModule` / `SysUserIdentitySharedModule`；
 * auth 的 `AuthSharedModule`（签发）/ `AuthClientModule`（端策略）/ `AuthAuditModule` /
 * `AuthSignoutModule`（security-policy 全端下线）；
 * 全局 `AuthSessionModule` / `AppTokenModule` / `AppTechCacheModule` / `AuthPolicyService`
 * 由上述模块带入，无需重复 import。
 */
@Module({
  imports: [
    SysUserWechatModule,
    SysUserSharedModule,
    SysUserIdentitySharedModule,
    AuthSharedModule,
    AuthClientModule,
    AuthAuditModule,
    AuthSignoutModule,
  ],
  controllers: [],
  providers: [
    WechatHttpPort,
    WechatApiService,
    WechatSettingService,
    WechatTicketService,
    WechatAuthService,
  ],
  exports: [WechatApiService, WechatAuthService, WechatSettingService],
})
export class AuthWechatModule {}
