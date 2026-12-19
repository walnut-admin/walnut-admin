import type { WalnutLockService } from '@walnut-server/lock'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { SharedIpService } from '@walnut-server/ip'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { SysDeviceRepositoryService } from '@walnut-server/system'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import {
  calcScoreAndLevel,
  SecurityRiskConfigService,
  WalnutAdminConstRiskFactor,
  WalnutAdminConstRiskLevel,
  WalnutAdminConstRiskType,
} from '../risk.config.service'

/**
 * 设备风险评估锁的兜底 TTL（毫秒）。
 *
 * 旧值 200ms 比冷设备首次评估（DB 读设备 + 逐 IP 黑名单查询 + 策略读取 + 写缓存）还短，
 * 锁在临界区结束前就自然过期，unlock.lua 返回 0 → `MurLockException` → RiskGuard fail-closed
 * 40667（F2）。现由 `autoExtend` 在持有期间续期，5s 只是「持有者崩溃 / 事件循环卡死」时的兜底；
 * 同步加长也让 watchdog 间隔（releaseTime / 3）落在 ~1.67s，而不是 200ms 时代的 66ms。
 */
export const DEVICE_RISK_LOCK_RELEASE_MS = 5_000

@Injectable()
export class SecurityRiskDeviceService {
  private readonly logger = new Logger(SecurityRiskDeviceService.name)

  constructor(
    private readonly redisService: AppTechRedisService,
    private readonly configService: SecurityRiskConfigService,
    private readonly deviceRepoService: SysDeviceRepositoryService,
    @Inject(WALNUT_ADMIN_LOCK) private readonly lockService: WalnutLockService,
    private readonly sharedIpService: SharedIpService,
  ) {}

  private get redis() {
    return this.redisService.getClient()
  }

  private getInfoKey(deviceId: string) {
    const key = this.configService.redis.deviceInfo
    return `${key}:${deviceId}`
  }

  async evaluateDevice(
    deviceId: string,
  ): Promise<IWalnutAdminRiskEvaluationResult<IWalnutAdminDeviceRiskInfo>> {
    const infoKey = this.getInfoKey(deviceId)
    const cached = (await this.redis.get(infoKey)) as string

    let deviceInfo: IWalnutAdminDeviceRiskInfo | null

    if (cached) {
      try {
        deviceInfo = JSON.parse(cached) as IWalnutAdminDeviceRiskInfo
      } catch {
        this.logger.warn(`Failed to parse cached device info for ${deviceId}`)
        deviceInfo = await this.evaluateDeviceWithLock(deviceId)
      }
    } else {
      deviceInfo = await this.evaluateDeviceWithLock(deviceId)
    }

    if (deviceInfo === null) {
      return {
        type: WalnutAdminConstRiskType.DEVICE,
        score: 0,
        level: WalnutAdminConstRiskLevel.LOW,
        factors: [],
        evaluatedAt: AppDayjs().unix(),
        details: null,
      }
    }

    return {
      type: WalnutAdminConstRiskType.DEVICE,
      score: deviceInfo.score,
      level: deviceInfo.level,
      factors: deviceInfo.factors,
      evaluatedAt: deviceInfo.evaluatedAt,
      details: deviceInfo,
    }
  }

  private async evaluateDeviceWithLock(deviceId: string) {
    const lockKey = `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:RISK:DEVICE:${deviceId}`

    return this.lockService.runWithLock<IWalnutAdminDeviceRiskInfo | null>(
      lockKey,
      DEVICE_RISK_LOCK_RELEASE_MS,
      async () => {
        const infoKey = this.getInfoKey(deviceId)
        const doubleCheck = (await this.redis.get(infoKey)) as string

        if (doubleCheck) {
          try {
            return JSON.parse(doubleCheck) as IWalnutAdminDeviceRiskInfo
          } catch {}
        }

        return this.performDeviceEvaluation(deviceId)
      },
    )
  }

