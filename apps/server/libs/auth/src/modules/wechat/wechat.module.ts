import { Module } from '@nestjs/common'
import {
  SysUserIdentitySharedModule,
  SysUserSharedModule,
  SysUserWechatModule,
} from '@walnut-server/identity'

import { AuthAuditModule } from '../audit/audit.module'
import { AuthClientModule } from '../client/client.module'
import { AuthSharedModule } from '../shared/shared.module'
import { MiniAppSignModule } from '../sign/miniapp-sign.module'
import { WechatApiService, WechatHttpPort } from './wechat-api.service'
import { WechatAuthService } from './wechat-auth.service'
import { WechatTicketService } from './wechat-ticket.service'
import { WechatSettingService } from './wechat.setting.service'

/**
 * 小程序微信登录 / 绑定模块（app realm）。
 *
 * 依赖：
 * - identity：`SysUserWechatModule`（绑定仓库）、`SysUserSharedModule`（默认角色 / payload）、
 *   `SysUserIdentitySharedModule`（手机号加密 / 哈希 / 掩码）；
 * - auth：`AuthSharedModule`（token 签发）、`AuthClientModule`（端级策略 / 绝对上限）；
 * - 全局：`AuthAuditModule`（结构化事件）、`AuthSessionModule`（换绑 / 解绑撤销会话）、
 *   `AppTokenModule` / `AppTechCacheModule`（TTL 与 Redis）。
 */
@Module({
  imports: [
    SysUserWechatModule,
    SysUserSharedModule,
    SysUserIdentitySharedModule,
    AuthSharedModule,
    AuthClientModule,
    AuthAuditModule,
    MiniAppSignModule,
  ],
  controllers: [],
  providers: [
    WechatHttpPort,
    WechatApiService,
    WechatSettingService,
    WechatTicketService,
    WechatAuthService,
  ],
  // MiniAppSignModule 一并转出：SignGuard（AppModule 的 APP_GUARD）要注入 MiniAppSignService，
  // 而 APP_GUARD 的依赖在 AppModule 上下文解析。
  exports: [MiniAppSignModule, WechatApiService, WechatAuthService, WechatSettingService],
})
export class AuthWechatModule {}
