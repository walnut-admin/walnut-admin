import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { Injectable, Logger } from '@nestjs/common'
import { resolveAuthEventBusConfig } from '@walnut-server/observability'
import { getWalnutAdminCacheKey } from '../cache.service'
import { AppTechRedisService } from '../redis/redis.service'

/**
 * 心跳键前缀（带 APP_CACHE_PREFIX，避免共享逻辑库的多环境互踩）。
 * 实际键为 `${prefix}_AUTH:WORKER:HEARTBEAT:<instanceId>` —— **每实例独立键**：
 * 多 worker 不会互相覆盖时间戳，关闭时也只删除自己的键（不再误删仍在跑的实例心跳）。
 */
export const WORKER_HEARTBEAT_KEY = 'AUTH:WORKER:HEARTBEAT'
export const WORKER_HEARTBEAT_INTERVAL_MS = 15_000
export const WORKER_HEARTBEAT_TTL_SECONDS = 45

/** 某实例的心跳键（完整键，含缓存前缀） */
export function workerHeartbeatKeyFor(instanceId: string): string {
  const normalized = typeof instanceId === 'string' ? instanceId.trim() : ''
  return getWalnutAdminCacheKey(
    `${WORKER_HEARTBEAT_KEY}:${normalized === '' ? 'unknown' : normalized}`,
  )
}

/** 供 api scrape 时扫描全部 worker 心跳键的 glob 模式 */
export function workerHeartbeatKeyPattern(): string {
  return getWalnutAdminCacheKey(`${WORKER_HEARTBEAT_KEY}:*`)
}

/**
 * worker 存活心跳（R3-B3 / §7）：worker 没有 HTTP 监听，`docker compose` 只能看到容器
 * running；这里周期写一个带 TTL 的 Redis 键（instanceId / role / at），api 在
 * `/internal/metrics` scrape 时扫描这些键导出为
 * `walnut_auth_worker_heartbeat_timestamp_seconds`（Prometheus 告警见 deploy/monitoring/alerts.yml）。
 * 写入失败只 warn（Redis 抖动不应拖垮 cron），恢复后下一 tick 自动补写。
 */
@Injectable()
export class AppTechCacheWorkerHeartbeatService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AppTechCacheWorkerHeartbeatService.name)
  private timer: NodeJS.Timeout | null = null
  private readonly instanceId: string
  private readonly role: string
  private readonly ownKey: string

  constructor(private readonly redisService: AppTechRedisService) {
    const identity = resolveAuthEventBusConfig()
    this.instanceId = identity.instanceId
    this.role = identity.role
    this.ownKey = workerHeartbeatKeyFor(this.instanceId)
  }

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
      // 只删自己的实例键（多实例下绝不误删其他 worker 的心跳）
      if (client.isOpen) await client.del(this.ownKey)
    } catch {
      // 优雅关闭删键失败无妨：TTL 会自然过期
    }
  }

  /** 写一次心跳；返回是否成功（测试 / 诊断用） */
  async beat(now: Date = new Date()): Promise<boolean> {
    try {
      const client = this.redisService.getClient()
      if (!client.isOpen || !client.isReady) return false
      const payload = JSON.stringify({
        instanceId: this.instanceId,
        role: this.role,
        at: now.toISOString(),
      })
      await client.set(this.ownKey, payload, {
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
