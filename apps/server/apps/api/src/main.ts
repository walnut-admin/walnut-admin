import type { NestExpressApplication } from '@nestjs/platform-express'
import type { IWalnutAuthConfig } from '@walnut-server/config/modules/auth.config'
import type { IWalnutMetricsConfig } from '@walnut-server/config/utils/metrics'
import type { ValidationError } from 'class-validator'
import type { DataSource } from 'typeorm'
import { join } from 'node:path'
import process from 'node:process'
import { ClassSerializerInterceptor, Logger, ValidationPipe, VersioningType } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { NestFactory, Reflector } from '@nestjs/core'
import { getDataSourceToken } from '@nestjs/typeorm'
import { apiReference } from '@scalar/nestjs-api-reference'
import { AppTechRedisService, workerHeartbeatKeyPattern } from '@walnut-server/cache'
import {
  authRuntimeWarnings,
  formatAuthRuntimeSummary,
  formatInstanceSummary,
} from '@walnut-server/config/utils/auth-runtime-summary'
import { formatJwtKeyRingSummary } from '@walnut-server/config/utils/jwt-key-ring'
import { WalnutAdminConstAppEnv, WalnutAdminEnv } from '@walnut-server/const/app/env'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import {
  AuthMetricsService,
  collectAuthCleanupMetrics,
  collectAuthSessionMetrics,
  collectAuthWorkerHeartbeatMetrics,
  MetricsService,
  resolveAuthEventBusConfig,
} from '@walnut-server/observability'
import { JwtKeyRingService } from '@walnut-server/token'

import { getAllConstraints } from '@walnut-server/utils/response'

import { useContainer } from 'class-validator'
import { AppModule } from './app/app.module'
import { mountMetricsRoute } from './app/metrics.composition'
import { mountProbeRoutes, setDraining } from './app/probes.composition'
import { isWorkerStandalone, warnIfWorkerStandalone } from './app/schedule.composition'
import { createSwaggerDocument } from './common/swagger/swagger.document'
import { WalnutAdminLogger } from './modules/techniques/logger'
import { SocketIoAdapter } from './socket/socket.adapter'

