import type { EntityManager } from 'typeorm'

import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
  IWalnutAdminConstVerifyMethod,
} from './sensitive.const'
import type { ISensitivePermissionData } from './sensitive.type'

import { Injectable, Logger } from '@nestjs/common'
import { OtpSharedService, otpType } from '@walnut-server/auth'

import { AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import {
  SysUserIdentitySharedService,
  SysUserMfaTotpService,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut-server/identity'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import isNil from 'lodash/isNil.js'

import { WalnutAdminConstVerifyMethod } from './sensitive.const'

@Injectable()
export class SecuritySensitiveService {
  constructor(
    private readonly redisService: AppTechRedisService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
    private readonly otpSharedService: OtpSharedService,
    private readonly userMfaTotpService: SysUserMfaTotpService,
  ) {}

  private readonly EXPIRY_SECONDS = 15 * 60 // 15 minutes

  private readonly logger = new Logger(SecuritySensitiveService.name)

  private get redis() {
    return this.redisService.getClient()
  }

  /**
   * Generate Redis key for user's security level permission (with deviceId)
   */
  private getRedisKey(
    userId: string,
    deviceId: string,
    level: IWalnutAdminConstSecurityLevel,
  ): string {
    return `sensitive_op:${userId}:${deviceId}:${level}`
  }

  /**
   * Grant permission for sensitive operation
   */
  async grantPermission(
    userId: string,
    deviceId: string,
    level: IWalnutAdminConstSecurityLevel,
    operationType: IWalnutAdminConstSecuritySensitiveType,
    verifyMethod: IWalnutAdminConstVerifyMethod,
  ): Promise<void> {
    const key = this.getRedisKey(userId, deviceId, level)
    const now = AppDayjs().valueOf()

    const data: ISensitivePermissionData = {
      operationType,
      verifyMethod,
      grantedAt: now,
      expiresAt: now + this.EXPIRY_SECONDS * 1000,
    }

    await this.redis.setEx(key, this.EXPIRY_SECONDS, JSON.stringify(data))
  }

  /**
   * Check if user has permission for security level
   */
  async hasPermission(
    userId: string,
    deviceId: string,
    level: IWalnutAdminConstSecurityLevel,
  ): Promise<boolean> {
    const key = this.getRedisKey(userId, deviceId, level)
    const exists = await this.redis.exists(key)
    return exists === 1
  }

  /**
   * 2B：高角色目标 step-up 的 operationType 绑定。
   * 现有授权键只按 level 存一次验证（同 level 全操作解锁）；新守卫只对**高角色目标**
   * 额外要求 `operationType` 匹配 —— 不改既有 sensitive.guard 的既有语义。
   */
  async hasPermissionForOperation(
    userId: string,
    deviceId: string,
    level: IWalnutAdminConstSecurityLevel,
    operationType: IWalnutAdminConstSecuritySensitiveType,
  ): Promise<boolean> {
    const data = await this.getPermissionData(userId, deviceId, level)
    return data !== null && data.operationType === operationType
  }

  /**
   * Get permission data
   */
  async getPermissionData(
    userId: string,
    deviceId: string,
    level: IWalnutAdminConstSecurityLevel,
  ): Promise<ISensitivePermissionData | null> {
    const key = this.getRedisKey(userId, deviceId, level)
    const data = await this.redis.get(key)

    if (isNil(data)) {
      return null
    }

    try {
      return JSON.parse(data) as ISensitivePermissionData
    } catch {
      return null
    }
  }

  /**
   * Revoke permission for security level
   */
  async revokePermission(
    userId: string,
    deviceId: string,
    level: IWalnutAdminConstSecurityLevel,
  ): Promise<void> {
    const key = this.getRedisKey(userId, deviceId, level)
    await this.redis.del(key)
  }

  /**
   * Get remaining time in seconds
   */
  async getRemainingTime(
    userId: string,
    deviceId: string,
    level: IWalnutAdminConstSecurityLevel,
  ): Promise<number> {
    const key = this.getRedisKey(userId, deviceId, level)
    const ttl = await this.redis.ttl(key)
    return ttl > 0 ? ttl : 0
  }

  /**
   * Extend permission time
   */
  async extendPermission(
    userId: string,
    deviceId: string,
    level: IWalnutAdminConstSecurityLevel,
  ): Promise<boolean> {
    const key = this.getRedisKey(userId, deviceId, level)
    const exists = await this.redis.exists(key)

    if (exists === 1) {
      await this.redis.expire(key, this.EXPIRY_SECONDS)
      return true
    }

    return false
  }

  /**
   * Get user's available verification methods based on security identity Queries security purpose identities, not login purpose
   * 修复：
   * **摘除 password 通道** —— identity 的 value 是 opaque registration record，无法按明文口令比对还原（修复前该方式恒 verify 失败却仍出现在可用列表里）；探测腿改容错：缺失某类 security 身份时**跳过该方式**（不用 getIdentityOrThrow），有其余可用方式即可正常进入 40119 验证流程，不会整条探测腿 40401。
   * C10-1：按用户**已绑定启用中 TOTP** 的状态追加 mfa 方式（未绑定不下发）。顺序沿用框架既有语义：sms → email → mfa 依次 push，`preferredMethod` 仍是数组首项（既有用户的默认方式不变，mfa 只作为可选项出现）；是否下发仍由调用方传入的 `supportedMethods`（level / operation 策略）裁决。
   */
  async getUserAvailableMethods(
    userId: string,
    supportedMethods: IWalnutAdminConstVerifyMethod[],
    em?: EntityManager,
  ): Promise<IWalnutAdminConstVerifyMethod[]> {
    const methods: IWalnutAdminConstVerifyMethod[] = []
    const securityPurpose = WalnutAdminConstSysUserIdentityPurpose.SECURITY

    // Check phone (security purpose)
    const phoneIdentity = await this.userIdentitySharedService.findIdentity(
      userId,
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      securityPurpose,
      em,
    )
    if (
      phoneIdentity?.verified &&
      phoneIdentity.status &&
      supportedMethods.includes(WalnutAdminConstVerifyMethod.SMS)
    ) {
      methods.push(WalnutAdminConstVerifyMethod.SMS)
    }

    // Check email (security purpose)
    const emailIdentity = await this.userIdentitySharedService.findIdentity(
      userId,
      WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
      securityPurpose,
      em,
    )
    if (
      emailIdentity?.verified &&
      emailIdentity.status &&
      supportedMethods.includes(WalnutAdminConstVerifyMethod.EMAIL)
    ) {
      methods.push(WalnutAdminConstVerifyMethod.EMAIL)
    }

    // Check TOTP / MFA（C10-1：只认已绑定且启用中的 TOTP；webauthn-only 不算 ——
    // 敏感操作侧目前只有 TOTP 校验实现）
    if (
      supportedMethods.includes(WalnutAdminConstVerifyMethod.MFA) &&
      (await this.userMfaTotpService.isTotpEnabled(userId, em))
    ) {
      methods.push(WalnutAdminConstVerifyMethod.MFA)
    }

    return methods
  }

  /**
   * Perform verification based on method
   * C10-1：MFA 分支复用登录链的 `verifyTotpOrBackupCode`（TOTP 窗口 / 归一化 / 备用码消费语义同源）；事务句柄随 `verifyAndGrantPermission` 的 `em` 透传，备用码消费走与登录链相同的行锁通道。
   */
  async performVerification(
    userId: string,
    method: IWalnutAdminConstVerifyMethod,
    credential: string,
    em?: EntityManager,
  ): Promise<boolean> {
    switch (method) {
      case WalnutAdminConstVerifyMethod.PASSWORD:
        return this.verifyPassword(userId, credential)

      case WalnutAdminConstVerifyMethod.SMS:
        return this.verifySmsCode(userId, credential, em)

      case WalnutAdminConstVerifyMethod.EMAIL:
        return this.verifyEmailCode(userId, credential, em)

      case WalnutAdminConstVerifyMethod.MFA:
        return this.verifyMfaCode(userId, credential, em)

      default:
        return false
    }
  }

  /**
   * Verify password
   * password 方式已从可用列表摘除（value 是 opaque record，无法明文比对）——分支保留以维持 switch 穷举形态，但恒返回 false（正常路径在 verifyAndGrantPermission 的 availableMethods 闸就已被 40000 拦下）。
   */
  private async verifyPassword(_userId: string, _password: string): Promise<boolean> {
    return false
  }

  /**
   * Verify SMS code
   */
  private async verifySmsCode(userId: string, code: string, em?: EntityManager): Promise<boolean> {
    try {
      // Get phone identity (security purpose)
      const identifier = await this.userIdentitySharedService.getDecryptedIdentifier(
        userId,
        WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
        WalnutAdminConstSysUserIdentityPurpose.SECURITY,
        em,
      )

      // Verify code via OTP service（与 identity/send-code 的 security 用途同键）
      return await this.otpSharedService.verifyCode(
        otpType.SMS,
        identifier,
        code,
        userId,
        'identity:security',
      )
    } catch {
      return false
    }
  }

  /**
   * Verify Email code
   */
  private async verifyEmailCode(
    userId: string,
    code: string,
    em?: EntityManager,
  ): Promise<boolean> {
    try {
      // Get email identity (security purpose)
      const identifier = await this.userIdentitySharedService.getDecryptedIdentifier(
        userId,
        WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
        WalnutAdminConstSysUserIdentityPurpose.SECURITY,
        em,
      )

      // Verify code via OTP service（与 identity/send-code 的 security 用途同键）
      return await this.otpSharedService.verifyCode(
        otpType.EMAIL,
        identifier,
        code,
        userId,
        'identity:security',
      )
    } catch {
      return false
    }
  }

  /**
   * Verify MFA code（C10-1：终结「禁用且烂尾」状态）
   * 复用登录链的 TOTP 校验核心（`SysUserMfaTotpService.verifyTotpOrBackupCode`）：同一个 6 位窗口（epochTolerance=30）、同一套备用码归一化与一次性消费语义。
   * 失败（未绑定 / 错码 / 备用码不中）统一收成 false —— 不把内部异常形态泄漏成 500，由 `verifyAndGrantPermission` 抛既有的 `business.auth.verificationFailed`（40000），前端 VerifyAuth 停在验证步可重试（40119 重试语义）。
   */
  private async verifyMfaCode(userId: string, code: string, em?: EntityManager): Promise<boolean> {
    try {
      await this.userMfaTotpService.verifyTotpOrBackupCode(userId, code, em)
      return true
    } catch (error) {
      // （C10-1 微修复）：安全上 fail-closed —— 基础设施错误（DB / 解密 / otplib
      // 异常）与「码不对」同收成 false，由 verifyAndGrantPermission 统一抛既有 40000，
      // 不把内部异常形态泄漏给调用方。但失败要留痕，否则基础设施故障会被伪装成用户输错码、只表现为「怎么都验不过」。**credential（TOTP / 备用码）绝不进日志**：只记 userId 与异常摘要。
      this.logger.warn(
        `verifyMfaCode failed for user ${userId}: ${
          error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        }`,
      )
      return false
    }
  }

  /**
   * Check verification status for a security level
   * `requiredOperationType`（2B 可选收紧）：传入时只有 operationType 匹配才算已有权限；
   * 不匹配返回重新挑战（needsVerification=true + availableMethods），不传保持既有语义。
   */
  async checkVerificationStatus(
    userId: string,
    deviceId: string,
    level: IWalnutAdminConstSecurityLevel,
    supportedMethods: IWalnutAdminConstVerifyMethod[],
    requiredOperationType?: IWalnutAdminConstSecuritySensitiveType,
  ): Promise<{
    needsVerification: boolean
    remainingSeconds?: number
    availableMethods?: IWalnutAdminConstVerifyMethod[]
    preferredMethod?: IWalnutAdminConstVerifyMethod
  }> {
    // Check if user already has permission
    const permissionData =
      requiredOperationType === undefined
        ? null
        : await this.getPermissionData(userId, deviceId, level)

    const hasPermission =
      requiredOperationType === undefined
        ? await this.hasPermission(userId, deviceId, level)
        : permissionData !== null && permissionData.operationType === requiredOperationType

    if (hasPermission) {
      const remainingSeconds = await this.getRemainingTime(userId, deviceId, level)
      return {
        needsVerification: false,
        remainingSeconds,
      }
    }

    // Get user's available verification methods
    const availableMethods = await this.getUserAvailableMethods(userId, supportedMethods)

    if (availableMethods.length === 0) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.noVerifyMethodAvailable',
      })
    }

    return {
      needsVerification: true,
      availableMethods,
      preferredMethod: availableMethods[0],
    }
  }

  /**
   * Verify user identity and grant permission
   * B7c 迁移：事务句柄签名 `dbSession?: ClientSession` → `em?: EntityManager`。
   * C10-1：上游 `em` 开始**真实接线**（MFA 分支）：可用方式探测与 TOTP/备用码校验都挂到请求事务上 —— 备用码消费与登录链同口径，事务内 `FOR UPDATE` 保证并发同一备用码只被消费一次。
   */
  async verifyAndGrantPermission(
    userId: string,
    deviceId: string,
    level: IWalnutAdminConstSecurityLevel,
    operationType: IWalnutAdminConstSecuritySensitiveType,
    method: IWalnutAdminConstVerifyMethod,
    credential: string,
    supportedMethods: IWalnutAdminConstVerifyMethod[],
    em?: EntityManager,
  ): Promise<void> {
    // Check if method is allowed
    const availableMethods = await this.getUserAvailableMethods(userId, supportedMethods, em)

    if (!availableMethods.includes(method)) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.verifyMethodNotAllowed',
      })
    }

    // Perform verification
    const isValid = await this.performVerification(userId, method, credential, em)

    if (!isValid) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.verificationFailed',
      })
    }

    // Grant permission (Redis operation, no need for MongoDB session)
    await this.grantPermission(userId, deviceId, level, operationType, method)
  }
}
