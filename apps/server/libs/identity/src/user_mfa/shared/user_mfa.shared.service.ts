import type { EntityManager } from 'typeorm'
import { Injectable, Logger } from '@nestjs/common'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { SysUserRepositoryService } from '../../user/repo/user.repo.service'
import { AuthMfaStatusDTO } from '../dto/user_mfa.dto'
import { SysUserMfaRepositoryService } from '../repo/user_mfa.repo.service'

/**
 * 迁移：mfa 表读写腿已迁 PG —— 事务句柄 `dbSession: ClientSession` →
 * `em?: EntityManager`（缺省连接级 manager，cron 等非请求路径不传即走）。
 */
@Injectable()
export class SysUserMfaSharedService {
  private readonly logger = new Logger(SysUserMfaSharedService.name)

  constructor(
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly sysUserMfaRepoService: SysUserMfaRepositoryService,
  ) {}

  async getUserMfaTotalStatus(userId: string, em?: EntityManager) {
    const result = {
      totp: {
        status: false,
        verified: false,
      },
      webauthn: {
        status: false,
        verified: false,
      },
    }

    // totp: if find, then it's verified true, status depends on record status
    const totpRecords = await this.sysUserMfaRepoService.findTotpByUserId(userId, em)

    if (totpRecords) {
      result.totp.status = totpRecords.status
      result.totp.verified = true
    }

    // webauthn: if find, then it's true, more detail is in later modal table
    // what we return below is just a total status, not detailed
    const webauthnRecords = await this.sysUserMfaRepoService.findWebauthnByUserId(userId, em)

    if (webauthnRecords) {
      result.webauthn.status = true
      result.webauthn.verified = true
    }

    return result
  }

  /**
   * @description check if current user MFA is verified 判据统一为**用户 + 类型集合**，与 `updateMfaSetupStatusForCronJob` 同源（`sys_user.mfa_setup` 也是用户级标志）。
   * 旧实现走 `getCurrentUserMfaSetupStatus` 的「类型 + 当前设备」：webauthn 按 `(userId, deviceId)` 计数，用户在设备 A、B 各注册一个 webauthn 时 cron 把
   * `mfa_setup` 置 true，但设备 A 上 verify 只看到 1 种 → 恒 40000（登录后死锁）。
   * 这里跨设备按类型去重：任一设备注册的 webauthn 都算该用户具备 webauthn 方法。`getCurrentUserMfaSetupStatus` 仍保留设备维度（前端「本设备可用方法」展示用）。
   */
  async getIsCurrentUserMfaVerified(userId: string, em?: EntityManager) {
    const mfaConfig = await this.cacheAppSettingsService.getAuthMfaConfig()
    const requiredCount = mfaConfig.methodsRequiredCount

    const enabledTypeCount = await this.sysUserMfaRepoService.countEnabledMfaTypesByUserId(
      userId,
      em,
    )

    return enabledTypeCount >= requiredCount
  }

  /**
   * @description used for when mfa-required, get current user MFA verified status
   */
  async getCurrentUserMfaSetupStatus(userId: string, deviceId: string, em?: EntityManager) {
    const totpStatus: AuthMfaStatusDTO = {
      type: 'totp',
      enabled: false,
    }
    const webauthnStatus: AuthMfaStatusDTO = {
      type: 'webauthn',
      enabled: false,
    }

    const totpRecords = await this.sysUserMfaRepoService.findActiveTotpByUserId(userId, em)

    if (totpRecords) {
      totpStatus.enabled = true
    }

    const webauthnRecords = await this.sysUserMfaRepoService.findWebauthnByUserIdAndDeviceId(
      userId,
      deviceId,
      em,
    )

    if (webauthnRecords) {
      webauthnStatus.enabled = true
    }

    return [totpStatus, webauthnStatus]
  }

  /**
   * Cron：同步所有用户的 MFA 验证状态（配置修改 / 设备删除后的补偿）。
   * 只允许固定条数 DB 往返：按「应 true / 应 false」两组各一次批量 UPDATE，
   * 候选集只 select id 并在内存用 Set 排除 —— 语句数与用户规模无关。
   */
  async updateMfaSetupStatusForCronJob() {
    const startTime = Date.now()
    this.logger.log('Starting MFA status synchronization cron job')

    try {
      // 1. Get MFA configuration
      const mfaConfig = await this.cacheAppSettingsService.getAuthMfaConfig()
      const requiredCount = mfaConfig.methodsRequiredCount

      // 2. Aggregate enabled MFA **types** per user（跨设备按类型去重，与运行时同源）
      const userMfaStats = await this.sysUserMfaRepoService.aggregateMfaTypeStats()

      this.logger.log(`Found ${userMfaStats.length} users with MFA devices`)

      // 3. 按判据把「有 MFA 行的用户」分成两组，一次写一组
      // （顺序与旧实现的循环一致：先 true 组、再 false 组；aggregate 已 GROUP BY userId，
      // 同一 userId 不会同时出现在两组）
      const verifiedUserIds: string[] = []
      const unverifiedUserIds: string[] = []

      for (const stat of userMfaStats) {
        if (stat.typeCount >= requiredCount) {
          verifiedUserIds.push(stat.userId)
        } else {
          unverifiedUserIds.push(stat.userId)
        }
      }

      const verifiedCount = verifiedUserIds.length
      const unverifiedCount = unverifiedUserIds.length

      if (verifiedCount > 0) {
        await this.sysUserRepoService.updateMfaSetupByIds(verifiedUserIds, true)
      }

      if (unverifiedCount > 0) {
        await this.sysUserRepoService.updateMfaSetupByIds(unverifiedUserIds, false)
      }

      // 4. Handle users without MFA devices (set to unverified)
      // 候选集只取 id（不再全表载入整行），Set 排除「还有 MFA 行」的用户 —— O(n)
      const userIdsWithMfa = new Set(userMfaStats.map((s) => s.userId))
      const userIdsMarkedSetup = await this.sysUserRepoService.findUserIdsWithMfaSetup()
      const userIdsToReset = userIdsMarkedSetup.filter((id) => !userIdsWithMfa.has(id))

      if (userIdsToReset.length > 0) {
        await this.sysUserRepoService.updateMfaSetupByIds(userIdsToReset, false)
      }

      this.logger.log(`Reset ${userIdsToReset.length} users without MFA devices to unverified`)

      const duration = Date.now() - startTime
      this.logger.log(
        `MFA status synchronization completed - ` +
          `Verified: ${verifiedCount}, Unverified: ${unverifiedCount}, ` +
          `Duration: ${duration}ms`,
      )

      return {
        success: true,
        verifiedCount,
        unverifiedCount,
        totalProcessed: userMfaStats.length,
        duration,
      }
    } catch (error) {
      this.logger.error('MFA status synchronization failed', error)
      throw error
    }
  }
}
