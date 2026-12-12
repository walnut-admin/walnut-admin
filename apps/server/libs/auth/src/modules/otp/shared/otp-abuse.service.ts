import type { IWalnutAdminRealm } from '@walnut/contract'
import type { IOtpType } from '../const/otp.const'
import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { AppTechCacheService, getWalnutAdminCacheKey } from '@walnut-server/cache'
import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminConstAppCacheType } from '@walnut/contract'
import { OtpSettingService } from '../otp.setting.service'

/**
 * OTP 防滥用 / 成本控制（计划 §7）：冷却（60s）+ 标识小时 / 天 + IP + 设备 +
 * 全站通道日预算 + 验证端每标识失败锁。只复用 Redis 缓存层（`SET NX EX` /
 * `INCR`+`EXPIRE` 的原子实现），不新建存储、不做 `GET → +1 → SET`。
 * admin realm 不新增限制（保持既有 OtpThrottleGuard 行为）。
 * 所有键用标识**摘要**，错误 meta 只回 `{ dimension, retryAfterSec }`。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md
 */

/** 受控限流维度（42901 的 `meta.dimension`，也是告警日志标签） */
export type WalnutAdminOtpAbuseDimension =
  | 'cooldown'
  | 'identifier-hour'
  | 'identifier-day'
  | 'ip'
  | 'device'
  | 'daily-budget'
  | 'verify-fail-lock'

export interface IWalnutAdminOtpAbuseLimits {
  cooldownSeconds: number
  identifierHourLimit: number
  identifierDayLimit: number
  ipLimit: number
  ipWindowSeconds: number
  deviceLimit: number
  deviceWindowSeconds: number
  verifyFailureLimit: number
  verifyFailureWindowSeconds: number
}

/** 计划 §7 的默认档位（集中一处，便于运营口径调整时只改这里） */
export const WALNUT_ADMIN_OTP_ABUSE_LIMITS: IWalnutAdminOtpAbuseLimits = {
  cooldownSeconds: 60,
  identifierHourLimit: 5,
  identifierDayLimit: 10,
  ipLimit: 20,
  ipWindowSeconds: 600,
  deviceLimit: 10,
  deviceWindowSeconds: 600,
  verifyFailureLimit: 10,
  verifyFailureWindowSeconds: 3600,
}

export interface IWalnutAdminOtpAbuseSendInput {
  type: IOtpType
  /** 规范化后的标识（只用来算摘要） */
  canonicalIdentifier: string
  realm: IWalnutAdminRealm
  ip?: string
  deviceId?: string
}

export interface IWalnutAdminOtpAbuseVerifyInput {
  type: IOtpType
  canonicalIdentifier: string
  realm: IWalnutAdminRealm
}

const DAY_SECONDS = 86_400
const BUDGET_TTL_SECONDS = 2 * DAY_SECONDS

function digestOf(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16)
}

@Injectable()
export class OtpAbuseService {
  private readonly logger = new Logger(OtpAbuseService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    private readonly settingService: OtpSettingService,
  ) {}

  /**
   * 发送端多维限流。app realm 才执行冷却 / 标识 / IP / 设备；admin 保持既有
   * `OtpThrottleGuard` 行为（零回归）。静默 no-op 也必须先过这里（计划 §7.1）。
   */
  async assertSendAllowed(input: IWalnutAdminOtpAbuseSendInput): Promise<void> {
    if (input.realm !== 'app') {
      return
    }

    const digest = digestOf(input.canonicalIdentifier)
    const { type } = input
    const limits = WALNUT_ADMIN_OTP_ABUSE_LIMITS

    // 1) 60s 冷却：SET NX EX 单命令（并发下不会双发）
    const cooled = await this.cacheService.setIfAbsent(`AUTH:OTP:COOLDOWN:${type}:${digest}`, 1, {
      ttl: limits.cooldownSeconds,
      t: WalnutAdminConstAppCacheType.AUTH,
    })

    if (!cooled) {
      this.reject('cooldown', limits.cooldownSeconds, type)
    }

    // 2) 标识小时 / 天（与 IP 解耦，防换 IP 轰炸同一标识）
    await this.assertIncrLimit(
      `AUTH:OTP:SEND:ID:${type}:${digest}`,
      limits.identifierHourLimit,
      3_600,
      'identifier-hour',
      type,
    )
    await this.assertIncrLimit(
      `AUTH:OTP:SEND:IDD:${type}:${digest}`,
      limits.identifierDayLimit,
      DAY_SECONDS,
      'identifier-day',
      type,
    )

    // 3) IP 全局（防单 IP 换标识轰炸）
    if (input.ip !== undefined && input.ip !== '') {
      await this.assertIncrLimit(
        `AUTH:OTP:SEND:IP:${type}:${digestOf(input.ip)}`,
        limits.ipLimit,
        limits.ipWindowSeconds,
        'ip',
        type,
      )
    }

    // 4) 设备（deviceId 服务端签发；缺失时跳过）
    if (input.deviceId !== undefined && input.deviceId !== '') {
      await this.assertIncrLimit(
        `AUTH:OTP:SEND:DEV:${type}:${digestOf(input.deviceId)}`,
        limits.deviceLimit,
        limits.deviceWindowSeconds,
        'device',
        type,
      )
    }
  }

