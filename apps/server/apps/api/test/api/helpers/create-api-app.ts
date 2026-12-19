import type { DynamicModule, Provider, Type, ValidationError } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { IWalnutMetricsConfig } from '@walnut-server/config/utils/metrics'
import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { ClassSerializerInterceptor, ValidationPipe, VersioningType } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import { AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import {
  AuthMetricsService,
  collectAuthCleanupMetrics,
  collectAuthSessionMetrics,
  MetricsService,
} from '@walnut-server/observability'
import { getThrottlerStorageKeyPrefix } from '@walnut-server/throttle'
import { getAllConstraints } from '@walnut-server/utils/response'

import { createCache } from 'cache-manager'
import { useContainer } from 'class-validator'

import { AppModule } from '@/app/app.module'
import { mountMetricsRoute } from '@/app/metrics.composition'
import {
  ensureIntegrationPgDatabase,
  getWalnutPgAdminDataSource,
  getWalnutPgDataSource,
  initWalnutPgAdminDataSource,
} from '../../integration/helpers/create-integration-app'

/**
 * API 级测试装配：完整 AppModule + main.ts 的应用配置（URI 版本化 / ValidationPipe / ClassSerializer），
 * 与生产 bootstrap 同形；CACHE_MANAGER 换内存实现（理由见 integration/helpers/create-integration-app 同款注释）。
 * @param extraProviders 额外 provider
 * @param extraImports 额外模块（K5 fixture 控制器等；追加在 AppModule 之后）
 */
export async function createApiApp(
  extraProviders: Provider[] = [],
  extraImports: (DynamicModule | Type<unknown>)[] = [],
): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule as unknown as Type<unknown> | DynamicModule, ...extraImports],
    providers: extraProviders,
  })
    .overrideProvider(CACHE_MANAGER)
    .useValue(createCache())
    .compile()

  // rawBody: true → 与 main.ts 同形（Nest body parser verify hook 保留 `req.rawBody`；
  // Sign v2 canonical 的 body hash 基于原始 wire 字节）。
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
    rawBody: true,
  })

  const configService = app.get(ConfigService)
  const apiPrefix = configService.get<string>('app.api.prefix')!
  const apiVersion = configService.get<string>('app.api.version')!

  // 与 main.ts bootstrap 逐项对齐（静态资源 / 模板引擎 / socket 与 API 测试无关，不装配）
  app.set('trust proxy', true)

  // R3-B0：真实 HTTP 栈必须与生产同形 —— `/internal/metrics` 也是 raw Express 路由，
  // 必须在 app.init() 前挂载（init 之后 Nest 的 404 handler 会先接住请求）。
  const metricsConfig = configService.get<IWalnutMetricsConfig>('app.metrics')
  mountMetricsRoute(app, {
    enabled: metricsConfig?.enabled === true,
    token: metricsConfig?.token,
    metrics: () => app.get(MetricsService),
    // R3-B2：与 main.ts 同形 —— scrape 前从 Redis 读清理任务记录
    beforeRender: async () => {
      await collectAuthCleanupMetrics(
        app.get(AppTechRedisService).getClient(),
        app.get(AuthMetricsService),
      )
      await collectAuthSessionMetrics(getWalnutPgDataSource(app), app.get(AuthMetricsService))
    },
  })

  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: apiVersion,
    prefix: `${apiPrefix}/v`,
  })

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      transformOptions: {
        exposeUnsetFields: false,
      },
      exceptionFactory: (errors: ValidationError[]) =>
        new WalnutAdminExceptionRequestDataError(getAllConstraints(errors).join(',')),
    }),
  )

  // class-validator 自定义约束（如 LocaleLangIdValidate）是 @Injectable —— 与 main.ts 同款容器接管
  useContainer(app.select(AppModule), { fallbackOnErrors: true })

  const reflector = app.get(Reflector)
  app.useGlobalInterceptors(
    new ClassSerializerInterceptor(reflector, {
      excludeExtraneousValues: true,
      enableCircularCheck: true,
    }),
  )

  await app.init()
  // 限流计数已迁到共享 Redis：每个 spec 的 app 创建后先清掉本 run 前缀下的限流键，
  // 保持旧「进程内存储按 app 实例隔离」的测试确定性；只 SCAN + DEL，绝不 FLUSHDB。
  await clearThrottlerState(app)

  ensureIntegrationPgDatabase(app)
  await initWalnutPgAdminDataSource(app)

  return app
}

/**
 * 清掉当前缓存前缀下的限流键（`<prefix>:THROTTLE:*`）。
 * 多实例共享 Redis 后，同一 run 内相邻 spec 的 app 会看到彼此的计数；测试 helper 在
 * app 引导 / 多次客户端 bootstrap 前调用本函数恢复 spec 级隔离。
 * 集成 run 的键前缀带 runId，最终由 global teardown 按 `*runId*` 统一收口。
 */
export async function clearThrottlerState(app: NestExpressApplication): Promise<void> {
  const redis = app.get(AppTechRedisService).getClient()
  const pattern = `${getThrottlerStorageKeyPrefix()}*`
  const chunkSize = 200

  // 边扫边分批删（UNLINK/DEL 批量），不把全部键先堆进内存数组。
  for await (const batch of redis.scanIterator({ MATCH: pattern, COUNT: chunkSize })) {
    const list = Array.isArray(batch) ? batch : [batch]
    const keys = list.filter((key): key is string => typeof key === 'string' && key !== '')

    for (let index = 0; index < keys.length; index += chunkSize) {
      const chunk = keys.slice(index, index + chunkSize)
      if (chunk.length > 0) await redis.del(chunk)
    }
  }
}

export { getWalnutPgAdminDataSource, getWalnutPgDataSource }

/** API 前缀内的路径拼接：`/{prefix}/v{version}/system/lang` 之类由这里统一生产 */
export function apiPath(configService: ConfigService, url: string): string {
  const apiPrefix = configService.get<string>('app.api.prefix')!
  const apiVersion = configService.get<string>('app.api.version')!
  return `/${apiPrefix}/v${apiVersion}${url}`
}
