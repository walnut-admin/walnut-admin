import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import type { IPolicyRuntimeResolution } from '@walnut-server/const/app/policy-runtime'
import { Injectable, Optional } from '@nestjs/common'
import { OnEvent } from '@nestjs/event-emitter'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { AuthEventBusService } from '@walnut-server/observability'

/**
 * 运行期策略解析的短 TTL 缓存（2s）：风险判定每请求读取时避免把
 * `getEffective` 的全量 listPolicyValues 放大成 N 次 DB 查询。
 *
 * 多实例一致性：
 * - 本进程策略写入后本地立即失效（PolicyCenterService 注入同一实例）；
 * - 其他实例经事件总线 `auth.policy.changed` 失效，断线重连回调清空全部；
 * - 2s TTL 是事件丢失 / 总线关闭时的兜底窗口（有界，不会长期陈旧）。
 * 缓存实例按 Nest app 实例化（不再模块级共享），保证多实例测试与进程语义一致。
 */
export const POLICY_RUNTIME_CACHE_TTL_MS = 2_000

interface ICacheEntry {
  at: number
  resolution: IPolicyRuntimeResolution
}

@Injectable()
export class PolicyCenterRuntimeCache implements OnModuleInit, OnModuleDestroy {
  private readonly cache = new Map<string, ICacheEntry>()
  private unregisterReconnect: (() => void) | null = null

  constructor(@Optional() private readonly eventBus?: AuthEventBusService) {}

  onModuleInit(): void {
    this.unregisterReconnect =
      this.eventBus?.registerReconnectHandler(() => {
        this.clear()
      }) ?? null
  }

  onModuleDestroy(): void {
    this.unregisterReconnect?.()
    this.unregisterReconnect = null
  }

  read(key: string, now = Date.now()): IPolicyRuntimeResolution | undefined {
    const entry = this.cache.get(key)
    if (entry === undefined) return undefined
    if (now - entry.at > POLICY_RUNTIME_CACHE_TTL_MS) {
      this.cache.delete(key)
      return undefined
    }
    return entry.resolution
  }

  write(key: string, resolution: IPolicyRuntimeResolution, now = Date.now()): void {
    this.cache.set(key, { at: now, resolution })
  }

  invalidate(key?: string): void {
    if (key === undefined) {
      this.cache.clear()
      return
    }
    this.cache.delete(key)
  }

  /** 测试 / 重连 / 总线关闭兜底用 */
  clear(): void {
    this.cache.clear()
  }

  /** 跨实例策略变更：清本进程运行期缓存（载荷 key 缺省 = 整表失效） */
  @OnEvent(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED)
  handlePolicyChanged(payload?: { key?: unknown }): void {
    const key =
      typeof payload?.key === 'string' && payload.key.trim() !== '' ? payload.key : undefined
    this.invalidate(key)
  }
}