  private async performDeviceEvaluation(deviceId: string) {
    const { thresholds, riskLevel } = await this.configService.resolveThresholds()
    let score = 0
    const factors: string[] = []

    const device = await this.deviceRepoService.findDeviceByDeviceId(deviceId)
    if (!device) {
      return null
    }

    const daysSinceCreated = this.deviceRepoService.getDeviceCreatedDays(device.createdAt)

    if (daysSinceCreated < thresholds.device.newDeviceDays) {
      score += this.configService.getWeight(WalnutAdminConstRiskFactor.DEVICE_NEW)
      factors.push(WalnutAdminConstRiskFactor.DEVICE_NEW)
    } else if (daysSinceCreated < thresholds.device.recentDeviceDays) {
      score += this.configService.getWeight(WalnutAdminConstRiskFactor.DEVICE_RECENT)
      factors.push(WalnutAdminConstRiskFactor.DEVICE_RECENT)
    }

    if (device.ipHistory.length && device.ipHistory.length > 0) {
      const latestIp = device.ipHistory.at(-1) ?? ''
      const isBlacklisted = await this.sharedIpService.isIpBlacklisted(latestIp)
      if (isBlacklisted) {
        score += this.configService.getWeight(
          WalnutAdminConstRiskFactor.DEVICE_CURRENT_IP_BLACKLISTED,
        )
        factors.push(WalnutAdminConstRiskFactor.DEVICE_CURRENT_IP_BLACKLISTED)
      }

      const hasHistoryBlacklisted = await Promise.all(
        device.ipHistory.map(async (ip) => this.sharedIpService.isIpBlacklisted(ip)),
      )
      if (hasHistoryBlacklisted.some(Boolean)) {
        score += this.configService.getWeight(
          WalnutAdminConstRiskFactor.DEVICE_HISTORY_IP_BLACKLISTED,
        )
        factors.push(WalnutAdminConstRiskFactor.DEVICE_HISTORY_IP_BLACKLISTED)
      }
    }

    if (device.banned) {
      score = this.configService.getWeight(WalnutAdminConstRiskFactor.DEVICE_BANNED)
      factors.push(WalnutAdminConstRiskFactor.DEVICE_BANNED)
    }

    if (device.locked) {
      score += this.configService.getWeight(WalnutAdminConstRiskFactor.DEVICE_LOCKED)
      factors.push(WalnutAdminConstRiskFactor.DEVICE_LOCKED)
    }

    if (device.private) {
      score += this.configService.getWeight(WalnutAdminConstRiskFactor.DEVICE_PRIVATE)
      factors.push(WalnutAdminConstRiskFactor.DEVICE_PRIVATE)
    }

    const { score: finalScore, level } = calcScoreAndLevel(score, riskLevel)

    const result: IWalnutAdminDeviceRiskInfo = {
      deviceId,
      score: finalScore,
      factors,
      level,
      evaluatedAt: AppDayjs().valueOf(),
      isNewDevice: daysSinceCreated < thresholds.device.newDeviceDays,
      isBanned: device.banned,
      isLocked: device.locked,
      daysSinceCreated,
    }

    const infoKey = this.getInfoKey(deviceId)
    await this.redis.setEx(infoKey, this.configService.ttl.deviceInfo, JSON.stringify(result))

    if (level === WalnutAdminConstRiskLevel.HIGH || level === WalnutAdminConstRiskLevel.CRITICAL) {
      this.logger.warn(
        `High risk device detected - Device: ${deviceId}, Score: ${finalScore.toFixed(3)}, ` +
          `Level: ${level}, Factors: [${factors.join(', ')}]`,
      )
    } else {
      this.logger.debug(
        `Device evaluated - ID: ${deviceId}, Score: ${finalScore.toFixed(3)}, ` +
          `Level: ${level}, Factors: [${factors.join(', ')}]`,
      )
    }

    return result
  }

  async clearDeviceCache(deviceId: string): Promise<void> {
    const infoKey = this.getInfoKey(deviceId)
    await this.redis.del(infoKey)
    this.logger.log(`Cleared device cache for ${deviceId}`)
  }
}