  /**
   * 通道日预算（全站，`dailyLimit=0` 不限）：80% 只 warn、超限 42901 + error。
   */
  async consumeDailyBudget(type: IOtpType): Promise<void> {
    const limit = await this.settingService.getDailyLimit(type)

    if (!Number.isFinite(limit) || limit <= 0) {
      return
    }

    const day = new Date().toISOString().slice(0, 10)
    const count = await this.cacheService.incr(`AUTH:OTP:BUDGET:${type}:${day}`, BUDGET_TTL_SECONDS)

    if (count > limit) {
      this.logger.error(
        `[OtpBudget] channel=${type} count=${count} limit=${limit} — daily budget exhausted, rejecting`,
      )
      throw new WalnutAdminExceptionTooManyRequestsRateLimited({
        meta: { dimension: 'daily-budget', retryAfterSec: this.secondsUntilUtcMidnight(), type },
      })
    }

    const warnAt = Math.ceil(limit * 0.8)

    if (count === warnAt) {
      this.logger.warn(
        `[OtpBudget] channel=${type} count=${count} limit=${limit} — 80% of daily budget reached`,
      )
    }
  }

  /** 验证端：app realm 每标识小时级失败锁（重发 → 再猜也绕不过） */
  async assertVerifyAllowed(input: IWalnutAdminOtpAbuseVerifyInput): Promise<void> {
    if (input.realm !== 'app') {
      return
    }

    const digest = digestOf(input.canonicalIdentifier)
    const key = `AUTH:OTP:VERIFY_FAIL:${input.type}:${digest}`
    const failures = await this.cacheService.getNumber(key)

    if (failures >= WALNUT_ADMIN_OTP_ABUSE_LIMITS.verifyFailureLimit) {
      this.logger.warn(
        `[OtpVerifyLock] channel=${input.type} failures=${failures} — identifier locked for an hour`,
      )
      throw new WalnutAdminExceptionTooManyRequestsRateLimited({
        meta: {
          dimension: 'verify-fail-lock',
          retryAfterSec: await this.retryAfterOf(
            key,
            WALNUT_ADMIN_OTP_ABUSE_LIMITS.verifyFailureWindowSeconds,
          ),
        },
      })
    }
  }

  /** 验证失败计数（app realm；达到上限后由 assertVerifyAllowed 拒绝） */
  async recordVerifyFailure(input: IWalnutAdminOtpAbuseVerifyInput): Promise<void> {
    if (input.realm !== 'app') {
      return
    }

    const digest = digestOf(input.canonicalIdentifier)
    await this.cacheService.incr(
      `AUTH:OTP:VERIFY_FAIL:${input.type}:${digest}`,
      WALNUT_ADMIN_OTP_ABUSE_LIMITS.verifyFailureWindowSeconds,
    )
  }

  /** 验证成功：清掉该标识的失败锁 */
  async clearVerifyFailures(input: IWalnutAdminOtpAbuseVerifyInput): Promise<void> {
    if (input.realm !== 'app') {
      return
    }

    const digest = digestOf(input.canonicalIdentifier)
    await this.cacheService.del(`AUTH:OTP:VERIFY_FAIL:${input.type}:${digest}`)
  }

  private async assertIncrLimit(
    key: string,
    limit: number,
    ttlSeconds: number,
    dimension: WalnutAdminOtpAbuseDimension,
    type: IOtpType,
  ): Promise<void> {
    if (!Number.isFinite(limit) || limit <= 0) {
      return
    }

    const count = await this.cacheService.incr(key, ttlSeconds)

    if (count > limit) {
      this.reject(dimension, await this.retryAfterOf(key, ttlSeconds), type)
    }
  }

  private reject(
    dimension: WalnutAdminOtpAbuseDimension,
    retryAfterSec: number,
    type: IOtpType,
  ): never {
    // 日志只含通道 + 维度 + 秒数（无标识 / 无 IP 原文）
    this.logger.warn(
      `[OtpAbuse] dimension=${dimension} channel=${type} retryAfterSec=${retryAfterSec}`,
    )
    throw new WalnutAdminExceptionTooManyRequestsRateLimited({
      meta: { dimension, retryAfterSec, type },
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

  private secondsUntilUtcMidnight(): number {
    const now = Date.now()
    const next = new Date(now)
    next.setUTCHours(24, 0, 0, 0)
    return Math.max(1, Math.ceil((next.getTime() - now) / 1000))
  }
}
