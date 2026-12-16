import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import type { ISocket } from './socket'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { AuthSessionService } from '@walnut-server/auth'
import { AppTechCacheAuthzService } from '@walnut-server/cache'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import {
  AUTH_EVENT_BUS_DEFAULTS,
  AuthEventBusService,
  AuthMetricsService,
  normalizeSocketReconcileIntervalMs,
  resolveSocketReconcileConfig,
} from '@walnut-server/observability'
import { WalnutAdminConstAppSettingForceQuitStrategy } from '@walnut/contract/setting'
import { WalnutAdminSocketEvents } from './socket.const'
import { SocketService } from './socket.service'

/** 每批并发校验的连接数：避免逐连接串行把 60s 周期拖长 */
const RECONCILE_BATCH_SIZE = 50

/**
 * socket reconcile（R3-B1，api-only 兜底）。
 *
 * 总线 at-most-once；本服务按默认 60s 扫描本进程 namespace，用 `socket.data` 的
 * userId / deviceId / sid / av 与 Redis 权威状态比较：
 * - 会话键不存在 → `session_missing`；av 不等 → `av_stale`；
 * - 批量读失败 → `error` 且**不断开**（Redis 故障不能误杀全部连接；HTTP 已 fail-closed）。
 * 只在 api 装配（SocketModule）；总线重连后由 registerReconnectHandler 额外触发一次。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-r3-multi-instance-observability-plan.md
 */
@Injectable()
export class SocketReconcileService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SocketReconcileService.name)

  private timer: NodeJS.Timeout | null = null
  private unregisterReconnect: (() => void) | null = null
  private running = false

  constructor(
    private readonly socketService: SocketService,
    private readonly authSessionService: AuthSessionService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    @Optional() private readonly metrics?: AuthMetricsService,
    @Optional() private readonly eventBus?: AuthEventBusService,
    @Optional()
    @Inject(WALNUT_ADMIN_POLICY_RUNTIME)
    private readonly policyRuntime?: IPolicyRuntimeResolver,
  ) {}

  async onModuleInit(): Promise<void> {
    const intervalMs = await this.resolveIntervalMs()

    this.timer = setInterval(() => {
      void this.reconcileOnce()
    }, intervalMs)
    // 不让常驻定时器单独拖住进程退出（测试 / CLI 复用同一套装配）
    this.timer.unref?.()

    if (this.eventBus !== undefined) {
      this.unregisterReconnect = this.eventBus.registerReconnectHandler(async () =>
        this.reconcileOnce(),
      )
    }

    this.logger.log(`[SocketReconcile] started: interval=${intervalMs}ms`)
  }

  private async resolveIntervalMs(): Promise<number> {
    if (this.policyRuntime === undefined) {
      return resolveSocketReconcileConfig().intervalMs
    }
    const decision = await this.policyRuntime.resolveRuntimePolicy<{
      publishTimeoutMs: number
      socketReconcileIntervalMs: number
    }>('auth.event-bus.tunables', {
      baseline: {
        publishTimeoutMs: AUTH_EVENT_BUS_DEFAULTS.publishTimeoutMs,
        socketReconcileIntervalMs: AUTH_EVENT_BUS_DEFAULTS.socketReconcileIntervalMs,
      },
    })
    return normalizeSocketReconcileIntervalMs(decision.value.socketReconcileIntervalMs)
  }

  onModuleDestroy(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }

    this.unregisterReconnect?.()
    this.unregisterReconnect = null
  }

  /**
   * 扫描一次（public 供测试 / 重连回调直接调用）。并发保护：上一轮未结束时跳过本轮，
   * 不排队堆积。任何异常都只 warn，不抛出（cron 式 best-effort）。
   */
  async reconcileOnce(): Promise<void> {
    if (this.running) return
    this.running = true

    try {
      const namespace = this.socketService.socket

      if (namespace !== null) {
        const sockets = [...namespace.sockets.values()]

        for (let index = 0; index < sockets.length; index += RECONCILE_BATCH_SIZE) {
          const batch = sockets.slice(index, index + RECONCILE_BATCH_SIZE)
          await Promise.all(batch.map(async (socket) => this.reconcileSocket(socket)))
        }
      }

      this.metrics?.setSocketReconcileLastSuccess(Date.now() / 1000)
    } catch (error) {
      // 批处理本身已逐连接兜底；能到这里说明是扫描基础设施异常（namespace 迭代等）
      this.logger.warn(
        `[SocketReconcile] scan failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      this.running = false
    }
  }

  private async reconcileSocket(socket: ISocket): Promise<void> {
    const data = socket.data
    const userId = data?.userId

    if (userId === undefined || userId === '') {
      return
    }

    // 1. 会话键存在性（sid 缺失的旧连接没有可校验的会话键，跳过这一维）
    const sid = data.sid
    if (sid !== undefined && sid !== '') {
      const state = await this.authSessionService.getAuthSessionState(userId, data.deviceId, sid)

      if (state === 'error') {
        this.recordReason('error')
        return
      }

      if (state === 'missing') {
        this.recordReason('session_missing')
        this.disconnect(socket, userId)
        return
      }
    }

    // 2. 授权版本
    let currentVersion: number
    try {
      currentVersion = await this.cacheAuthzService.getVersion(userId)
    } catch {
      this.recordReason('error')
      return
    }

    if ((data.av ?? 0) !== currentVersion) {
      this.recordReason('av_stale')
      this.disconnect(socket, userId)
    }
  }

  private recordReason(reason: 'session_missing' | 'av_stale' | 'error'): void {
    this.metrics?.recordSocketReconcile(reason)
  }

  /** 与 kickUserSockets 同款：先尽力发 FORCE_QUIT，再硬断（断开才是生效的那一步） */
  private disconnect(socket: ISocket, userId: string): void {
    socket.emit(WalnutAdminSocketEvents.FORCE_QUIT, {
      strategy: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
    })
    socket.disconnect(true)

    // 只打范围与动作，不打 sid / deviceId（定位信息可由 [AuthEventBus] / 审计日志关联）
    this.logger.log(`[SocketReconcile] closed stale socket: userId=${userId}`)
  }
}
