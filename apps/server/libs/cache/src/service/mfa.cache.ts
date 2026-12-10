import type { IWalnutAdminConstSysUserMfaType } from '@walnut-server/const/app/mfa'
import type { IWalnutAdminTokenTtl } from '../token-ttl.port'
import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { AppTechCacheService } from '../cache.service'
import { WALNUT_ADMIN_TOKEN_TTL } from '../token-ttl.port'

type WalnutAdminConstSysUserMfaWebauthnType = 'registration' | 'authentication'

@Injectable()
export class AppTechCacheMfaService {
  private readonly logger = new Logger(AppTechCacheMfaService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    @Inject(WALNUT_ADMIN_TOKEN_TTL) private readonly tokenService: IWalnutAdminTokenTtl,
  ) {}

  private readonly getVerifiedCacheKey = (userId: string, deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${userId}:${deviceId}`

  /**
   * @description set user MFA verified cache
   *
   * P0-1（2026-12-10）：TTL 绑 AT（`getAccessTokenExpireSeconds`），不再等于 RT TTL；
   * 刷新链也不再 touch（见 refresh.shared —— 去掉 touchVerifiedCache 调用）。语义：
   * 「本次第二因子证明在 AT 生命周期内有效」；过期后未信任设备必须重新证明。
   */
  async setVerifiedCache(userId: string, deviceId: string) {
    const cacheKey = this.getVerifiedCacheKey(userId, deviceId)
    const ttl = this.tokenService.getAccessTokenExpireSeconds()
    await this.cacheService.set(cacheKey, true, { t: WalnutAdminConstAppCacheType.AUTH, ttl })
    this.logger.debug(`Set MFA verified cache: key => ${cacheKey}`)
  }

  /**
   * @description delete user MFA verified cache
   */
  async delVerifiedCache(userId: string, deviceId: string) {
    const cacheKey = this.getVerifiedCacheKey(userId, deviceId)
    await this.cacheService.del(cacheKey)
    this.logger.debug(`Delete MFA verified cache: key => ${cacheKey}`)
  }

  /**
   * @description 按用户清全部设备的 MFA verified 缓存
   * （P2-32：改密/敏感操作全设备下线 —— 设备清单不可反查，按 `<userId>:*` 前缀清）
   */
  async delVerifiedCacheForUser(userId: string) {
    const deleted = await this.cacheService.delByPattern(
      `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${userId}:*`,
    )
    this.logger.debug(`Delete MFA verified cache for user ${userId}, keys=${deleted.length}`)
  }

  /**
   * @description get user MFA verified cache
   */
  async getVerifiedCache(userId: string, deviceId: string) {
    const cacheKey = this.getVerifiedCacheKey(userId, deviceId)
    this.logger.debug(`Get MFA verified cache: key => ${cacheKey}`)
    return this.cacheService.get<IWalnutAdminConstSysUserMfaType[]>(cacheKey)
  }

  // ─── P0-1：第二因子证明 ticket（bind / webauthn register 成功后签发，一次性） ──

  private readonly getTicketCacheKey = (userId: string, deviceId: string, sessionId: string) =>
    `${WalnutAdminConstAppCacheKeys.AUTH_MFA_TICKET}:${userId}:${deviceId}:${sessionId}`

  /**
   * @description 签发「第二因子已证明」的一次性短时 ticket
   *
   * 绑定 TOTP（`bindTotp`）与注册 WebAuthn（`verifyAndSaveRegistration`）都在成功前
   * 校验了真实因子；成功后发 ticket，`POST /auth/mfa/verify` 只认 ticket。键含
   * sessionId —— ticket 不能跨会话使用；`take` 保证一次成功只放行一次。
   */
  async setVerificationTicket(
    userId: string,
    deviceId: string,
    sessionId: string,
    ttlSeconds = 120,
  ) {
    await this.cacheService.set(this.getTicketCacheKey(userId, deviceId, sessionId), true, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: ttlSeconds,
    })
    this.logger.debug(
      `Set MFA proof ticket: userId=${userId}, deviceId=${deviceId}, sessionId=${sessionId}`,
    )
  }

  /**
   * @description 原子消费 ticket（`GETDEL`）—— 一次成功只放行一次
   */
  async consumeVerificationTicket(userId: string, deviceId: string, sessionId: string) {
    const consumed = await this.cacheService.take<boolean>(
      this.getTicketCacheKey(userId, deviceId, sessionId),
    )
    const ok = consumed === true
    this.logger.debug(
      `Consume MFA proof ticket: userId=${userId}, deviceId=${deviceId}, sessionId=${sessionId}, ok=${ok}`,
    )
    return ok
  }

  private readonly getTotpCacheKey = (userId: string, deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.AUTH_MFA_TOTP}:${userId}:${deviceId}`

  /**
   * @description set user TOTP verified cache
   */
  async setTotpCache(userId: string, deviceId: string, payload: string) {
    const cacheKey = this.getTotpCacheKey(userId, deviceId)
    await this.cacheService.set(cacheKey, payload, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: 30,
    })
    this.logger.debug(`Set TOTP verified cache: key => ${cacheKey}`)
  }

  /**
   * @description delete user TOTP verified cache
   */
  async delTotpCache(userId: string, deviceId: string) {
    const cacheKey = this.getTotpCacheKey(userId, deviceId)
    await this.cacheService.del(cacheKey)
    this.logger.debug(`Delete TOTP verified cache: key => ${cacheKey}`)
  }

  /**
   * @description get user TOTP verified cache
   */
  async getTotpCache(userId: string, deviceId: string) {
    const cacheKey = this.getTotpCacheKey(userId, deviceId)
    this.logger.debug(`Get TOTP verified cache: key => ${cacheKey}`)
    return this.cacheService.get<string>(cacheKey)
  }

  private readonly getWebauthnCacheKey = (
    userId: string,
    deviceId: string,
    type: WalnutAdminConstSysUserMfaWebauthnType,
  ) => `${WalnutAdminConstAppCacheKeys.AUTH_MFA_WEBAUTN}:${userId}:${deviceId}:${type}`

  /**
   * @description set user WebAuthn verified cache
   */
  async setWebauthnCache(
    userId: string,
    deviceId: string,
    type: WalnutAdminConstSysUserMfaWebauthnType,
    payload: string,
  ) {
    const cacheKey = this.getWebauthnCacheKey(userId, deviceId, type)
    await this.cacheService.set(cacheKey, payload, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: 30,
    })
    this.logger.debug(`Set WebAuthn ${type} verified cache: key => ${cacheKey}`)
  }

  /**
   * @description delete user WebAuthn verified cache
   */
  async delWebauthnCache(
    userId: string,
    deviceId: string,
    type: WalnutAdminConstSysUserMfaWebauthnType,
  ) {
    const cacheKey = this.getWebauthnCacheKey(userId, deviceId, type)
    await this.cacheService.del(cacheKey)
    this.logger.debug(`Delete WebAuthn ${type} verified cache: key => ${cacheKey}`)
  }

  /**
   * @description get user WebAuthn verified cache
   */
  async getWebauthnCache(
    userId: string,
    deviceId: string,
    type: WalnutAdminConstSysUserMfaWebauthnType,
  ) {
    const cacheKey = this.getWebauthnCacheKey(userId, deviceId, type)
    this.logger.debug(`Get WebAuthn ${type} verified cache: key => ${cacheKey}`)
    return this.cacheService.get<string>(cacheKey)
  }
}
