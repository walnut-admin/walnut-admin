import type { IWalnutAdminTokenTtl } from '../token-ttl.port'
import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { AppTechCacheService } from '../cache.service'
import { WALNUT_ADMIN_TOKEN_TTL } from '../token-ttl.port'

type WalnutAdminConstSysUserMfaWebauthnType = 'registration' | 'authentication'

/**
 * 第二因子证明票据携带的因子标签（只用于审计 / 指标归因）。`unknown` 兼容旧票据（boolean true）。
 * 与 identity `IIdentityMfaVerificationFactor` 同值集；cache 层不反向依赖 identity。
 */
export type IAuthMfaTicketFactor = 'totp' | 'webauthn' | 'backup_code' | 'unknown'

@Injectable()
export class AppTechCacheMfaService {
  private readonly logger = new Logger(AppTechCacheMfaService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    @Inject(WALNUT_ADMIN_TOKEN_TTL) private readonly tokenService: IWalnutAdminTokenTtl,
  ) {}

  /**
   * verified 缓存键：`<userId>:<deviceId>:<sid>`。
   * 必须带 sid —— 同设备可并存多端会话（admin-web + miniapp），一次 MFA 证明只属于
   * 完成证明的那个会话，不能让同设备另一端直接通过。
   * 省略 sid 的形态只保留给**设备级兼容口径**（因子管理策略的「本设备任一会话验证过」）。
   */
  private readonly getVerifiedCacheKey = (userId: string, deviceId: string, sessionId?: string) =>
    sessionId !== undefined && sessionId !== ''
      ? `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${userId}:${deviceId}:${sessionId}`
      : `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${userId}:${deviceId}`

  private readonly getVerifiedDevicePattern = (userId: string, deviceId: string) =>
    `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${userId}:${deviceId}:*`

  /**
   * @description set user MFA verified cache
   * TTL 绑 AT（`getAccessTokenExpireSeconds`），不再等于 RT TTL；
   * 刷新链也不再 touch（见 refresh.shared —— 去掉 touchVerifiedCache 调用）。语义：「本次第二因子证明在 AT 生命周期内有效」；过期后未信任设备必须重新证明。
   */
  async setVerifiedCache(userId: string, deviceId: string, sessionId: string) {
    const cacheKey = this.getVerifiedCacheKey(userId, deviceId, sessionId)
    const ttl = this.tokenService.getAccessTokenExpireSeconds()
    await this.cacheService.set(cacheKey, true, { t: WalnutAdminConstAppCacheType.AUTH, ttl })
    this.logger.debug(`Set MFA verified cache: key => ${cacheKey}`)
  }

  /**
   * @description delete user MFA verified cache
   * 带 sid → 只删该会话；不带 → 清该设备全部会话（登出/踢人的设备级语义）。
   */
  async delVerifiedCache(userId: string, deviceId: string, sessionId?: string) {
    if (sessionId !== undefined && sessionId !== '') {
      const cacheKey = this.getVerifiedCacheKey(userId, deviceId, sessionId)
      await this.cacheService.del(cacheKey)
      this.logger.debug(`Delete MFA verified cache: key => ${cacheKey}`)
      return
    }

    const deleted = await this.cacheService.delByPattern(
      this.getVerifiedDevicePattern(userId, deviceId),
    )
    this.logger.debug(
      `Delete MFA verified cache for device: user=${userId}, device=${deviceId}, keys=${deleted.length}`,
    )
  }

  /**
   * @description 按用户清全部设备的 MFA verified 缓存
   * （改密/敏感操作全设备下线 —— 设备清单不可反查，按 `<userId>:*` 前缀清）
   */
  async delVerifiedCacheForUser(userId: string) {
    const deleted = await this.cacheService.delByPattern(
      `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${userId}:*`,
    )
    this.logger.debug(`Delete MFA verified cache for user ${userId}, keys=${deleted.length}`)
  }

