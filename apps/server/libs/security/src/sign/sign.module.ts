import { Module } from '@nestjs/common'
import { SecuritySignService } from './sign.service'
import { SecuritySignSettingService } from './sign.setting.service'

@Module({
  imports: [],
  // SecuritySignSettingService 是 `@WalnutAdminDecoratorThrottle` 的目标类，必须作为 provider
  // 进图（Throttler 经 ModuleRef.get(..., { strict: false }) 解析）；导出给组合根/单测引用。
  providers: [SecuritySignService, SecuritySignSettingService],
  exports: [SecuritySignService, SecuritySignSettingService],
})
export class SecuritySignModule {}
