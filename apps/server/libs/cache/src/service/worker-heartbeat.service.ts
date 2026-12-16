import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { Injectable, Logger } from '@nestjs/common'
import { resolveAuthEventBusConfig } from '@walnut-server/observability'
import { getWalnutAdminCacheKey } from '../cache.service'
import { AppTechRedisService } from '../redis/redis.service'

/** 心跳键（带 APP_CACHE_PREFIX，避免共享逻辑库的多环境互踩；裸键只给清理指标历史兼容） */
export const WORKER_HEARTBEAT_KEY = 'AUTH:WORKER:HEARTBEAT'
export const WORKER_HEARTBEAT_INTERVAL_MS = 15_000
export const WORKER_HEARTBEAT_TTL_SECONDS = 45

/**
 * worker 存活心跳（R3-B3 / §7）：worker 没有 HTTP 监听，`docker compose` 只能看到容器
 * running；这里周期写一个带 TTL 的 Redis 键（instanceId / role / at），运维监控可按
 * 「键存在 / TTL 未耗尽」判断 worker 是否真的在跑。写入失败只 warn（Redis 抖动不应拖垮
 * cron），恢复后下一 tick 自动补写。
 */
@Injectable()
export class AppTechCacheWorkerHeartbeatService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AppTechCacheWorkerHeartbeatService.name)
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly redisService: AppTechRedisService) {}

  async onModuleInit(): Promise<void> {
    await this.beat()
    this.timer = setInterval(() => {
      void this.beat()
    }, WORKER_HEARTBEAT_INTERVAL_MS)
    this.timer.unref?.()
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    try {
      const client = this.redisService.getClient()
      if (client.isOpen) await client.del(getWalnutAdminCacheKey(WORKER_HEARTBEAT_KEY))
    } catch {
      // 优雅关闭删键失败无妨：TTL 会自然过期
    }
  }

  /** 写一次心跳；返回是否成功（测试 / 诊断用） */
  async beat(now: Date = new Date()): Promise<boolean> {
    try {
      const client = this.redisService.getClient()
      if (!client.isOpen || !client.isReady) return false
      const identity = resolveAuthEventBusConfig()
      const payload = JSON.stringify({
        instanceId: identity.instanceId,
        role: identity.role,
        at: now.toISOString(),
      })
      await client.set(getWalnutAdminCacheKey(WORKER_HEARTBEAT_KEY), payload, {
        EX: WORKER_HEARTBEAT_TTL_SECONDS,
      })
      return true
    } catch (error) {
      this.logger.warn(
        `[WorkerHeartbeat] failed to write heartbeat: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return false
    }
  }
}