  /**
   * @description 按当前会话 sid 精确命中 `AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>`。
   * 缺少 sid 一律返回 null（fail-closed）：不做设备级聚合 — 同设备另一会话的证明不能
   * 借给当前会话，也不再保留「任一会话验证过」的兼容读。
   */
  async getVerifiedCache(userId: string, deviceId: string, sessionId?: string) {
    if (sessionId === undefined || sessionId === '') {
      this.logger.debug(
        `Get MFA verified cache skipped (missing sid): user=${userId}, device=${deviceId}`,
      )
      return null
    }

    const cacheKey = this.getVerifiedCacheKey(userId, deviceId, sessionId)
    this.logger.debug(`Get MFA verified cache: key => ${cacheKey}`)
    return this.cacheService.get<boolean>(cacheKey)
  }

  // ───：第二因子证明 ticket（bind / webauthn register 成功后签发，一次性） ──

  private readonly getTicketCacheKey = (userId: string, deviceId: string, sessionId: string) =>
    `${WalnutAdminConstAppCacheKeys.AUTH_MFA_TICKET}:${userId}:${deviceId}:${sessionId}`

  /**
   * @description 签发「第二因子已证明」的一次性短时 ticket
   * 绑定 TOTP（`bindTotp`）与注册 WebAuthn（`verifyAndSaveRegistration`）都在成功前校验了真实因子；成功后发 ticket，`POST /auth/mfa/verify` 只认 ticket。键含 sessionId —— ticket 不能跨会话使用；`take` 保证一次成功只放行一次。
   */
  async setVerificationTicket(
    userId: string,
    deviceId: string,
    sessionId: string,
    factor: Exclude<IAuthMfaTicketFactor, 'unknown' | 'backup_code'> = 'totp',
    ttlSeconds = 120,
  ) {
    await this.cacheService.set(this.getTicketCacheKey(userId, deviceId, sessionId), factor, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: ttlSeconds,
    })
    this.logger.debug(
      `Set MFA proof ticket: userId=${userId}, deviceId=${deviceId}, sessionId=${sessionId}, factor=${factor}`,
    )
  }

  /**
   * @description 原子消费 ticket（`GETDEL`）并带回因子标签 —— 一次成功只放行一次。
   * 旧票据（值为 boolean true）兼容为 `unknown`；`factor` 只用于审计，不参与放行判断。
   */
  async consumeVerificationTicketProof(
    userId: string,
    deviceId: string,
    sessionId: string,
  ): Promise<{ factor: IAuthMfaTicketFactor } | null> {
    const consumed = await this.cacheService.take<IAuthMfaTicketFactor | boolean>(
      this.getTicketCacheKey(userId, deviceId, sessionId),
    )
    const factor: IAuthMfaTicketFactor | null =
      consumed === 'totp' || consumed === 'webauthn' || consumed === 'backup_code'
        ? consumed
        : consumed === true
          ? 'unknown'
          : null
    this.logger.debug(
      `Consume MFA proof ticket: userId=${userId}, deviceId=${deviceId}, sessionId=${sessionId}, ok=${factor !== null}, factor=${factor ?? 'none'}`,
    )
    return factor === null ? null : { factor }
  }

  /**
   * @description 原子消费 ticket（`GETDEL`）—— 一次成功只放行一次
   */
  async consumeVerificationTicket(userId: string, deviceId: string, sessionId: string) {
    return (await this.consumeVerificationTicketProof(userId, deviceId, sessionId)) !== null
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

  private readonly getTotpStepCacheKey = (userId: string, factorId: string) =>
    `${WalnutAdminConstAppCacheKeys.AUTH_MFA_TOTP_STEP}:${userId}:${factorId}`

  /**
   * @description 认领一次 TOTP 时间步（原子 CAS：只允许比已接受时间步更大的 timeStep）。
   * `factorId` 取 `sys_user_mfa.id` —— 换绑生成新行即新键空间，不会因旧 secret 的最后步锁死新因子。
   * Redis 异常向上抛（调用方 fail-closed：验证码不通过）。
   */
  async claimTotpTimeStep(
    userId: string,
    factorId: string,
    timeStep: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    const cacheKey = this.getTotpStepCacheKey(userId, factorId)
    const claimed = await this.cacheService.claimIncreasingCounter(cacheKey, timeStep, ttlSeconds)
    this.logger.debug(
      `Claim TOTP timeStep: userId=${userId}, factorId=${factorId}, claimed=${claimed}`,
    )
    return claimed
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
