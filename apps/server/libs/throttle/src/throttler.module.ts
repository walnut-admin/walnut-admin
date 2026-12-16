import { Module } from '@nestjs/common'
import { ThrottlerModule } from '@nestjs/throttler'
import { AppTechRedisModule } from '@walnut-server/cache'
import { ThrottlerConfigService } from './throttler.service'

/**
 * ThrottlerModule 薄封装：动态注册限流配置（ThrottlerConfigService 注入共享 Redis storage）。
 * forRootAsync 显式 import AppTechRedisModule 拿连接；ThrottlerModule 是 @Global 的，
 * 选项与 ThrottlerStorage token 对全局 guard 和 auth 域 OTP / OPAQUE 登录 guard 一致可见。
 * guard 边界：WalnutAdminGuardThrottler 的 APP_GUARD 注册留在 app 组合根（lib 禁止 import app）。
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      imports: [AppTechRedisModule],
      useClass: ThrottlerConfigService,
    }),
  ],
  providers: [],
  exports: [],
})
export class AppTechThrottlerModule {}
