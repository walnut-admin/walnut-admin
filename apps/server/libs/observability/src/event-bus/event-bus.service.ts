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

/** Policy Center auth.event-bus.tunables 策略键 */
const AUTH_EVENT_BUS_TUNABLES_POLICY_KEY = 'auth.event-bus.tunables'

/** 启动期建连的最大尝试次数（有界重试；Redis 恢复后也可再次 start()） */
export const AUTH_EVENT_BUS_START_MAX_ATTEMPTS = 3
/** 启动期两次尝试之间的间隔 */
export const AUTH_EVENT_BUS_START_RETRY_DELAY_MS = 100
/** 单次 connect 的兜底超时（防止 node-redis 无限重连把启动拖死） */
export const AUTH_EVENT_BUS_CONNECT_TIMEOUT_MS = 5_000
/** 关闭连接时等待 QUIT 回复的上限；超时 / 未 ready 直接 destroy */
export const AUTH_EVENT_BUS_CLOSE_TIMEOUT_MS = 2_000

/** 内部：start 过程被 stop() 打断（epoch 失效 / stopped）时用于中止当前连接流程 */
class StartAbortedError extends Error {
  constructor() {
    super('auth event bus start aborted by stop/restart')
    this.name = 'StartAbortedError'
  }
}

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
  private publisherEpoch = 0
  private subscriberEpoch = 0
  /** 生命周期代次：stop()/start() 递增；旧 start 流程发现代次变化立即收手，避免覆盖新连接 */
  private lifecycleEpoch = 0
  private started = false
  private stopped = false
  private readyOnce = false
  private startPromise: Promise<void> | null = null
  /** 重连回调在 stop()/start() 之间保留（跨停机仍需本地缓存失效 / reconcile 兜底） */
  private reconnectHandlers = new Set<() => void | Promise<void>>()
  private policyChangedListener: ((payload?: unknown) => void) | null = null
  private reapplyQueue: Promise<void> = Promise.resolve()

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
    if (this.startPromise !== null) return this.startPromise

    this.stopped = false
    this.lifecycleEpoch += 1
    const epoch = this.lifecycleEpoch
    const promise = this.doStart(epoch)
    this.startPromise = promise
    const clearStartPromise = (): void => {
      if (this.startPromise === promise) {
        this.startPromise = null
      }
    }
    void promise.then(clearStartPromise, clearStartPromise)
    return promise
  }

  private isStale(epoch: number): boolean {
    return this.stopped || this.lifecycleEpoch !== epoch
  }

  private async closeEpochClients(epoch: number): Promise<void> {
    const subscriber = this.subscriberEpoch === epoch ? this.subscriber : null
    const publisher = this.publisherEpoch === epoch ? this.publisher : null

    if (this.subscriberEpoch === epoch) {
      this.subscriber = null
      this.subscriberEpoch = 0
    }
    if (this.publisherEpoch === epoch) {
      this.publisher = null
      this.publisherEpoch = 0
    }

    await Promise.all([closeRedisClient(subscriber), closeRedisClient(publisher)])
  }

  private async doStart(epoch: number): Promise<void> {
    this.config = resolveAuthEventBusConfig()
    await this.applyPolicyTunables()
    if (this.isStale(epoch)) return

    if (!this.config.enabled) {
      this.logger.log('[AuthEventBus] disabled by AUTH_EVENT_BUS_ENABLED=false (local-only events)')
      this.metrics?.setEventBusUp(false)
      return
    }

    if (this.started) return
    this.started = true
    this.attachPolicyListener()

    this.logger.log(
      `[AuthEventBus] starting: instanceId=${this.config.instanceId}, role=${this.config.role}, channel=${this.config.channel}`,
    )

    let lastError: unknown
    for (let attempt = 1; attempt <= AUTH_EVENT_BUS_START_MAX_ATTEMPTS; attempt += 1) {
      if (this.isStale(epoch)) {
        await this.closeEpochClients(epoch)
        return
      }
      try {
        await this.connectPublisher(epoch)
        if (this.isStale(epoch)) {
          await this.closeEpochClients(epoch)
          return
        }
        await this.connectSubscriber(epoch)
        if (this.isStale(epoch)) {
          await this.closeEpochClients(epoch)
          return
        }
        return
      } catch (error) {
        lastError = error
        // 部分成功必须清理干净：否则 publisher 泄漏、subscriber 半连接、started 卡死导致永不重试。
        // 只清理本代次的连接，避免旧 start 流程误关 stop 后新 start 建立的连接。
        await this.closeEpochClients(epoch)
        if (this.isStale(epoch)) return
        this.metrics?.setEventBusUp(false)
        if (attempt < AUTH_EVENT_BUS_START_MAX_ATTEMPTS) {
          await delay(AUTH_EVENT_BUS_START_RETRY_DELAY_MS)
          if (this.isStale(epoch)) return
        }
      }
    }

    if (this.isStale(epoch)) return

    // 有界重试耗尽：不阻塞启动（认证已 fail-closed，总线退化为本地事件 + reconcile）；
    // started 复位，后续再次 start()（或进程外部触发）仍可重试。
    this.started = false
    this.metrics?.setEventBusUp(false)
    this.logger.error(
      `[AuthEventBus] failed to start after ${AUTH_EVENT_BUS_START_MAX_ATTEMPTS} attempts: ${
        lastError instanceof Error ? lastError.message : String(lastError)
      } — falling back to local-only events + socket reconcile`,
    )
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
    }>(AUTH_EVENT_BUS_TUNABLES_POLICY_KEY, {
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

  /**
   * Policy Center 变更事件（auth.policy.changed）→ 运行期重新读取 auth.event-bus.tunables。
   * key 缺省 = 整表失效；其他策略族不影响总线调优，直接忽略。
   */
  handlePolicyChanged(payload?: unknown): void {
    const key =
      typeof payload === 'object' && payload !== null
        ? (payload as { key?: unknown }).key
        : undefined
    if (typeof key === 'string' && key !== '' && key !== AUTH_EVENT_BUS_TUNABLES_POLICY_KEY) {
      return
    }

    this.reapplyQueue = this.reapplyQueue
      .then(async () => this.reapplyPolicyTunables())
      .catch((error: unknown) => {
        this.logger.warn(
          `[AuthEventBus] failed to reapply policy tunables: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      })
  }

  private async reapplyPolicyTunables(): Promise<void> {
    if (this.stopped || this.config === null) return
    await this.applyPolicyTunables()
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.started = false
    // 代次 +1：正在进行的 start 流程（可能停在 connect / subscribe 中途）恢复后会看到
    // 代次失效并自行收手，不能再把新连接写回 subscriber/publisher 造成泄漏。
    this.lifecycleEpoch += 1
    this.startPromise = null
    this.detachPolicyListener()
    // 注意：reconnectHandlers 不在这里清空 —— 其他服务持有注册句柄，stop/start 后仍需
    // 在订阅连接 ready 时触发本地缓存失效 / reconcile；readyOnce 保持，使重启后的首次
    // ready 也按「重连」处理并运行回调。
    this.dedupe.clear()
    this.selfPublished.clear()
    this.metrics?.setEventBusUp(false)

    await this.disconnectClients()
  }

  private attachPolicyListener(): void {
    if (this.emitter === undefined || this.policyChangedListener !== null) return
    const emitter = this.emitter as unknown as {
      on?: (event: string, listener: (payload?: unknown) => void) => unknown
    }
    if (typeof emitter.on !== 'function') return
    const listener = (payload?: unknown) => this.handlePolicyChanged(payload)
    this.policyChangedListener = listener
    emitter.on(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED, listener)
  }

  private detachPolicyListener(): void {
    if (this.policyChangedListener === null) return
    const emitter = this.emitter as unknown as {
      off?: (event: string, listener: (payload?: unknown) => void) => unknown
      removeListener?: (event: string, listener: (payload?: unknown) => void) => unknown
    }
    const listener = this.policyChangedListener
    this.policyChangedListener = null
    if (typeof emitter.off === 'function') {
      emitter.off(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED, listener)
    } else if (typeof emitter.removeListener === 'function') {
      emitter.removeListener(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED, listener)
    }
  }

  private async disconnectClients(): Promise<void> {
    const subscriber = this.subscriber
    const publisher = this.publisher
    this.subscriber = null
    this.publisher = null
    this.subscriberEpoch = 0
    this.publisherEpoch = 0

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

  private async connectPublisher(epoch: number): Promise<void> {
    let client: RedisClientType | null = null
    try {
      client = await this.createPublisherClient()
      if (this.isStale(epoch)) throw new StartAbortedError()
      client.on('error', (error: Error) => {
        this.logger.warn(`[AuthEventBus] publisher connection error: ${error.message}`)
      })
      // 先登记再 connect：stop() 在 connect 挂起期间也能 destroy 进行中的连接（不会泄漏）。
      this.publisher = client
      this.publisherEpoch = epoch
      if (!client.isOpen) {
        await withTimeout(
          client.connect(),
          AUTH_EVENT_BUS_CONNECT_TIMEOUT_MS,
          `publisher connect timeout after ${AUTH_EVENT_BUS_CONNECT_TIMEOUT_MS}ms`,
        )
      }
      // stop 可能在 await connect 期间发生：检查代次后再把成功结果交给 doStart。
      if (this.isStale(epoch)) throw new StartAbortedError()
    } catch (error) {
      if (this.publisher === client) {
        this.publisher = null
        this.publisherEpoch = 0
      }
      await closeRedisClient(client)
      throw error
    }
  }

  private async connectSubscriber(epoch: number): Promise<void> {
    let client: RedisClientType | null = null
    try {
      client = await this.createSubscriberClient()
      if (this.isStale(epoch)) throw new StartAbortedError()

      const isCurrent = (): boolean =>
        this.subscriber === client && this.subscriberEpoch === epoch && !this.stopped

      client.on('error', (error: Error) => {
        if (!isCurrent()) return
        this.metrics?.setEventBusUp(false)
        this.logger.warn(`[AuthEventBus] subscriber connection error: ${error.message}`)
      })
      client.on('end', () => {
        if (!isCurrent()) return
        this.metrics?.setEventBusUp(false)
        this.logger.warn('[AuthEventBus] subscriber connection closed')
      })
      client.on('ready', () => {
        if (!isCurrent()) return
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

      // 先登记再 connect：stop() 在 connect/subscribe 挂起期间能清理进行中的 subscriber。
      this.subscriber = client
      this.subscriberEpoch = epoch

      if (!client.isOpen) {
        await withTimeout(
          client.connect(),
          AUTH_EVENT_BUS_CONNECT_TIMEOUT_MS,
          `subscriber connect timeout after ${AUTH_EVENT_BUS_CONNECT_TIMEOUT_MS}ms`,
        )
      }
      if (this.isStale(epoch) || this.subscriber !== client) throw new StartAbortedError()

      await withTimeout(
        client.subscribe(this.channel, (message) => this.handleRawMessage(message)),
        AUTH_EVENT_BUS_CONNECT_TIMEOUT_MS,
        `subscriber subscribe timeout after ${AUTH_EVENT_BUS_CONNECT_TIMEOUT_MS}ms`,
      )
      // stop/start 竞争：connect/subscribe 成功返回时若已被 stop，不能把泄漏的订阅者留给调用方。
      if (this.isStale(epoch) || this.subscriber !== client) throw new StartAbortedError()
    } catch (error) {
      if (this.subscriber === client) {
        this.subscriber = null
        this.subscriberEpoch = 0
      }
      await closeRedisClient(client)
      throw error
    }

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

  const destroy = (): void => {
    try {
      const fn = (client as unknown as { destroy?: () => void }).destroy
      if (typeof fn === 'function') fn.call(client)
    } catch {
      // ignore
    }
  }

  // 只有 ready 时才 await QUIT（且有界）；isOpen=true/isReady=false 时客户端正在重连，
  // 此时 quit 会排队等重连、可能永久挂起 —— 直接 destroy。
  if (client.isOpen && client.isReady) {
    try {
      await withTimeout(
        client.quit(),
        AUTH_EVENT_BUS_CLOSE_TIMEOUT_MS,
        `quit timeout after ${AUTH_EVENT_BUS_CLOSE_TIMEOUT_MS}ms`,
      )
    } catch {
      // 超时 / 连接已断：落到 destroy 兜底
    }
  }

  destroy()
}

async function delay(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}
