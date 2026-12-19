import type { RedisClientOptions } from '@keyv/redis'
import { createKeyv, Keyv } from '@keyv/redis'
import { CacheModuleOptions, CacheOptionsFactory } from '@nestjs/cache-manager'
import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

// eslint-disable-next-line import/no-mutable-exports
export let keyvInst: Keyv

@Injectable()
export class CacheConfigService implements CacheOptionsFactory {
  private readonly logger = new Logger(CacheConfigService.name)

  constructor(private readonly configService: ConfigService) {}

  createCacheOptions(): CacheModuleOptions {
    this.logger.log(`Connecting to redis server...`)

    const host = this.configService.get('app.redis.host') as string
    const port = this.configService.get('app.redis.port') as number

    const connection: RedisClientOptions = {
      socket: {
        host,
        port,
      },
      password: this.configService.get<string>('app.redis.pass'),
      // 可选逻辑库（默认 0）：与 AppTechRedisService / Bull 同一份 app.redis.db
      database: this.configService.get<number>('app.redis.db') ?? 0,
    }
    keyvInst = createKeyv(connection)
    // @keyv/redis 6 的 createKeyv 不再接收 ttl；默认 TTL 设在 Keyv 实例上（毫秒，0 表示不过期）
    keyvInst.ttl = this.configService.get<number>('app.cache.ttl')

    keyvInst.on('error', (err) => {
      // F-16：原裸 console.error 绕过日志管道（无 requestId、不进轮转）
      this.logger.error('Connection Error', err)
      throw new InternalServerErrorException(
        `RedisService: Failed to connect to Redis server at ${host}:${port}`,
      )
    })

    return {
      isGlobal: true,
      stores: [keyvInst],
    }
  }
}
