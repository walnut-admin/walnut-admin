import type { IWalnutAdminOAuthSseReadyEvent } from '@walnut-server/const/app/event'
import type { IWalnutAdminSseClientData } from '@walnut/contract/sse'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { OnEvent } from '@nestjs/event-emitter'
import { AppTechCacheService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheType } from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { AuthEventBusService } from '@walnut-server/observability'
import { AppTechSseService, hashSseClientId } from '@walnut-server/sse'

/** 结果键前缀（裸键经 cache service 自动加 `WALNUT_CACHE_` 前缀） */
export const OAUTH_SSE_RESULT_KEY_PREFIX = 'AUTH:OAUTH:SSE:'

/** 结果键 TTL：30s 内无人取走即自然过期（记录 delivered=false 指标/日志） */
export const OAUTH_SSE_RESULT_TTL_SECONDS = 30

/**
 * OAuth 登录结果的跨实例 SSE 投递（R3-B1）。
 *
 * 回调实例把载荷写入 `AUTH:OAUTH:SSE:<sha256(clientId) 前 32 hex>`（TTL 30s），
 * 再广播只含 channelHash 的 `auth.oauth.sse.ready`；各实例 GETDEL 取载荷并按 hash
 * 匹配本地频道。控制器在 emit 前已本地投递一次，本地订阅跳过自身消息不会双投。
 * 安全边界：总线上没有 AT / sessionKey；载荷 30s 自然过期。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-r3-multi-instance-observability-plan.md
 */
@Injectable()
export class OAuthSseBridgeService {
  private readonly logger = new Logger(OAuthSseBridgeService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    private readonly sseService: AppTechSseService,
    @Optional() private readonly eventBus?: AuthEventBusService,
  ) {}

  /**
   * 写入结果键并广播 `channelHash`。返回是否成功写入（写失败时调用方已经做过
   * 本地投递，跨实例面降级为「下一次 OAuth 重试」）。
   */
  async publishResult(sseClientId: string, payload: IWalnutAdminSseClientData): Promise<boolean> {
    const channelHash = hashSseClientId(sseClientId)

    try {
      await this.cacheService.set(`${OAUTH_SSE_RESULT_KEY_PREFIX}${channelHash}`, payload, {
        t: WalnutAdminConstAppCacheType.AUTH,
        ttl: OAUTH_SSE_RESULT_TTL_SECONDS,
      })
    } catch (error) {
      // 不打印载荷（含 accessToken / sessionKey）
      this.logger.warn(
        `[OAuthSseBridge] failed to persist result for cross-instance delivery: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return false
    }

    // 注意：这里是 publishToPeers 而不是 emit —— 控制器已完成本地投递，若再本地 emit
    // 本实例的监听器会先 GETDEL 掉结果键，导致远端实例拿到空值（双投/丢投）。
    this.eventBus?.publishToPeers('auth.oauth.sse.ready', { channelHash })
    return true
  }

  /**
   * 总线事件：只有本实例持有该频道时才 GETDEL + 本地投递。
   * 每个 api / worker 都会收到事件；非持有者先消费一次性键会让真正的 SSE 实例拿不到载荷。
   */
  @OnEvent(WalnutAdminConstAppEvent.AUTH_OAUTH_SSE_READY)
  async handleSseReady(payload: IWalnutAdminOAuthSseReadyEvent): Promise<void> {
    if (typeof payload?.channelHash !== 'string' || payload.channelHash === '') {
      return
    }

    // 没连接就不碰结果键：把一次性载荷留给真正持有频道的实例。
    if (!this.sseService.hasClientByHash(payload.channelHash)) {
      return
    }

    try {
      const stored = await this.cacheService.take<IWalnutAdminSseClientData>(
        `${OAUTH_SSE_RESULT_KEY_PREFIX}${payload.channelHash}`,
      )

      if (stored === null) {
        return
      }

      const delivered = this.sseService.sendToClientByHash(payload.channelHash, stored)

      if (!delivered) {
        // hasClientByHash 与 GETDEL 之间连接被关：载荷只能丢弃（30s 键已消费）。
        this.logger.debug(
          `[OAuthSseBridge] local channel vanished before delivery: hash=${payload.channelHash}`,
        )
      }
    } catch (error) {
      this.logger.warn(
        `[OAuthSseBridge] failed to deliver result: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }
}
