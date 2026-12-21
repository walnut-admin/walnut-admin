import type { ResponseSignRuntimePolicy } from './response-sign.policy'
/**
 * 响应签运行期策略只读快照服务（`auth.response-sign.runtime`，v3-only，无版本 / 模式开关）。
 *
 * - 拦截器解析响应签计划时查询（15s TTL → 稳态每 15s 至多一次 DB 读）；
 * - 内存 TTL 缓存 15s + 单飞（同一时刻最多一次 Policy Center 读取）；
 * - 读取异常 / `readFailed` / `source=read-failed|invalid` / 缺 item / 非法值 → baseline（可选扩展全关，
 *   会话 v3 共享白名单仍恒签）；
 * - 永不抛错、永不阻断响应；warn 只打一次（不落策略原值 / 密钥）。
 * - 不接 AUTH_POLICY_RUNTIME_KEYS preview 门面（安全族，恒 enforce，无 observe 语义）。
 */
import { Injectable, Logger, Optional } from '@nestjs/common'
import { PolicyCenterService } from '@walnut-server/auth'
import {
  normalizeResponseSignRuntimePolicy,
  RESPONSE_SIGN_RUNTIME_POLICY_BASELINE,
  RESPONSE_SIGN_RUNTIME_POLICY_KEY,
} from './response-sign.policy'

/** 策略变更传播上界（毫秒）：15s 内每请求一次内存读取；更新后 ≤15s 生效。 */
export const RESPONSE_SIGN_POLICY_TTL_MS = 15_000

@Injectable()
export class ResponseSignPolicyService {
  private readonly logger = new Logger(ResponseSignPolicyService.name)
  private cached: { value: ResponseSignRuntimePolicy; expiresAt: number } | null = null
  private inflight: Promise<ResponseSignRuntimePolicy> | null = null
  private warned = false

  constructor(@Optional() private readonly policyCenter?: PolicyCenterService) {}

  /** 当前策略快照（baseline = 可选扩展全关）；永不抛错。 */
  async getSnapshot(): Promise<ResponseSignRuntimePolicy> {
    const now = Date.now()
    if (this.cached !== null && now < this.cached.expiresAt) return this.cached.value
    if (this.inflight !== null) return this.inflight

    const promise = this.loadAndCache()
    this.inflight = promise
    try {
      return await promise
    } finally {
      if (this.inflight === promise) this.inflight = null
    }
  }

  /** 测试 / 运维显式失效（策略更新后无需等 TTL；本轮未接事件总线）。 */
  invalidate(): void {
    this.cached = null
  }

  private async loadAndCache(): Promise<ResponseSignRuntimePolicy> {
    let value = RESPONSE_SIGN_RUNTIME_POLICY_BASELINE
    if (this.policyCenter !== undefined) {
      try {
        const effective = await this.policyCenter.getEffective({
          key: RESPONSE_SIGN_RUNTIME_POLICY_KEY,
        })
        if (effective.readFailed !== true) {
          const item = effective.items.find(
            (entry) => entry.key === RESPONSE_SIGN_RUNTIME_POLICY_KEY,
          )
          if (
            item !== undefined &&
            item.readFailed !== true &&
            item.source !== 'read-failed' &&
            item.source !== 'invalid'
          ) {
            value = normalizeResponseSignRuntimePolicy(item.value)
          }
        }
      } catch (error) {
        this.warnOnce(error)
        value = RESPONSE_SIGN_RUNTIME_POLICY_BASELINE
      }
    }
    this.cached = { value, expiresAt: Date.now() + RESPONSE_SIGN_POLICY_TTL_MS }
    return value
  }

  private warnOnce(error: unknown): void {
    if (this.warned) return
    this.warned = true
    this.logger.warn(
      `Response sign policy read failed; falling back to baseline (optional extras off): ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
}
