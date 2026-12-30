import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { createClient as createRedisClient, RedisClientType } from 'redis'

/** 单次连接尝试 + 启动整体连接的上限（防止 Redis 不可达时启动无限挂起） */
export const REDIS_CONNECT_TIMEOUT_MS = 5_000
/** 启动期最大连接尝试次数（有界重试；成功 ready 后的运行期重连仍无限退避） */
export const REDIS_INITIAL_CONNECT_MAX_ATTEMPTS = 3
/** 单条命令超时（有界等待；超时只拒绝调用方 Promise，不保证服务端命令未执行） */
export const REDIS_COMMAND_TIMEOUT_MS = 5_000
/** 重连退避上限（有界退避，不是放弃重连） */
export const REDIS_RECONNECT_MAX_DELAY_MS = 3_000
/** 关闭时等待 QUIT 回复的上限；超时后强制 destroy，避免停机挂起 */
export const REDIS_CLOSE_TIMEOUT_MS = 2_000

@Injectable()
export class AppTechRedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AppTechRedisService.name)

  private client: RedisClientType
  /** 是否已完成过首次连接：区分启动期有界重试与运行期无限重连 */
  private hasConnected = false

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit() {
    this.logger.log('Initializing Redis client...')
    this.hasConnected = false
    this.client = this.createClient()
    this.client.on('error', (error: Error) => {
      this.logger.warn(`Redis client error: ${error.message}`)
    })
    this.client.on('ready', () => {
      this.hasConnected = true
    })

    try {
      // node-redis 的 connect() 只有 reconnectStrategy 返回 Error/false 才 reject；
      // 仅在单次 socket 上设 connectTimeout 不能覆盖整体启动（每次重连都重新计时），
      // 所以这里用总超时把整段首次连接（含重试）钉死，超时后 destroy 停止后台重试。
      await withTimeout(
        this.client.connect(),
        REDIS_CONNECT_TIMEOUT_MS,
        `Redis connect timeout after ${REDIS_CONNECT_TIMEOUT_MS}ms`,
      )
    } catch (error) {
      await closeRedisClient(this.client)
      const host = this.configService.get<string>('app.redis.host')
      const port = this.configService.get<number>('app.redis.port')
      throw new Error(
        `Redis connection failed (${String(host)}:${String(port)}): ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      )
    }

    this.hasConnected = true

    this.logger.log(
      `Redis client connected (db=${this.configService.get<number>('app.redis.db') ?? 0}).`,
    )
  }

  async onModuleDestroy() {
    if (this.client === undefined) return

    // 有界关闭：仅在 ready 时尝试 QUIT（连接中 / 重连中 isOpen=true 但 isReady=false，
    // 此时 quit 会排队等重连，可能永远不返回）；无论 QUIT 成功、超时还是异常都 destroy 兜底。
    await closeRedisClient(this.client)

    this.logger.log('Redis client disconnected.')
  }

  getClient(): RedisClientType {
    return this.client
  }

  /** 测试可覆盖：构造实际 Redis 客户端（带启动期有界重试策略） */
  protected createClient(): RedisClientType {
    return createRedisClient({
      socket: {
        host: this.configService.get('app.redis.host'),
        port: this.configService.get('app.redis.port'),
        connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
        reconnectStrategy: (retries: number) => {
          // 启动期只允许有限次重试：重试耗尽返回 Error 让 connect() 明确失败，
          // 而不是永远在后台重连把启动挂死。首次 ready 之后的断线重连不设次数上限。
          if (!this.hasConnected && retries >= REDIS_INITIAL_CONNECT_MAX_ATTEMPTS - 1) {
            return new Error(
              `Redis initial connection failed after ${REDIS_INITIAL_CONNECT_MAX_ATTEMPTS} attempts`,
            )
          }
          return Math.min(100 + retries * 100, REDIS_RECONNECT_MAX_DELAY_MS)
        },
      },
      password: this.configService.get('app.redis.pass'),
      // 可选逻辑库（默认 0）：集成测试用 15 与 dev 缓存隔离；生产不配置即 0
      database: this.configService.get<number>('app.redis.db') ?? 0,
      // 断线期间命令立即失败而不是排队堆积（fail-closed；避免重连后突然执行过期的一次性消费）
      disableOfflineQueue: true,
      // 所有命令默认有界超时（GETDEL 等非幂等命令超时后不取消，调用方不得假设未消费）
      commandOptions: { timeout: REDIS_COMMAND_TIMEOUT_MS },
    })
  }

  /**
   * 根据 pattern 批量删除 key（使用 SCAN，安全）
   */
  async delByPattern(pattern: string, batchSize = 100): Promise<number> {
    let deleted = 0
    const pipeline: string[] = []

    for await (const key of this.client.scanIterator({
      MATCH: pattern,
      COUNT: batchSize,
    })) {
      pipeline.push(...key)

      if (pipeline.length >= batchSize) {
        deleted += await this.client.del(pipeline)
        pipeline.length = 0
      }
    }

    // 清理剩余的 key
    if (pipeline.length > 0) {
      deleted += await this.client.del(pipeline)
    }

    if (deleted > 0) {
      this.logger.debug(`delByPattern executed - pattern="${pattern}", deleted=${deleted}`)
    }

    return deleted
  }
}

/** 强制销毁客户端（同步、幂等兜底；不同 redis 版本 / 测试桩可能没有 destroy） */
function destroyClient(client: RedisClientType): void {
  try {
    const destroy = (client as unknown as { destroy?: () => void }).destroy
    if (typeof destroy === 'function') destroy.call(client)
  } catch {
    // 已关闭 / 正在关闭时 destroy 可能抛 ClientClosedError；忽略
  }
}

/**
 * 有界关闭 Redis 客户端：
 * - 只有 `isReady === true` 时才 await `quit()`（且带超时）；
 * - 连接中 / 重连中（isOpen=true, isReady=false）或 quit 失败 / 超时 → 直接 destroy，
 *   避免停机等待重连或 QUIT 回复而永久挂起。
 */
async function closeRedisClient(client: RedisClientType | null | undefined): Promise<void> {
  if (client === null || client === undefined) return

  if (client.isOpen && client.isReady) {
    try {
      await withTimeout(client.quit(), REDIS_CLOSE_TIMEOUT_MS, 'Redis quit timeout')
    } catch {
      // 超时 / 连接已断：落到 destroy 兜底
    }
  }

  destroyClient(client)
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let releaseTimeout: (() => void) | undefined

  try {
    return await Promise.race([
      promise,
      new Promise<never>((resolve, reject) => {
        // 超时 Promise 输掉 race 时必须显式 settle：被 clearTimeout 的 pending Promise
        // 会一直挂到 GC（async_hooks 里永不 promiseResolve），既无意义又会被泄漏检测记账。
        releaseTimeout = () => resolve(undefined as never)
        timer = setTimeout(() => reject(new Error(message)), timeoutMs)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    releaseTimeout?.()
  }
}
