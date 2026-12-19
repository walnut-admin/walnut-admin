import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ThrottlerModuleOptions, ThrottlerOptionsFactory } from '@nestjs/throttler'
import { AppTechRedisService } from '@walnut-server/cache'
import { RedisThrottlerStorage } from './redis-throttler.storage'

/**
 * 限流配置（@nestjs/throttler）：全局桶与装饰器动态桶共享 Redis 存储
 * （RedisThrottlerStorage，键前缀 `<APP_CACHE_PREFIX>:THROTTLE:`，原子 Lua）。
 * 全局 guard 与 OTP / OPAQUE 登录 guard 注入同一 ThrottlerStorage token，多实例共享阈值。
 * 故障 fail-closed（见 redis-throttler.storage.ts）；测试隔离靠 runId 前缀 + 引导前清限流键。
 * tracker 仍为 req.realIp，可信度依赖边缘 nginx 覆写 X-Forwarded-For（见 ip.middleware.ts 头注释）。
 */
@Injectable()
export class ThrottlerConfigService implements ThrottlerOptionsFactory {
  private readonly logger = new Logger('ConfigService - Throttler')

  constructor(
    private readonly configService: ConfigService,
    private readonly redisService: AppTechRedisService,
  ) {}

  createThrottlerOptions(): ThrottlerModuleOptions {
    this.logger.log('[ThrottlerLog] Initiating throttler module...')

    return {
      throttlers: [
        {
          ttl: Number(this.configService.get<number>('app.throttle.ttl')) * 1000,
          limit: Number(this.configService.get<number>('app.throttle.limit')),
        },
      ],
      storage: new RedisThrottlerStorage(() => this.redisService.getClient()),
    }
  }
}
