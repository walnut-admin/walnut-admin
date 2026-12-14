import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { AppTechCacheService, getWalnutAdminCacheKey } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'

/**
 * Login intent 跨实例限流（计划 §2.8 / Q3）。
 *
 * 只复用现有 `AppTechCacheService` 的 `INCR` + `EXPIRE`（同一 Lua）与 `TTL` 只读：
 * 不新建存储、不做进程内计数（多副本会按副本数放大）、不做 `GET → +1 → SET`。
 * 键族 `AUTH:INTENT:RATE:<scope>:<sha256(原值)>`：**键里只有摘要**；首次写入设窗口
 * TTL、不滑动。超限统一 42901，`meta` 只回 `{ dimension, action, retryAfterSec }`，
 * 日志只打维度 / 动作 / 秒数。
 */

/** 端点动作（受控值；与指标 `action` 标签同一词表） */
export const LoginIntentRateAction = {
  CREATE: 'create',
  STATUS: 'status',
  SCAN: 'scan',
  CONFIRM: 'confirm',
  EXCHANGE: 'exchange',
} as const

export type ILoginIntentRateAction =
  (typeof LoginIntentRateAction)[keyof typeof LoginIntentRateAction]

/** 计数维度（受控值；也是 42901 的 `meta.dimension` 与告警日志标签） */
export const LoginIntentRateDimension = {
  CREATE_DEVICE: 'create:device',
  CREATE_IP: 'create:ip',
  STATUS_DEVICE: 'status:device',
  STATUS_TICKET: 'status:ticket',
  SCAN_USER: 'scan:user',
  SCAN_DEVICE: 'scan:device',
  CONFIRM_USER: 'confirm:user',
  CONFIRM_DEVICE: 'confirm:device',
  EXCHANGE_DEVICE: 'exchange:device',
  EXCHANGE_TICKET: 'exchange:ticket',
} as const

export type ILoginIntentRateDimension =
  (typeof LoginIntentRateDimension)[keyof typeof LoginIntentRateDimension]

export interface ILoginIntentRateLimit {
  /** 窗口内允许的请求数（第 limit+1 次拒绝） */
  limit: number
  /** 窗口长度 / 计数键 TTL（秒） */
  windowSec: number
}

/**
 * 窗口与阈值（计划 §2.8 的建议档位集中一处；改运营口径只改这里）。
 * `create` 的同设备「只允许 1 个活跃票」由 Q0 的幂等 / replace 语义负责，不在本服务。
 */
export const LOGIN_INTENT_RATE_LIMITS: Readonly<
  Record<ILoginIntentRateDimension, ILoginIntentRateLimit>
> = {
  [LoginIntentRateDimension.CREATE_DEVICE]: { limit: 5, windowSec: 60 },
  [LoginIntentRateDimension.CREATE_IP]: { limit: 20, windowSec: 60 },
  [LoginIntentRateDimension.STATUS_DEVICE]: { limit: 40, windowSec: 60 },
  [LoginIntentRateDimension.STATUS_TICKET]: { limit: 40, windowSec: 60 },
  [LoginIntentRateDimension.SCAN_USER]: { limit: 10, windowSec: 60 },
  [LoginIntentRateDimension.SCAN_DEVICE]: { limit: 10, windowSec: 60 },
  [LoginIntentRateDimension.CONFIRM_USER]: { limit: 10, windowSec: 60 },
  [LoginIntentRateDimension.CONFIRM_DEVICE]: { limit: 10, windowSec: 60 },
  [LoginIntentRateDimension.EXCHANGE_DEVICE]: { limit: 10, windowSec: 60 },
  [LoginIntentRateDimension.EXCHANGE_TICKET]: { limit: 10, windowSec: 60 },
}

/** 键里的摘要长度（32 hex = 128 bit；碰撞面远小于按设备 / 票据枚举的收益） */
const RATE_DIGEST_LENGTH = 32

function digestOf(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, RATE_DIGEST_LENGTH)
}

@Injectable()
export class LoginIntentRateService {
  private readonly logger = new Logger(LoginIntentRateService.name)

  constructor(private readonly cacheService: AppTechCacheService) {}