// middleware => guards => interceptors => pipes => interceptors

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: WalnutAdminLogger,
    // Sign v2：Nest body parser 的 verify hook 把解析前原始字节挂到 `req.rawBody`；body hash
    // 基于实际 wire 字节，不改 DTO / ValidationPipe / 加密拦截器顺序。拿不到 rawBody 的
    // 非空 body v2 请求一律 40112，不降级 v1。
    rawBody: true,
  })

  // 启动摘要统一走 Nest Logger（Winston 终端 + logs/application / error 文件），
  // 不再绕过日志管道用 console.log/warn；[AuthConfig] / [AuthKeys] / [Instance] 保持可 grep。
  const bootstrapLogger = new Logger('Bootstrap')
  const authConfigLogger = new Logger('AuthConfig')
  const authKeysLogger = new Logger('AuthKeys')
  const instanceLogger = new Logger('Instance')
  const metricsLogger = new Logger('Metrics')

  const configService = app.get(ConfigService)
  const APIPrefix = configService.get<string>('app.api.prefix')!
  const APIVersion = configService.get<string>('app.api.version')!

  const port = configService.get<number>('app.port')!
  const env = configService.get<string>('NODE_ENV')!

  // 强制开关的生效值与来源必须启动可见（grep `[AuthConfig]`），且不含任何 secret。
  const instanceIdentity = resolveAuthEventBusConfig()
  const authConfig = configService.get<IWalnutAuthConfig>('auth')
  if (authConfig !== undefined) {
    authConfigLogger.log(
      formatAuthRuntimeSummary(authConfig, {
        nodeEnv: env,
        instanceIdentity: {
          instanceId: instanceIdentity.instanceId,
          role: instanceIdentity.role,
          eventBusChannel: instanceIdentity.channel,
        },
      }),
    )
    for (const warning of authRuntimeWarnings(authConfig, { nodeEnv: env })) {
      authConfigLogger.warn(warning)
    }
  }

  // 2A：JWT key ring 的启动可见面（grep `[AuthKeys]`）。只打印 kid 列表与保留期提示，
  // 不打印任何 secret —— 轮换 runbook 用 previous 列表核对「旧 key 是否还在 ring 里」。
  const keyRingService = app.get(JwtKeyRingService)
  authKeysLogger.log(
    formatJwtKeyRingSummary(keyRingService.getSummary(), {
      accessTtlSeconds: configService.get<number>('jwt.access.expire') ?? 0,
      refreshTtlSeconds: configService.get<number>('jwt.refresh.expire') ?? 0,
    }),
  )

  // WORKER_STANDALONE=true 时本进程已让出 cron 与 bootstrap（见 schedule.composition.ts）：
  // 打一条启动 warn，避免「worker 没起」只表现为「缓存不更新、cron 不跑」
  warnIfWorkerStandalone()

  const reflector = app.get(Reflector)

  /*
   * F-11（trust proxy 跳数）：**不能**用 `trust proxy = true` —— 那等于信任任意长度的代理跳，客户端自带 X-Forwarded-For 即可伪造 req.ip / req.ips。而本项目的 IP 维度控制全都吃 `req.realIp`（IpMiddleware 用 @supercharge/request-ip，header 优先，与 Express 的 trust proxy 是**两条并存通道**）：IP 黑名单（ip.guard）、限流 tracker（throttler.guard）、失败登录临时拉黑与扫描路径永久拉黑、设备 IP 变更跟踪（device.guard）、风控（risk.guard）。伪造 XFF 的后果不止绕过，还包括**嫁祸**任意 IP 进永久黑名单。
   * 所以这里收窄成**具体跳数**：APP_TRUST_PROXY_HOPS（可选，默认 1 = docker 单层 nginx：deploy/docker-compose.yml 只发布 80/443，nginx 用 $remote_addr **覆写**XFF / X-Real-IP，见 deploy/nginx/conf.d/api.conf:50-57）。与边缘 nginx 的耦合口径在 middleware/src/ip.middleware.ts 头注释里有同一段警示。
   * 非整数/负数（含未配置）一律回落默认 1：宁可信任「恰好一跳」也不要回到 true。
   */
  const trustProxyHops = Number.parseInt(
    String(configService.get('APP_TRUST_PROXY_HOPS') ?? ''),
    10,
  )
  app.set(
    'trust proxy',
    Number.isInteger(trustProxyHops) && trustProxyHops >= 0 ? trustProxyHops : 1,
  )

  /*
   * 探针（W2-B）：raw Express 路由，必须在 NestFactory.create 之后、listen 之前挂载
   * （此时 Nest router / 全局中间件 / 全局过滤器都还没注册，请求先被探针接住）。
   * 完整契约见 ./app/probes.composition.ts 头注释。
   * 依赖用惰性 getter：挂载时不解析容器实例，请求到达时才 app.get。
   */
  mountProbeRoutes(app, {
    pg: () => app.get<DataSource>(getDataSourceToken(WalnutPGConnectionName)),
    redis: () => app.get(AppTechRedisService),
  })

  /*
   * 指标端点（R3-B0）：同样必须在 `NestFactory.create()` 之后、`listen()` 之前挂载。
   * 默认关闭；启用时 Bearer token >= 32 字符（config validation 是启动闸，这里是
   * fail-closed 的第二道）。**只打印挂载状态，永远不打印 token。**
   */
  const metricsConfig = configService.get<IWalnutMetricsConfig>('app.metrics')
  const metricsMounted = mountMetricsRoute(app, {
    enabled: metricsConfig?.enabled === true,
    token: metricsConfig?.token,
    metrics: () => app.get(MetricsService),
    // R3-B2：清理任务跑在 worker（无 HTTP 端点），结果写 `AUTH:CLEANUP:*`；
    // api 每次 scrape 前读回并 set Gauge。Redis 抖动只跳过本次刷新。
    beforeRender: async () => {
      const redisClient = app.get(AppTechRedisService).getClient()
      await collectAuthCleanupMetrics(redisClient, app.get(AuthMetricsService))
      // R3-B3：worker 无 HTTP 端点，心跳键（每实例独立键）读回为 Prometheus Gauge
      await collectAuthWorkerHeartbeatMetrics(redisClient, app.get(AuthMetricsService), {
        pattern: workerHeartbeatKeyPattern(),
      })
      // AU-30：现役会话按 PG 全局聚合（多副本值一致；聚合取 max by (job)）
      await collectAuthSessionMetrics(
        app.get<DataSource>(getDataSourceToken(WalnutPGConnectionName)),
        app.get(AuthMetricsService),
      )
    },
  })

  // [Instance] 摘要每个进程只打一次（api / worker 各自进程；多实例按 instanceId 区分）
  instanceLogger.log(
    formatInstanceSummary({
      instanceId: instanceIdentity.instanceId,
      role: instanceIdentity.role,
      workerStandalone: isWorkerStandalone(),
      eventBusEnabled: instanceIdentity.enabled,
      eventBusChannel: instanceIdentity.channel,
      metricsEnabled: metricsMounted,
    }),
  )

  if (metricsMounted) {
    metricsLogger.log(
      '[Metrics] /internal/metrics mounted (Bearer token required; token is not logged)',
    )
  } else if (metricsConfig?.enabled === true) {
    metricsLogger.warn(
      '[Metrics] METRICS_ENABLED=true but /internal/metrics is NOT mounted (METRICS_TOKEN invalid)',
    )
  }

  /* static file */
  // test: http://127.0.0.1:3000/static/images/demo.png
  app.useStaticAssets(join(import.meta.dirname, '/public'), {
    prefix: `/${APIPrefix}/v${APIVersion}/static/`,
    setHeaders(res: IWalnutAdminExpressResponse, _path, _stat) {
      // TODO not working, IDM would init
      res.set('Content-Disposition', 'inline')
    },
  })

  /*
   * 模板与视图引擎：邮件模板由 libs/mailer 的 HandlebarsAdapter 直接消费 handlebars
   * 渲染（不经 Express），OAuth 结果页是静态 HTML 常量
   * （modules/auth/modules/oauth/oauth-done.page.ts）。两者都不需要 Express 视图引擎，
   * 因此这里没有 setViewEngine / setBaseViewsDir —— hbs（GHSA-7f5c-rpf4-86p8，上游无补丁）
   * 已随本批移除。
   */

  /* uri verioning */
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: APIVersion,
    prefix: `${APIPrefix}/v`,
  })

  /* socket io adapter */
  app.useWebSocketAdapter(new SocketIoAdapter(app, configService))

  // global pipes
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      transformOptions: {
        // 入参不填充 undefined，设为 false 可以过滤掉未设置字段
        exposeUnsetFields: false,
      },
      exceptionFactory: (errors: ValidationError[]) =>
        new WalnutAdminExceptionRequestDataError(getAllConstraints(errors).join(',')),
    }),
  )

  // https://github.com/nestjs/nest/issues/528#issuecomment-523144687
  useContainer(app.select(AppModule), { fallbackOnErrors: true })

  // global intercepters
  app.useGlobalInterceptors(
    new ClassSerializerInterceptor(reflector, {
      excludeExtraneousValues: true, // remove fields that are not in the DTO
      enableCircularCheck: true,
    }),
  )

  // api document（F-10：**仅非生产挂载**）
  const openapiPrefix = 'api'
  /*
   * 为什么按环境关掉：这段是 raw express 挂载（app.use），在 Nest 路由与全局 guard 链**之外**摘不到任何认证 —— 全量 Scalar 文档 = 接口清单 + wire DTO 字段 + 权限点，是生产对外最省事的侦察面。口径与 apps/server/AGENTS.md「开发模式下 Scalar API Reference 在 http://localhost:3000/api」一致：文档本来就只承诺开发环境提供。
   * 判据用 libs/const 的 WalnutAdminEnv（process.env.NODE_ENV 的模块求值快照），与启动脚本的 cross-env NODE_ENV=production 同源（start:prod / 容器 env），不依赖 env 文件里是否又写了一遍 NODE_ENV。stage 仍挂载（预发需要联调文档）。
   */
  if (WalnutAdminEnv !== WalnutAdminConstAppEnv.PROD) {
    // 组装点唯一：common/swagger/swagger.document.ts（options 来源 + bearer 批量注入，
    // 与离线导出 openapi.json 同一条路径）。工厂是惰性的（Scalar 每次取文档都会调），
    // 注入带幂等标记，重复调用不会叠加 security 数组。
    const documentFactory = () => createSwaggerDocument(app)

    app.use(
      `/${openapiPrefix}`,
      apiReference({
        content: documentFactory,
        theme: 'moon',
      }),
    )
  }

  await app.listen(port)

  /*
   * 容器/Docker stop 发 SIGTERM 时的优雅关闭。Nest 的关闭序列是：prepareClose → onModuleDestroy（Redis quit）→ beforeApplicationShutdown（CAP 落盘） → dispose（停 HTTP / socket.io）→ onApplicationShutdown（TypeORM 关池、Bull 关队列）。
   * ① cap.js 的 `process.exit(0)` 竞争已在 @walnut-server/security/cap 里根治：它在构造期抢注册的 SIGTERM/SIGINT/SIGQUIT/beforeExit 被摘掉，cleanup 改由 SecurityCapService.beforeApplicationShutdown 调用（见 libs/security/src/cap/cap.shutdown.ts 头注释）。这里**不需要**再为 cap 做任何兜底。
   * ② `useProcessExit: true` 是必须的：Nest 默认在关闭序列跑完后 `process.kill(process.pid, signal)` 重发信号（nest-application-context.js:245-252），而下面给 SIGTERM/SIGINT 注册的 `setDraining` 监听器会**接住**这次重发（Node 只在没有监听器时才走默认终止）—— 进程于是交给「事件循环自然空掉」，只要还剩一句异步尾巴（winston 传输、socket.io 定时器）就永远不退出。改成显式 process.exit(0)：退出码与 cap.js 自己 `exit(0)` 的旧行为一致，但**只在整个序列（含 PG / Bull 的 onApplicationShutdown）跑完之后**才发生。
   */
  app.enableShutdownHooks(undefined, { useProcessExit: true })

  // draining 监听必须在 enableShutdownHooks() **之后**注册：注册任一信号监听器会抑制
  // Node 的默认终止行为。若提前注册，启动窗口内（Nest 的关闭钩子还没挂上）收到的 SIGTERM 会被吞掉 —— 进程继续启动，编排层等不到退出。放在这里之后，信号要么走
  // Nest 的优雅关闭，要么由本监听置位 readiness（编排层停止导流），两者互不干扰。SIGTERM / SIGINT 同款处理（容器 stop / 本地 Ctrl-C 都能让 readiness 先 503）。
  process.on('SIGTERM', () => setDraining(true))
  process.on('SIGINT', () => setDraining(true))

  bootstrapLogger.log(`APP is running in ${env} mode on ${await app.getUrl()}`)
  // 与挂载条件同一判据：生产没挂文档就不要打「文档在这里」的日志（否则是误导性的暴露暗示）
  if (WalnutAdminEnv !== WalnutAdminConstAppEnv.PROD) {
    bootstrapLogger.log(`Swagger document is host on ${await app.getUrl()}/${openapiPrefix}`)
  }
}
void bootstrap()
