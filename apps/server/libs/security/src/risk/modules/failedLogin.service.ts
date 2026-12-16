import type { IWalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import type { WalnutLockService } from '@walnut-server/lock'
import type {
  ISystemFailedLoginRiskPayload,
  IWalnutAdminSystemFailedLoginRiskCollector,
} from '@walnut-server/system'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import { SharedIpService } from '@walnut-server/ip'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { digestLogIdentifier } from '@walnut-server/utils'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import isNil from 'lodash/isNil.js'
import {
  calcScoreAndLevel,
  SecurityRiskConfigService,
  WalnutAdminConstRiskFactor,
  WalnutAdminConstRiskType,
} from '../risk.config.service'

/**
 * Failed login risk assessment service.
 * Tracks failed login attempts and triggers IP blacklisting when thresholds are exceeded.
 */
@Injectable()
export class SecurityRiskFailedLoginService implements IWalnutAdminSystemFailedLoginRiskCollector {
  private readonly logger = new Logger(SecurityRiskFailedLoginService.name)

  constructor(
    private readonly redisService: AppTechRedisService,
    private readonly configService: SecurityRiskConfigService,
    private readonly sharedIpService: SharedIpService,
    @Inject(WALNUT_ADMIN_LOCK) private readonly lockService: WalnutLockService,
  ) {}

  private get redis() {
    return this.redisService.getClient()
  }

  /**
   * 失败计数的 (device, identifier) 键。BE-17：键片段统一用标识**摘要**
   * （`digestLogIdentifier`），Redis 键也会进备份 / 慢日志 / 监控面板，不能落
   * 邮箱 / 手机号 / userName 原文。读写两侧共用本 builder，保持同键。
   */
  private getInfoKey(deviceId: string, identifier?: string) {
    const key = this.configService.redis.failedLoginInfo
    const subject =
      identifier === undefined || identifier === '' ? 'anonymous' : digestLogIdentifier(identifier)
    return `${key}:${subject}:${deviceId}`
  }

  /**
   * identifier 维度的失败计数键（**跨设备**）。
   * 键里只放标识摘要，不落邮箱/手机号原文 —— Redis key 也会被备份/监控面板展示。
   */
  private getIdentifierInfoKey(identifier: string) {
    return `${this.configService.redis.failedLoginInfo}:identifier:${digestLogIdentifier(identifier)}`
  }

  /** identifier + 来源 IP 的硬拒绝计数键（availability：一个 IP 的攻击不锁全账号） */
  private getIdentifierIpInfoKey(identifier: string, ip: string) {
    return `${this.getIdentifierInfoKey(identifier)}:ip:${ip}`
  }

  /** 某 identifier 已出现过的 IP 索引（成功登录/管理员重置时按需清全部 IP 锁） */
  private getIdentifierIpsKey(identifier: string) {
    return `${this.getIdentifierInfoKey(identifier)}:ips`
  }

  /**
   * Collect a failed login attempt and trigger IP blacklisting if threshold exceeded.
   * Uses the distributed lock port (WALNUT_ADMIN_LOCK) to prevent race conditions when
   * multiple failed logins occur simultaneously.
   */
  async collect(payload: ISystemFailedLoginRiskPayload): Promise<number> {
    const { identifier, loginType, deviceId, ip, reason, countTowardsIdentifierLock } = payload

    // BE-17：分布式锁键同样只带标识摘要（不落可还原的登录标识原文）
    const lockSubject =
      identifier === undefined || identifier === '' ? 'unknown' : digestLogIdentifier(identifier)
    const lockKey = `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:RISK:FAILED_LOGIN:${deviceId}:${lockSubject}`

    return this.lockService.runWithLock<number>(lockKey, 200, async () => {
      const { thresholds } = await this.configService.resolveThresholds()
      const infoKey = this.getInfoKey(deviceId, identifier)

      const count = await this.redis.hIncrBy(infoKey, 'count', 1)

      await this.redis.hSet(infoKey, {
        identifier: identifier ?? '',
        loginType: loginType ?? '',
        deviceId,
        ip,
        reason,
        lastFailedAt: AppDayjs().valueOf(),
      })
      await this.redis.expire(infoKey, this.configService.ttl.failedLogin)

      // identifier 是登录标识（邮箱/手机号/userName），日志只留摘要；IP/设备保留供排障
      this.logger.warn(
        `Failed login attempt [${count}/${thresholds.failedLogin.threshold}] - ` +
          `${loginType}: ${digestLogIdentifier(identifier ?? '')}, Device: ${deviceId}, IP: ${ip}, Reason: ${reason}`,
      )

      // OPAQUE 口令猜测按 identifier 锁定，deviceId 只是附加维度。**只有显式标记的
      // 凭据校验失败**才计入：匿名 login/start（handshake）、client-error 上报、
      // 参数/协议错误、限流本身都不应把受害者账号锁 15 分钟。
      if (
        countTowardsIdentifierLock === true &&
        loginType === WalnutAdminConstDecoratorLogAuthType.OPAQUE &&
        !isNil(identifier) &&
        identifier !== ''
      ) {
        await this.recordIdentifierFailure(identifier, ip)
      }

      if (count >= thresholds.failedLogin.threshold) {
        await this.sharedIpService.addToTemporaryBlacklist(
          ip,
          `Too many failed login attempts (${count} times)`,
        )

        this.logger.error(
          `?IP ${ip} has been temporarily banned for ${this.configService.ttl.ipTempBan}s ` +
            `due to ${count} failed login attempts`,
        )
      }

      return count
    })
  }

  async evaluateFailedLogin(
    deviceId: string,
    identifier?: string,
  ): Promise<IWalnutAdminRiskEvaluationResult<IWalnutAdminFailedLoginInfo>> {
    const failedLoginInfo = await this.getIWalnutAdminFailedLoginInfo(deviceId, identifier)

    let score = 0
    const factors: string[] = []

    if (failedLoginInfo && failedLoginInfo.count > 0) {
      score +=
        failedLoginInfo.count *
        this.configService.getWeight(WalnutAdminConstRiskFactor.FAILED_LOGINS)
      factors.push(WalnutAdminConstRiskFactor.FAILED_LOGINS)
    }

    const { riskLevel } = await this.configService.resolveThresholds()
    const { score: finalScore, level } = calcScoreAndLevel(score, riskLevel)

    return {
      type: WalnutAdminConstRiskType.FAILED_LOGIN,
      score: finalScore,
      level,
      factors,
      evaluatedAt: AppDayjs().valueOf(),
      details: failedLoginInfo,
    }
  }

  async getIWalnutAdminFailedLoginInfo(
    deviceId: string,
    identifier?: string,
  ): Promise<IWalnutAdminFailedLoginInfo | null> {
    const infoKey = this.getInfoKey(deviceId, identifier)
    const info = await this.redis.hGetAll(infoKey)

    if (isNil(info) || Object.keys(info).length === 0) {
      return null
    }

    return {
      identifier: info.identifier === '' ? undefined : info.identifier,
      loginType: (info.loginType as IWalnutAdminConstDecoratorLogAuthType) || undefined,
      deviceId: info.deviceId,
      ip: info.ip,
      count: Number.parseInt(info.count ?? '', 10) || 0,
      lastFailedAt: Number.parseInt(info.lastFailedAt ?? '', 10),
      reason: info.reason,
    }
  }

  async getFailedLoginAttempts(deviceId: string, identifier?: string): Promise<number> {
    const infoKey = this.getInfoKey(deviceId, identifier)
    const count = (await this.redis.hGet(infoKey, 'count')) as string
    return count ? Number.parseInt(count, 10) : 0
  }

  async clearFailedLoginAttempts(deviceId: string, identifier?: string): Promise<void> {
    const infoKey = this.getInfoKey(deviceId, identifier)
    await this.redis.del(infoKey)

    this.logger.log(
      `Cleared failed login attempts for identifier: ${digestLogIdentifier(identifier ?? '')}, device: ${deviceId}`,
    )
  }

  // ─── identifier 维度（跨设备） ────────────────────────────────────────────────

  private async recordIdentifierFailure(identifier: string, ip: string): Promise<number> {
    const ttl = this.configService.ttl.failedLogin
    const infoKey = this.getIdentifierInfoKey(identifier)

    // 全局 count 只用于告警 / CAP 观察；硬拒绝读 `identifier:ip` 键
    const count = await this.redis.hIncrBy(infoKey, 'count', 1)
    await this.redis.hSet(infoKey, {
      lastIp: ip,
      lastFailedAt: AppDayjs().valueOf(),
    })
    await this.redis.expire(infoKey, ttl)

    if (ip !== '') {
      const ipKey = this.getIdentifierIpInfoKey(identifier, ip)
      await this.redis.hIncrBy(ipKey, 'count', 1)
      await this.redis.hSet(ipKey, { lastFailedAt: AppDayjs().valueOf() })
      await this.redis.expire(ipKey, ttl)

      const ipsKey = this.getIdentifierIpsKey(identifier)
      await this.redis.sAdd(ipsKey, ip)
      await this.redis.expire(ipsKey, ttl)
    }

    return count
  }

  /**
   * OPAQUE login/finish 前置闸：**identifier + 来源 IP** 的失败次数达到阈值才 42901。
   * 全局 identifier count 只用于告警/CAP，不直接硬拒 —— 否则任意 IP 都能把账号锁 15 分钟。
   * 调用方在成功登录后必须 `clearIdentifierFailures(identifier, ip)`。
   */
  async assertIdentifierNotLocked(identifier: string, ip?: string): Promise<void> {
    if (identifier === '' || ip === undefined || ip === '') {
      return
    }

    const ipKey = this.getIdentifierIpInfoKey(identifier, ip)
    const count = Number.parseInt((await this.redis.hGet(ipKey, 'count')) ?? '', 10) || 0
    const { thresholds } = await this.configService.resolveThresholds()
    const threshold = thresholds.failedLogin.threshold

    if (count >= threshold) {
      this.logger.warn(
        `OPAQUE login locked by identifier+IP (${count}/${threshold}): ${digestLogIdentifier(identifier)}, IP: ${ip}`,
      )
      throw new WalnutAdminExceptionTooManyRequestsRateLimited({
        meta: { retryAfterSec: this.configService.ttl.failedLogin },
      })
    }
  }

  /**
   * 成功登录/口令重置后清计数。
   * 传 `ip`：只清该 IP 的硬拒绝计数 + 全局观察计数（其他 IP 的攻击锁不影响到本 IP）；
   * 不传 `ip`：清全局 + 该 identifier 出现过的全部 IP 锁（管理员改密/清密/重置场景）。
   */
  async clearIdentifierFailures(identifier: string, ip?: string): Promise<void> {
    if (identifier === '') {
      return
    }

    await this.redis.del(this.getIdentifierInfoKey(identifier))

    if (ip !== undefined && ip !== '') {
      await this.redis.del(this.getIdentifierIpInfoKey(identifier, ip))
      await this.redis.sRem(this.getIdentifierIpsKey(identifier), ip)
    } else {
      const ipsKey = this.getIdentifierIpsKey(identifier)
      const ips = await this.redis.sMembers(ipsKey)
      if (ips.length > 0) {
        await this.redis.del(ips.map((item) => this.getIdentifierIpInfoKey(identifier, item)))
      }
      await this.redis.del(ipsKey)
    }

    this.logger.log(
      `Cleared identifier failed login attempts: ${digestLogIdentifier(identifier)}${
        ip === undefined || ip === '' ? '' : `, IP: ${ip}`
      }`,
    )
  }
}
