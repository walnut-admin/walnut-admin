import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import type { IAuthEventBusConfig } from './event-bus.config'
import type { AuthBusEventType, IAuthBusEnvelope } from './event-bus.types'
import { Buffer } from 'node:buffer'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ModuleRef } from '@nestjs/core'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { createClient, RedisClientType } from 'redis'
import { AuthMetricsService } from '../metrics/auth.metrics'
import {
  AUTH_EVENT_BUS_DEFAULTS,
  normalizePublishTimeoutMs,
  normalizeSocketReconcileIntervalMs,
  resolveAuthEventBusConfig,
} from './event-bus.config'
import {
  AUTH_BUS_MAX_MESSAGE_BYTES,
  createAuthBusEnvelope,
  parseAuthBusEnvelope,
} from './event-bus.types'

/** 总线信封 type（`auth.*`）→ 进程内事件名（`event.*`）；监听器零改动 */
const LOCAL_EVENT_BY_BUS_TYPE: Readonly<Record<AuthBusEventType, string>> = {
  'auth.session.revoked': WalnutAdminConstAppEvent.AUTH_SESSION_REVOKED,
  'auth.authz.version.bumped': WalnutAdminConstAppEvent.AUTH_AUTHZ_VERSION_BUMPED,
  'auth.client_policy.changed': WalnutAdminConstAppEvent.AUTH_CLIENT_POLICY_CHANGED,
  'app.setting.changed': WalnutAdminConstAppEvent.APP_SETTING_CHANGED,
  'auth.policy.changed': WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED,
  'auth.oauth.sse.ready': WalnutAdminConstAppEvent.AUTH_OAUTH_SSE_READY,
}

const PUBLISHER_DISABLED_MESSAGE =
  '[AuthEventBus] publisher not connected; cross-instance delivery skipped (local event already emitted)'

/**
 * 跨实例 Auth 事件总线（R3-B1，Redis pub/sub）。
 *
 * 本地优先 / 远端尽力：emit 先同步本地 EventEmitter2，再 fire-and-forget publish；
 * 失败 / 超时只计数不抛。订阅端按**本进程发布的信封 id** 跳过自身消息（而不是只比
 * instanceId —— 两个副本若共享 hostname 仍能互收）、按 id 去重 60s，未知消息只计数。
 * 断线自动重连并触发 onReconnect（reconcile / 本地缓存失效兜底）；ENABLED=false 退化为纯本地。
 * 自建 publisher / subscriber 两条连接（SUBSCRIBE 模式不能复用普通 client）。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-r3-multi-instance-observability-plan.md
 */
