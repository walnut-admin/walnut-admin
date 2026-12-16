import type { LocaleType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IOtpType } from '../otp/const/otp.const'
import { Realm } from '@walnut/contract'

import type { IWalnutAdminConstSysUserIdentityType } from '@walnut-server/identity'
import type { IAuthLoginAttemptGuard } from '../../auth.ports'
import { createHash, randomBytes } from 'node:crypto'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import {
  isLoginIdentityUsable,
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserRepositoryService,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut-server/identity'
import { WALNUT_ADMIN_AUTH_LOGIN_ATTEMPT_GUARD } from '../../auth.ports'
import { AuthOpaqueCoreService } from '../opaque/core/opaque.core.service'
import { OtpSharedService } from '../otp/shared/otp.shared.service'
import { AuthSignoutService } from '../signout/signout.service'

/**
 * 敏感口令操作的再认证票据与「忘记口令」自助重置编排。OPAQUE `register/*` 本身只是一次新注册（不校验旧口令），仅凭 AT 即可换口令 ——
 * 一枚短暂窃取的 AT 就能把原主锁在门外。register/change-password 四个端点因此都要求
 * 一次性 ticket：`reauth/start|finish`（OPAQUE 旧口令）或 `reauth/otp/send|verify`
 * （本人已验证的邮箱/手机号）。
 * ticket 为 32 字节随机串，Redis 只存 SHA-256（含 userId + deviceId），TTL 300s，
 * 消费即删（GETDEL）；start 只验不消费，finish 原子消费。
 * 忘记口令：`send`（不存在时静默不发送，避免枚举）→ `start`（验码后发 resetToken）→
 * `finish`（消费 resetToken、写新口令、全端下线 + authzVersion INCR）；TTL 600s。
 */
export const AUTH_REAUTH_TICKET_TTL_SECONDS = 300
export const AUTH_PASSWORD_RESET_TOKEN_TTL_SECONDS = 600

/**
 * 再认证票据的**操作绑定**（问题 4）：一枚票只能用于签发它的那条口令写入流。
 * 未在签发时声明的票（兼容旧客户端）在首次 start 校验时绑定到该操作 ——
 * 之后的 start / finish 必须同操作，否则 40103。
 */
export const AUTH_REAUTH_OPERATION = {
  REGISTER: 'register',
  CHANGE_PASSWORD: 'change-password',
  /**
   * app realm 账号密码首次设置（B4）。独立操作值：OTP reauth 签发的票只能在
   * app password set 腿上消费，不能拿去 register / change-password（反之亦然）。
   */
  APP_PASSWORD_SET: 'app-password-set',
  /**
   * MFA 因子首次绑定 / 换绑（Auth 内核审计）。
   * 独立操作值：一枚改密票不能在 MFA 绑定腿上消费，反之亦然。
   */
  MFA_ENROLL: 'mfa-enroll',
} as const

export type IAuthReauthOperation =
  (typeof AUTH_REAUTH_OPERATION)[keyof typeof AUTH_REAUTH_OPERATION]

/** 未绑定操作的票在缓存键里的占位段（首次 start 时迁移到具体操作键） */
const AUTH_REAUTH_OPERATION_ANY = 'any'

/** OTP purpose：与发送/校验两端一致，防止跨用途重放（purpose 绑定） */
export const AUTH_OTP_PURPOSE = {
  LOGIN: 'login',
  REAUTH: 'reauth',
  PASSWORD_RESET: 'password-reset',
} as const

export type IAuthOtpPurpose = (typeof AUTH_OTP_PURPOSE)[keyof typeof AUTH_OTP_PURPOSE]

interface IReauthTicketPayload {
  userId: string
  deviceId: string
  sessionId: string
  /** null = 签发时未声明，首次 start 绑定时写入具体操作 */
  operation: IAuthReauthOperation | null
  /**
   * 绝对过期（ms）。首次绑定时按**剩余 TTL** 回写新键 —— 不能重置成 300s，
   * 否则「先 start 一次」能把票据寿命无限续期。
   */
  expiresAt: number
}

interface IPasswordResetTicketPayload {
  /** 重置目标账号（票绑定 userId；finish 只按它定位，不按调用方传入的 userName） */
  userId: string
  identifier: string
  type: IOtpType
}

const identityTypeOfOtp = (type: IOtpType): IWalnutAdminConstSysUserIdentityType =>
  type === 'sms'
    ? WalnutAdminConstSysUserIdentityType.PHONE_NUMBER
    : WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS

const digest = (value: string) => createHash('sha256').update(value).digest('hex')

@Injectable()
export class AuthPasswordService {
  private readonly logger = new Logger(AuthPasswordService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    private readonly opaqueCoreService: AuthOpaqueCoreService,
    private readonly signoutService: AuthSignoutService,
    private readonly userRepo: SysUserRepositoryService,
    private readonly userIdentityRepo: SysUserIdentityRepositoryService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
    private readonly otpSharedService: OtpSharedService,
    @Inject(WALNUT_ADMIN_AUTH_LOGIN_ATTEMPT_GUARD)
    private readonly loginAttemptGuard: IAuthLoginAttemptGuard,
  ) {}

  /** 再认证/重置成功即清掉该登录标识的失败计数；清零失败不影响主流程 */
  private async clearLoginFailuresBestEffort(identifier: string | null | undefined) {
    if (identifier === undefined || identifier === null || identifier === '') return

    try {
      await this.loginAttemptGuard.clearIdentifierFailures(identifier)
    } catch (error) {
      this.logger.warn(
        `clear identifier failures skipped: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  // ─── 再认证票据（register / change-password） ───────────────────────────────

  /**
   * 票据键：`<userId>:<deviceId>:<sid>:<operation>:<tokenHash>`。
   * sid 与操作都进键 —— 同设备两个会话不共享票，register 票也无法在
   * change-password 腿上被找到（按操作段精确命中）。
   */
  private reauthTicketKey(
    userId: string,
    deviceId: string,
    sessionId: string,
    operation: string | undefined,
    tokenHash: string,
  ) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_REAUTH_TICKET}:${userId}:${deviceId}:${sessionId}:${
      operation ?? AUTH_REAUTH_OPERATION_ANY
    }:${tokenHash}`
  }

  private reauthAnyTicketKey(
    userId: string,
    deviceId: string,
    sessionId: string,
    tokenHash: string,
  ) {
    return this.reauthTicketKey(userId, deviceId, sessionId, AUTH_REAUTH_OPERATION_ANY, tokenHash)
  }

  /**
   * 归属 + 期限 + 操作绑定校验。sid 是问题 4 的关键：同设备另一端签的票不能被
   * 本会话消费；操作不一致（register × change-password）同样按 40103 拒绝，
   * 且**不消费**票据（错误尝试不把正确的票烧掉）。
   */
  private assertTicketMatches(
    stored: IReauthTicketPayload,
    expected: {
      userId: string
      deviceId: string
      sessionId: string
      operation: IAuthReauthOperation
    },
  ) {
    if (
      stored.userId !== expected.userId ||
      stored.deviceId !== expected.deviceId ||
      stored.sessionId !== expected.sessionId
    ) {
      throw this.invalidReauthTicket()
    }

    if (stored.expiresAt <= Date.now()) {
      throw this.invalidReauthTicket()
    }

    if (stored.operation !== null && stored.operation !== expected.operation) {
      throw this.invalidReauthTicket()
    }
  }

  /**
   * 发放一次性 reauth ticket（旧口令或 OTP 证明通过后调用）：明文只回一次，Redis 只存 SHA-256。
   * 绑定 userId + deviceId + sessionId；operation 省略时由首次 start 绑定（兼容旧客户端）。
   */
  async issueReauthTicket(
    userId: string,
    deviceId: string,
    sessionId: string,
    operation?: IAuthReauthOperation,
  ) {
    if (sessionId === undefined || sessionId === '') {
      // 无 sid 的 AT 在 JWT 层已被拒；走到这里说明调用方漏传 —— fail-closed。
      throw this.invalidReauthTicket()
    }

    const token = randomBytes(32).toString('hex')
    const expiresAt = Date.now() + AUTH_REAUTH_TICKET_TTL_SECONDS * 1000

    await this.cacheService.set(
      this.reauthTicketKey(userId, deviceId, sessionId, operation, digest(token)),
      {
        userId,
        deviceId,
        sessionId,
        operation: operation ?? null,
        expiresAt,
      } satisfies IReauthTicketPayload,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: AUTH_REAUTH_TICKET_TTL_SECONDS },
    )

    return { reauthToken: token, expiresIn: AUTH_REAUTH_TICKET_TTL_SECONDS }
  }

  /**
   * 校验 ticket 仍有效（`register/change-password` 的 start 腿；**不消费**）。
   * start 不消费、finish 消费：一次证明允许走完一条完整的 OPAQUE 注册流；start 失败
   * （例如客户端算错）时票据仍在 TTL 内，用户不必重新证明。
   * 未绑定操作的票在首次 start 时**原子迁移**到该操作键（按剩余 TTL 回写）。
   */
  async assertReauthTicket(
    userId: string,
    deviceId: string,
    sessionId: string,
    operation: IAuthReauthOperation,
    token: string,
  ) {
    const expected = { userId, deviceId, sessionId, operation }
    const tokenHash = digest(token)
    const exactKey = this.reauthTicketKey(userId, deviceId, sessionId, operation, tokenHash)

    const stored = await this.cacheService.get<IReauthTicketPayload>(exactKey)
    if (stored !== null) {
      this.assertTicketMatches(stored, expected)
      return
    }

    const unboundKey = this.reauthAnyTicketKey(userId, deviceId, sessionId, tokenHash)
    const unbound = await this.cacheService.take<IReauthTicketPayload>(unboundKey)
    if (unbound === null) {
      throw this.invalidReauthTicket()
    }

    this.assertTicketMatches(unbound, expected)

    const remaining = Math.ceil((unbound.expiresAt - Date.now()) / 1000)
    if (remaining <= 0) {
      throw this.invalidReauthTicket()
    }

    await this.cacheService.set(
      exactKey,
      { ...unbound, operation } satisfies IReauthTicketPayload,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: remaining },
    )
  }

  /**
   * 消费 ticket（`register/change-password` 的 finish 腿）。
   * `take` 是 Redis GETDEL：并发同票只有一方成功 —— 第二方拿到 null 即 40103。
   * 先按操作键取；未绑定票按「任何操作」键消费（旧客户端直接 finish 的兼容路径）。
   */
  async consumeReauthTicket(
    userId: string,
    deviceId: string,
    sessionId: string,
    operation: IAuthReauthOperation,
    token: string,
  ) {
    const expected = { userId, deviceId, sessionId, operation }
    const tokenHash = digest(token)
    const exactKey = this.reauthTicketKey(userId, deviceId, sessionId, operation, tokenHash)

    const taken = await this.cacheService.take<IReauthTicketPayload>(exactKey)
    if (taken !== null) {
      this.assertTicketMatches(taken, expected)
      return
    }

    const unbound = await this.cacheService.take<IReauthTicketPayload>(
      this.reauthAnyTicketKey(userId, deviceId, sessionId, tokenHash),
    )
    if (unbound === null) {
      throw this.invalidReauthTicket()
    }

    this.assertTicketMatches(unbound, expected)
  }

  private invalidReauthTicket() {
    // 与 OPAQUE 凭据失败同码：不向调用方区分「票据不存在 / 已消费 / 过期」。
    return new WalnutAdminExceptionInvalidCredential()
  }

  // ─── MFA_ENROLL 端口的窄转发（libs/identity 只认 identity.ports 的接口） ───────

  /** MFA 绑定 start 腿：只验不消费（首次调用会把未绑定票迁移到 mfa-enroll）。 */
  async assertEnrollTicket(
    userId: string,
    deviceId: string,
    sessionId: string,
    token: string,
  ): Promise<void> {
    await this.assertReauthTicket(
      userId,
      deviceId,
      sessionId,
      AUTH_REAUTH_OPERATION.MFA_ENROLL,
      token,
    )
  }

  /** MFA 绑定 finish 腿：GETDEL 原子消费（同一枚票只能完成一次绑定）。 */
  async consumeEnrollTicket(
    userId: string,
    deviceId: string,
    sessionId: string,
    token: string,
  ): Promise<void> {
    await this.consumeReauthTicket(
      userId,
      deviceId,
      sessionId,
      AUTH_REAUTH_OPERATION.MFA_ENROLL,
      token,
    )
  }

  /** 再认证第 1 腿：OPAQUE 旧口令交换的 start（scope=reauth，不签发 token） */
  async startReauth(
    userName: string,
    startLoginRequest: string,
    deviceId: string,
    em: EntityManager,
  ) {
    return this.opaqueCoreService.startLogin(userName, startLoginRequest, deviceId, em, 'reauth')
  }

  /** 再认证第 2 腿：验证旧口令 finish，成功即发放一次性 ticket（绑 sid + 目标操作） */
  async finishReauth(
    userId: string,
    userName: string,
    finishLoginRequest: string,
    deviceId: string,
    sessionId: string,
    operation: IAuthReauthOperation | undefined,
    em: EntityManager,
  ) {
    const verified = await this.opaqueCoreService.verifyLoginProof(
      userName,
      finishLoginRequest,
      deviceId,
      em,
      'reauth',
    )

    // 防止「用 A 的口令证明、给 B 发 ticket」：证明的用户必须就是 AT 的用户
    if (verified.userId !== userId) {
      throw this.invalidReauthTicket()
    }

    // 旧口令证明成功 = 账号可用性恢复：清 identifier 失败计数
    await this.clearLoginFailuresBestEffort(userName)

    return this.issueReauthTicket(userId, deviceId, sessionId, operation)
  }

  // ─── 再认证：OTP 通道（无口令 / 口令不可用的用户） ─────────────────────────

  /**
   * 解析用户本人**已绑定且已验证**的登录身份（按通道取身份行）。
   * 不接受调用方传 identifier：只发往账号上已存在的地址，避免把再认证端点变成
   * 任意地址的短信/邮件轰炸入口。
   */
  private async resolveVerifiedLoginIdentity(userId: string, type: IOtpType) {
    const identityType = identityTypeOfOtp(type)
    const identity = await this.userIdentityRepo.findByUserIdTypeAndPurpose(
      userId,
      identityType,
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
    )

    if (!isLoginIdentityUsable(identity, { requireVerified: true })) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.noVerifyMethodAvailable',
      })
    }

    const encrypted = await this.userIdentityRepo.getValueByUserIdTypeAndPurpose(
      userId,
      identityType,
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
    )
    if (encrypted === null || encrypted === undefined) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.noVerifyMethodAvailable',
      })
    }

    return this.userIdentitySharedService.decryptValue(encrypted)
  }

  async sendReauthOtp(userId: string, type: IOtpType, language: LocaleType) {
    const identifier = await this.resolveVerifiedLoginIdentity(userId, type)

    return this.otpSharedService.sendVerifyCode(
      type,
      identifier,
      language,
      userId,
      AUTH_OTP_PURPOSE.REAUTH,
    )
  }

  async verifyReauthOtp(
    userId: string,
    type: IOtpType,
    verifyCode: string,
    deviceId: string,
    sessionId: string,
    operation: IAuthReauthOperation | undefined,
  ) {
    const identifier = await this.resolveVerifiedLoginIdentity(userId, type)

    const ok = await this.otpSharedService.verifyCode(
      type,
      identifier,
      verifyCode,
      userId,
      AUTH_OTP_PURPOSE.REAUTH,
    )

    if (!ok) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' })
    }

    // OTP 再认证成功同样清计数（按 userId 取登录 userName，避免调用方自报）
    const user = await this.userRepo.findUserByUserId(userId)
    await this.clearLoginFailuresBestEffort(user?.userName)

    return this.issueReauthTicket(userId, deviceId, sessionId, operation)
  }

  // ─── 忘记口令（匿名 OTP → OPAQUE 重置） ────────────────────────────────────

  /**
   * 发送重置验证码。
   * 发送前校验：`user_identity` 必须存在且 `verified`，`sys_user` 必须存在且
   * `status=true`。任一不满足都**静默返回 true、不发码** —— 与登录 OTP 的发送口径一致，
   * 不把「该地址是否有账号」变成可枚举信号。
   */
  async sendResetCode(type: IOtpType, identifier: string, language: LocaleType) {
    // 与登录链同一规范化口径（BE-12）：邮箱大小写 / 空格、手机号 +86 等变体必须命中
    // 同一 identity，且 OTP 缓存键与发送 / 验证两端一致。
    const normalized = this.normalizeResetIdentifier(type, identifier)
    const user = await this.findResetTarget(type, normalized)

    if (user === null) {
      this.logger.warn(`Password reset code skipped: no active login identity for type ${type}`)
      return true
    }

    return this.otpSharedService.sendVerifyCode(
      type,
      normalized,
      language,
      user.id,
      AUTH_OTP_PURPOSE.PASSWORD_RESET,
    )
  }

  /**
   * 忘记口令第 1 腿：验码 + 生成 OPAQUE registrationResponse + 一次性 resetToken。
   * 身份不存在 / 被停用 / 未验证时抛 `verifyCodeError`（与错码同码），不额外泄露状态。
   */
  async startReset(
    type: IOtpType,
    identifier: string,
    verifyCode: string,
    registrationRequest: string,
  ) {
    const normalized = this.normalizeResetIdentifier(type, identifier)
    const user = await this.findResetTarget(type, normalized)

    if (user === null) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' })
    }

    const codeOk = await this.otpSharedService.verifyCode(
      type,
      normalized,
      verifyCode,
      user.id,
      AUTH_OTP_PURPOSE.PASSWORD_RESET,
    )

    if (!codeOk) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' })
    }

    const start = await this.opaqueCoreService.startRegister(user.userName!, registrationRequest)
    const resetToken = randomBytes(32).toString('hex')
    const tokenHash = digest(resetToken)

    // RESET-01：每个用户只保留一枚有效重置票 —— 签发新票前清掉上一枚（连同索引），
    // 避免多枚驻留 / 旧票在改密后仍可重放。
    await this.clearPreviousResetTokens(user.id)

    await this.cacheService.set(
      this.resetTokenKey(resetToken),
      { userId: user.id, identifier: normalized, type },
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: AUTH_PASSWORD_RESET_TOKEN_TTL_SECONDS },
    )
    await this.cacheService.set(this.resetTokenIndexKey(user.id), [tokenHash], {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: AUTH_PASSWORD_RESET_TOKEN_TTL_SECONDS,
    })

    // userName 必须回给客户端：OPAQUE 客户端 finishRegistration 的 `identifiers.client`
    // 要与服务端 `createRegistrationResponse` 的 userIdentifier 逐字一致。
    return {
      start,
      resetToken,
      userName: user.userName!,
      expiresIn: AUTH_PASSWORD_RESET_TOKEN_TTL_SECONDS,
    }
  }

  /**
   * 忘记口令第 2 腿：消费 resetToken → 写新口令 → 全端下线 + authzVersion INCR。
   * `AuthSignoutService` 的 `security-policy` 分支会 revoke 该用户全部 RT、删除全部
   * 会话键，并在提交前 bump authzVersion —— 这正是「重置后旧会话全部失效」的语义。
   */
  async finishReset(resetToken: string, registrationRecord: string, em: EntityManager) {
    const ticket = await this.cacheService.take<IPasswordResetTicketPayload>(
      this.resetTokenKey(resetToken),
    )

    if (ticket === null) {
      throw this.invalidReauthTicket()
    }

    // admin 找回链路只改写 admin realm 账号的 password identity：app realm 账号
    // （app-password-v1）一旦被 OPAQUE 格式覆盖，app 登录与会话全部失效。
    // BE-06：窗口期内 identity 被禁用 / 取消验证后也不得完成重置（与 start 同一判据）。
    const target = await this.findResetTarget(ticket.type, ticket.identifier, em)
    if (target === null || target.id !== ticket.userId) {
      throw new WalnutAdminExceptionInvalidCredential()
    }

    // RESET-01：成功消费后清掉该用户其余重置票（索引 + 各票键），避免旧票重放。
    await this.clearPreviousResetTokens(ticket.userId)

    // ① identity 写腿（含 authzVersion INCR）；② 全端下线（撤 RT + 清会话 +
    // 再次 INCR，幂等递增无副作用）。两步同 em：口令写失败则整体回滚。
    // 按 ticket.userId 定位（票绑定 userId），不再用 userName 回查。
    await this.opaqueCoreService.finishChangePassword(ticket.userId, registrationRecord, em)

    await this.signoutService.doSignout(
      ticket.userId,
      { trigger: 'security-policy', revokeReason: 'updatePass' },
      em,
    )

    this.logger.log(`Password reset completed for userId: ${ticket.userId}`)

    return true
  }

  private resetTokenKey(token: string) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_PASSWORD_RESET}:${digest(token)}`
  }

  /** 用户维度的重置票索引（值为 token digest 数组）；用于「一人一票」与成功后的清理 */
  private resetTokenIndexKey(userId: string) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_PASSWORD_RESET}:INDEX:${userId}`
  }

  /**
   * 清掉某用户上一枚重置票（索引 GETDEL + 逐键删除）。
   * best-effort：缓存删除失败不应让「签发新票 / 已完成的重置」变成 500 —— 旧票仍有
   * 600s TTL 自然回收，安全语义由「finish 时 userId 绑定 + 一次性 GETDEL」保证。
   */
  private async clearPreviousResetTokens(userId: string) {
    try {
      const previous = await this.cacheService.take<string[]>(this.resetTokenIndexKey(userId))
      if (Array.isArray(previous)) {
        await Promise.all(
          previous.map(async (tokenHash) => {
            await this.cacheService.del(
              `${WalnutAdminConstAppCacheKeys.AUTH_PASSWORD_RESET}:${tokenHash}`,
            )
          }),
        )
      }
    } catch (error) {
      this.logger.warn(
        `Failed to clear previous password reset tokens for userId ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  /** 找回标识规范化（与登录同源 adapter）：非法输入 → 40099 */
  private normalizeResetIdentifier(type: IOtpType, identifier: string) {
    return this.userIdentitySharedService.normalizeLoginValue(identityTypeOfOtp(type), identifier)
  }

  /**
   * 找可重置账号：identity 需 status/verified，user 需 status=true 且 admin realm；
   * 未命中返回 null（防枚举）。BE-12：与登录共用 findLoginIdentity（含 legacy 兼容）。
   */
  private async findResetTarget(type: IOtpType, normalizedIdentifier: string, em?: EntityManager) {
    const found = await this.userIdentitySharedService.findLoginIdentity(
      identityTypeOfOtp(type),
      normalizedIdentifier,
      em,
    )

    if (found === null || !isLoginIdentityUsable(found.identity, { requireVerified: true })) {
      return null
    }

    const user = await this.userRepo.findUserByUserId(found.identity.userId, em)
    if (!user || !user.status || user.realm !== Realm.ADMIN) return null

    return user
  }
}