  /** 创建票：deviceId + IP 摘要（IP 由 controller 先算 sha256，服务内再摘要一次仍只落摘要） */
  async assertCreate(input: {
    deviceId: string
    /** controller 的 `web.ipHash`（sha256(IP)）；缺失时跳过 IP 维度 */
    ipDigest?: string | null
  }): Promise<void> {
    await this.assert(
      LoginIntentRateDimension.CREATE_DEVICE,
      input.deviceId,
      LoginIntentRateAction.CREATE,
    )

    if (typeof input.ipDigest === 'string' && input.ipDigest !== '') {
      await this.assert(
        LoginIntentRateDimension.CREATE_IP,
        input.ipDigest,
        LoginIntentRateAction.CREATE,
      )
    }
  }

  /** status 轮询：deviceId + ticket（两个维度都只落摘要） */
  async assertStatus(input: { deviceId: string; ticket: string }): Promise<void> {
    await this.assert(
      LoginIntentRateDimension.STATUS_DEVICE,
      input.deviceId,
      LoginIntentRateAction.STATUS,
    )
    await this.assert(
      LoginIntentRateDimension.STATUS_TICKET,
      input.ticket,
      LoginIntentRateAction.STATUS,
    )
  }

  /** scan / attach：userId + deviceId */
  async assertScan(input: { userId: string; deviceId: string }): Promise<void> {
    await this.assert(LoginIntentRateDimension.SCAN_USER, input.userId, LoginIntentRateAction.SCAN)
    await this.assert(
      LoginIntentRateDimension.SCAN_DEVICE,
      input.deviceId,
      LoginIntentRateAction.SCAN,
    )
  }

  /** confirm / approve / deny：userId + deviceId */
  async assertConfirm(input: { userId: string; deviceId: string }): Promise<void> {
    await this.assert(
      LoginIntentRateDimension.CONFIRM_USER,
      input.userId,
      LoginIntentRateAction.CONFIRM,
    )
    await this.assert(
      LoginIntentRateDimension.CONFIRM_DEVICE,
      input.deviceId,
      LoginIntentRateAction.CONFIRM,
    )
  }

  /** exchange / claim 发起端：deviceId + ticket */
  async assertExchange(input: { deviceId: string; ticket: string }): Promise<void> {
    await this.assert(
      LoginIntentRateDimension.EXCHANGE_DEVICE,
      input.deviceId,
      LoginIntentRateAction.EXCHANGE,
    )
    await this.assert(
      LoginIntentRateDimension.EXCHANGE_TICKET,
      input.ticket,
      LoginIntentRateAction.EXCHANGE,
    )
  }

  /** 计数键（逻辑键；`AppTechCacheService` 拼 `WALNUT_CACHE_` 前缀） */
  rateKey(dimension: ILoginIntentRateDimension, value: string): string {
    return `${WalnutAdminConstAppCacheKeys.AUTH_INTENT_RATE}:${dimension}:${digestOf(value)}`
  }

  private async assert(
    dimension: ILoginIntentRateDimension,
    value: string,
    action: ILoginIntentRateAction,
  ): Promise<void> {
    if (typeof value !== 'string' || value === '') {
      return
    }

    const limit = LOGIN_INTENT_RATE_LIMITS[dimension]
    const key = this.rateKey(dimension, value)
    const count = await this.cacheService.incr(key, limit.windowSec)

    if (count <= limit.limit) {
      return
    }

    const retryAfterSec = await this.retryAfterOf(key, limit.windowSec)

    // 日志只含动作 / 维度 / 秒数：没有 deviceId / ticket / IP / userId 原文。
    this.logger.warn(
      `[LoginIntentRate] action=${action} dimension=${dimension} retryAfterSec=${retryAfterSec}`,
    )

    throw new WalnutAdminExceptionTooManyRequestsRateLimited({
      meta: { dimension, action, retryAfterSec },
    })
  }

  private async retryAfterOf(key: string, fallback: number): Promise<number> {
    try {
      const ttl = await this.cacheService.redis.ttl(getWalnutAdminCacheKey(key))
      return ttl > 0 ? ttl : fallback
    } catch {
      return fallback
    }
  }
}