@Injectable()
export class AuthEventBusService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthEventBusService.name)

  private config: IAuthEventBusConfig | null = null
  private publisher: RedisClientType | null = null
  private subscriber: RedisClientType | null = null
  private started = false
  private stopped = false
  private readyOnce = false
  private reconnectHandlers = new Set<() => void | Promise<void>>()

  /** id → 过期时刻（ms）；只在订阅端写入 */
  private readonly dedupe = new Map<string, number>()
  /** 本进程 publish 出去的信封 id → 过期时刻（ms）；用于跳过自己消息的回声 */
  private readonly selfPublished = new Map<string, number>()
  /** 限频 warn 的 key（type / invalid） */
  private readonly warned = new Set<string>()

  private socketReconcileIntervalMs: number = AUTH_EVENT_BUS_DEFAULTS.socketReconcileIntervalMs

  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly metrics?: AuthMetricsService,
    @Optional() private readonly emitter?: EventEmitter2,
    // Policy Center auth.event-bus.tunables（observe 仅预览，enforce 才应用）。
    // 延迟经 ModuleRef 解析：避免 EventBus ← Runtime ← PolicyCenterService ← AuthClientPolicyService ← EventBus 的构造环。
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.start()
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop()
  }

  /** 当前配置（未启动时按 env 惰性解析；不建连接） */
  getConfig(): IAuthEventBusConfig {
    this.config ??= resolveAuthEventBusConfig()
    return this.config
  }

  /** 生效的 socket reconcile 周期（Policy Center 应用值或代码默认） */
  getSocketReconcileIntervalMs(): number {
    return this.socketReconcileIntervalMs
  }

  get instanceId(): string {
    return this.getConfig().instanceId
  }

  get channel(): string {
    return this.getConfig().channel
  }

  isEnabled(): boolean {
    return this.getConfig().enabled
  }

  /** 订阅连接是否处于 up（publish 成功不代表 bus_up；这里只看 subscriber） */
  isUp(): boolean {
    return this.subscriber?.isReady === true
  }

  /**
   * 发布领域事件：本地 emit 永远执行（与总线开关 / 连通性无关），远端 publish best-effort。
   * 同一事件在不同实例上各执行一次本地 emit；订阅端跳过自身消息，不会双踢。
   */
  emit<T>(type: AuthBusEventType, payload: T): void {
    this.emitLocal(type, payload)

    const config = this.getConfig()
    if (!config.enabled) return

    void this.publish(type, payload)
  }

  /**
   * 只发布到其他实例（本地不 emit）。正常业务不要用 —— `emit` 已覆盖；留给
   * 「本地已单独投递」的 OAuth SSE 之类场景做语义显式化。
   */
  publishToPeers<T>(type: AuthBusEventType, payload: T): void {
    if (!this.getConfig().enabled) return
    void this.publish(type, payload)
  }

  /**
   * 执行一次远端发布（不本地 emit）。返回是否成功；超时 / 未连接 / 超大消息
   * 都只记指标与限频日志，不抛出。
   */
  async publish<T>(type: AuthBusEventType, payload: T): Promise<boolean> {
    const config = this.getConfig()

    if (!config.enabled) {
      return false
    }

    const envelope = createAuthBusEnvelope(type, payload, { instanceId: config.instanceId })
    this.recordSelfPublished(envelope.id)
    const raw = JSON.stringify(envelope)

    if (Buffer.byteLength(raw, 'utf8') > AUTH_BUS_MAX_MESSAGE_BYTES) {
      this.metrics?.recordEventBusPublish({ type, result: 'failure' })
      this.warnOnce(
        `oversize:${type}`,
        `[AuthEventBus] refusing to publish oversize message: type=${type}, id=${envelope.id}, bytes=${Buffer.byteLength(raw, 'utf8')}`,
      )
      return false
    }

    const publisher = this.publisher
    if (publisher === null || !publisher.isOpen) {
      this.metrics?.recordEventBusPublish({ type, result: 'failure' })
      this.warnOnce('publisher-down', PUBLISHER_DISABLED_MESSAGE)
      return false
    }

    try {
      await withTimeout(
        publisher.publish(this.channel, raw),
        config.publishTimeoutMs,
        `publish timeout after ${config.publishTimeoutMs}ms`,
      )
      this.metrics?.recordEventBusPublish({ type, result: 'ok' })
      return true
    } catch (error) {
      const timeout = isTimeoutError(error)
      this.metrics?.recordEventBusPublish({ type, result: timeout ? 'timeout' : 'failure' })
      // 只打 type / id / result，不打 payload（可能含内部 id）
      this.logger.error(
        `[AuthEventBus] publish failed: type=${type}, id=${envelope.id}, result=${
          timeout ? 'timeout' : 'failure'
        }, error=${error instanceof Error ? error.message : String(error)}`,
      )
      return false
    }
  }

  /**
   * 订阅端处理一条原始消息（public 供单测直接喂消息；生产由 SUBSCRIBE 回调调用）。
   * 从不抛出。
   */
  handleRawMessage(raw: string): void {
    const parsed = parseAuthBusEnvelope(raw)

    if (!parsed.ok) {
      const result = parsed.reason === 'unknown_type' ? 'unknown' : 'invalid'
      this.metrics?.recordEventBusReceive({ type: 'unknown', result })
      this.warnOnce(
        `${result}:${parsed.reason}`,
        `[AuthEventBus] ignoring ${result} message (${parsed.reason})`,
      )
      return
    }

    const envelope = parsed.envelope
    const now = Date.now()

    // 自身判定按发布过的信封 id，不依赖 instanceId 相等：两个副本即使 hostname 相同
    // （回落到同一 hostname / 部署漏配唯一实例标识）也不会互相把对方事件当自身跳过。
    this.pruneSelfPublished(now)
    if (this.selfPublished.has(envelope.id)) {
      this.metrics?.recordEventBusReceive({ type: envelope.type, result: 'self' })
      return
    }

    this.pruneDedupe(now)

    const expiry = this.dedupe.get(envelope.id)
    if (expiry !== undefined && expiry > now) {
      this.metrics?.recordEventBusReceive({ type: envelope.type, result: 'duplicate' })
      return
    }

    this.dedupe.set(envelope.id, now + this.getConfig().dedupeTtlMs)

    this.metrics?.recordEventBusReceive({ type: envelope.type, result: 'ok' })
    this.observeLag(envelope)

    this.emitLocal(envelope.type, envelope.payload)
  }

  /** 注册「订阅连接重连成功」回调；返回注销函数。回调异常只 warn。 */
  registerReconnectHandler(handler: () => void | Promise<void>): () => void {
    this.reconnectHandlers.add(handler)
    return () => {
      this.reconnectHandlers.delete(handler)
    }
  }

  /** 建立连接并订阅（幂等；测试可重复调用，但通常由 onModuleInit 触发） */
  async start(): Promise<void> {
    this.stopped = false
    this.config = resolveAuthEventBusConfig()
    await this.applyPolicyTunables()

    if (!this.config.enabled) {
      this.logger.log('[AuthEventBus] disabled by AUTH_EVENT_BUS_ENABLED=false (local-only events)')
      this.metrics?.setEventBusUp(false)
      return
    }

    if (this.started) return
    this.started = true

    this.logger.log(
      `[AuthEventBus] starting: instanceId=${this.config.instanceId}, role=${this.config.role}, channel=${this.config.channel}`,
    )

    try {
      await this.connectPublisher()
      await this.connectSubscriber()
    } catch (error) {
      // Redis 不可用时不阻塞启动：认证已 fail-closed，总线退化为本地事件 + reconcile。
      this.metrics?.setEventBusUp(false)
      this.logger.error(
        `[AuthEventBus] failed to start: ${
          error instanceof Error ? error.message : String(error)
        } — falling back to local-only events + socket reconcile`,
      )
    }
  }

  private getPolicyRuntime(): IPolicyRuntimeResolver | undefined {
    if (this.moduleRef === undefined) return undefined
    try {
      return this.moduleRef.get<IPolicyRuntimeResolver>(WALNUT_ADMIN_POLICY_RUNTIME, {
        strict: false,
      })
    } catch {
      return undefined
    }
  }

  private async applyPolicyTunables(): Promise<void> {
    const policyRuntime = this.getPolicyRuntime()
    if (policyRuntime === undefined || this.config === null) return
    const decision = await policyRuntime.resolveRuntimePolicy<{
      publishTimeoutMs: number
      socketReconcileIntervalMs: number
    }>('auth.event-bus.tunables', {
      baseline: {
        publishTimeoutMs: AUTH_EVENT_BUS_DEFAULTS.publishTimeoutMs,
        socketReconcileIntervalMs: AUTH_EVENT_BUS_DEFAULTS.socketReconcileIntervalMs,
      },
    })
    this.config.publishTimeoutMs = normalizePublishTimeoutMs(decision.value.publishTimeoutMs)
    this.socketReconcileIntervalMs = normalizeSocketReconcileIntervalMs(
      decision.value.socketReconcileIntervalMs,
    )
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.started = false
    this.readyOnce = false
    this.reconnectHandlers.clear()
    this.dedupe.clear()
    this.selfPublished.clear()
    this.metrics?.setEventBusUp(false)

    const subscriber = this.subscriber
    const publisher = this.publisher
    this.subscriber = null
    this.publisher = null

    await Promise.all([closeRedisClient(subscriber), closeRedisClient(publisher)])
  }

  /** 测试 / 子类可覆盖：创建独立的 publisher 连接 */
  protected async createPublisherClient(): Promise<RedisClientType> {
    return this.createRedisClient()
  }

  /** 测试 / 子类可覆盖：创建独立的 subscriber 连接（进入 SUBSCRIBE 模式） */
  protected async createSubscriberClient(): Promise<RedisClientType> {
    return this.createRedisClient()
  }

  private async connectPublisher(): Promise<void> {
    const client = await this.createPublisherClient()
    this.publisher = client
    client.on('error', (error: Error) => {
      this.logger.warn(`[AuthEventBus] publisher connection error: ${error.message}`)
    })
    if (!client.isOpen) {
      await client.connect()
    }
  }

  private async connectSubscriber(): Promise<void> {
    const client = await this.createSubscriberClient()
    this.subscriber = client

    client.on('error', (error: Error) => {
      this.metrics?.setEventBusUp(false)
      this.logger.warn(`[AuthEventBus] subscriber connection error: ${error.message}`)
    })
    client.on('end', () => {
      this.metrics?.setEventBusUp(false)
      this.logger.warn('[AuthEventBus] subscriber connection closed')
    })
    client.on('ready', () => {
      this.metrics?.setEventBusUp(true)

      if (!this.readyOnce) {
        this.readyOnce = true
        this.logger.log('[AuthEventBus] subscriber ready')
        return
      }

      this.metrics?.recordEventBusReconnect()
      this.logger.warn('[AuthEventBus] subscriber reconnected; running reconnect handlers')
      void this.runReconnectHandlers()
    })

    if (!client.isOpen) {
      await client.connect()
    }

    await client.subscribe(this.channel, (message) => this.handleRawMessage(message))

    // connect() 的 resolve 与首次 ready 的先后由 node-redis 决定；两种顺序都保证 up=1。
    this.metrics?.setEventBusUp(true)
  }

  private async runReconnectHandlers(): Promise<void> {
    if (this.stopped) return

    for (const handler of [...this.reconnectHandlers]) {
      try {
        await handler()
      } catch (error) {
        this.logger.warn(
          `[AuthEventBus] reconnect handler failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
  }

  private createRedisClient(): RedisClientType {
    return createClient({
      socket: {
        host: this.configService.get<string>('app.redis.host'),
        port: this.configService.get<number>('app.redis.port'),
        reconnectStrategy: (retries: number) => Math.min(100 + retries * 100, 3_000),
      },
      password: this.configService.get<string>('app.redis.pass'),
      database: this.configService.get<number>('app.redis.db') ?? 0,
      // 断线时 publish 立即失败（由指标 + reconcile 兜底），不排队堆积。
      disableOfflineQueue: true,
    })
  }

  private emitLocal(type: AuthBusEventType, payload: unknown): void {
    const eventName = LOCAL_EVENT_BY_BUS_TYPE[type]
    if (eventName === undefined) return

    try {
      this.emitter?.emit(eventName, payload)
    } catch (error) {
      this.logger.error(
        `[AuthEventBus] local listener failed: event=${eventName}, error=${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  private observeLag(envelope: IAuthBusEnvelope): void {
    const publishedAt = Date.parse(envelope.at)
    if (!Number.isFinite(publishedAt)) return
    this.metrics?.observeEventBusLag({
      type: envelope.type,
      seconds: (Date.now() - publishedAt) / 1000,
    })
  }

  private recordSelfPublished(id: string): void {
    const now = Date.now()
    this.pruneSelfPublished(now)
    this.selfPublished.set(id, now + this.getConfig().dedupeTtlMs)

    const maxEntries = this.getConfig().dedupeMaxEntries
    if (this.selfPublished.size <= maxEntries) return
    const overflow = this.selfPublished.size - maxEntries
    let removed = 0
    for (const key of this.selfPublished.keys()) {
      if (removed >= overflow) break
      this.selfPublished.delete(key)
      removed += 1
    }
  }

  private pruneSelfPublished(now: number): void {
    for (const [id, expiry] of this.selfPublished) {
      if (expiry <= now) {
        this.selfPublished.delete(id)
      }
    }
  }

  private pruneDedupe(now: number): void {
    const config = this.getConfig()

    for (const [id, expiry] of this.dedupe) {
      if (expiry <= now) {
        this.dedupe.delete(id)
      }
    }

    if (this.dedupe.size < config.dedupeMaxEntries) return

    // 仍超上限：按插入顺序淘汰最旧（Map 保持插入序），保证内存有界。
    const overflow = this.dedupe.size - config.dedupeMaxEntries + 1
    let removed = 0
    for (const id of this.dedupe.keys()) {
      if (removed >= overflow) break
      this.dedupe.delete(id)
      removed += 1
    }
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.logger.warn(message)
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs)

    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('publish timeout')
}

async function closeRedisClient(client: RedisClientType | null): Promise<void> {
  if (client === null) return

  try {
    if (client.isOpen) {
      await client.quit()
    }
  } catch {
    // 关闭失败不影响进程退出（连接已断时 quit 会抛）
  }
}
