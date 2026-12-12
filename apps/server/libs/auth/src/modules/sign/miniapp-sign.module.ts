import { Module } from '@nestjs/common'
import { AdminMobileSignService } from './admin-mobile-sign.service'
import { MiniAppSignService } from './miniapp-sign.service'

/**
 * native per-session 签名密钥模块（miniapp / mobile-app 共用通道 + admin-mobile 独立通道）。
 *
 * 消费方：`AuthWechatModule`（登录/手机号成功时签发、换绑时撤销）、native
 * 的 signKey 端点（`SecuritySignMiniAppController`）与 SignGuard 的 native 分支
 * （读记录校验）。SignGuard 在 `libs/guards`（下层），不能 import auth 的模块 ——
 * 它通过 `@walnut-server/auth` 的 barrel 拿服务类，由 app 组合根的 SignGuard
 * 注入面解析；本模块只负责把两个通道的 provider 放进 auth 域。
 */
@Module({
  providers: [MiniAppSignService, AdminMobileSignService],
  exports: [MiniAppSignService, AdminMobileSignService],
})
export class MiniAppSignModule {}
