import { BullModuleOptions, SharedBullConfigurationFactory } from '@nestjs/bull'
import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

@Injectable()
export class BullConfigService implements SharedBullConfigurationFactory {
  private readonly logger = new Logger(BullConfigService.name)

  constructor(private readonly configService: ConfigService) {}

  createSharedConfiguration(): BullModuleOptions {
    this.logger.log('[BullLog] Initiating queue module...')

    return {
      redis: {
        host: this.configService.get('app.redis.host'),
        port: this.configService.get('app.redis.port'),
        password: this.configService.get('app.redis.pass'),
        // 可选逻辑库（默认 0）：集成测试租 1~15，避免队列键落进 dev 缓存
        db: this.configService.get<number>('app.redis.db') ?? 0,
      },
      // 生产默认 WALNUT_CACHE_BULL；测试里 app.cache.prefix 带 run 身份
      prefix: `${this.configService.get<string>('app.cache.prefix') ?? 'WALNUT_CACHE'}_BULL`,
    }
  }
}
