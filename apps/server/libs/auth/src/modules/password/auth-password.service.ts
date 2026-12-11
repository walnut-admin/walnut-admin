import type { LocaleType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IOtpType } from '../otp/const/otp.const'

import type { IWalnutAdminConstSysUserIdentityType } from '@walnut-server/identity'
import { createHash, randomBytes } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import {
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserRepositoryService,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut-server/identity'
import { AuthOpaqueCoreService } from '../opaque/core/opaque.core.service'
import { OtpSharedService } from '../otp/shared/otp.shared.service'
import { AuthSignoutService } from '../signout/signout.service'

/**
 * P1-9：敏感口令操作（OPAQUE register / change-password）的**再认证票据**与
 * 「忘记口令」自助重置的服务端编排。
 *
 * ## 为什么需要再认证票据
 *
 * OPAQUE 的 `register/*` 语义是「已登录用户补挂/替换登录口令」，但它本身只是**一次新
 * 注册**（`createRegistrationResponse` 不校验旧口令）。旧实现只凭 AT 就能替换口令 ——
 * 一枚短暂窃取的 AT 即可静默换掉口令并把原主锁在门外（AUTHZ-09）。这里把「再认证」
 * 拆成两条可验证的取得通道，并要求 register/change-password 的四个端点都带同一枚
 * 一次性 ticket：
 *
 * - `reauth/start|finish`：走 OPAQUE 旧口令交换（`scope='reauth'`，不签发 token），
 *   证明持有当前口令；
 * - `reauth/otp/send|verify`：向**本人已绑定且已验证**的邮箱/手机号发送验证码
 *   （purpose=`reauth`，userId 作用域），证明持有第二身份。
 *
 * ticket 是 32 字节随机串；Redis 键里只放它的 SHA-256（含 userId + deviceId），
 * TTL 300s，消费即删（`take` = GETDEL）。start 只验不消费，finish 原子消费。
 *
 * ## 忘记口令
 *
 * 匿名三步：`send`（**发送前**校验账号存在、状态可用、登录身份已验证；不存在时静默
 * 不发送，避免枚举）→ `start`（验码后发 OPAQUE registrationResponse + 一次性
 * resetToken）→ `finish`（消费 resetToken、写新口令、强制全端下线 + authzVersion INCR）。
 * 重置票据同样只存 SHA-256，TTL 600s。
 */
export const AUTH_REAUTH_TICKET_TTL_SECONDS = 300
export const AUTH_PASSWORD_RESET_TOKEN_TTL_SECONDS = 600

/** OTP purpose：与发送/校验两端一致，防止跨用途重放（P0-7 的 purpose 绑定） */
export const AUTH_OTP_PURPOSE = {
  LOGIN: 'login',
  REAUTH: 'reauth',
  PASSWORD_RESET: 'password-reset',
} as const

export type IAuthOtpPurpose = (typeof AUTH_OTP_PURPOSE)[keyof typeof AUTH_OTP_PURPOSE]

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
  ) {}

  // ─── 再认证票据（register / change-password） ───────────────────────────────

  private reauthTicketKey(userId: string, deviceId: string, tokenHash: string) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_REAUTH_TICKET}:${userId}:${deviceId}:${tokenHash}`
  }

  /**
   * 发放一次性 reauth ticket（旧口令或 OTP 证明通过后调用）。
   *
   * @returns 明文 ticket 只在本次响应出现一次；Redis 里只有 SHA-256。
   */
  async issueReauthTicket(userId: string, deviceId: string) {
    const token = randomBytes(32).toString('hex')

    await this.cacheService.set(
      this.reauthTicketKey(userId, deviceId, digest(token)),
      { userId, deviceId },
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: AUTH_REAUTH_TICKET_TTL_SECONDS },
    )

    return { reauthToken: token, expiresIn: AUTH_REAUTH_TICKET_TTL_SECONDS }
  }

  /**
   * 校验 ticket 仍有效（`register/change-password` 的 start 腿；**不消费**）。
   *
   * start 不消费、finish 消费：一次证明允许走完一条完整的 OPAQUE 注册流；start 失败
   * （例如客户端算错）时票据仍在 TTL 内，用户不必重新证明。
   */
  async assertReauthTicket(userId: string, deviceId: string, token: string) {
    const stored = await this.cacheService.get<unknown>(
      this.reauthTicketKey(userId, deviceId, digest(token)),
    )
    if (stored === null) {
      throw this.invalidReauthTicket()
    }
  }

  /**
   * 消费 ticket（`register/change-password` 的 finish 腿）。
   *
   * `take` 是 Redis GETDEL：并发同票只有一方成功 —— 第二方拿到 null 即 40103。
   */
  async consumeReauthTicket(userId: string, deviceId: string, token: string) {
    const stored = await this.cacheService.take<unknown>(
      this.reauthTicketKey(userId, deviceId, digest(token)),
    )
    if (stored === null) {
      throw this.invalidReauthTicket()
    }
  }

  private invalidReauthTicket() {
    // 与 OPAQUE 凭据失败同码：不向调用方区分「票据不存在 / 已消费 / 过期」。
    return new WalnutAdminExceptionInvalidCredential()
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

  /** 再认证第 2 腿：验证旧口令 finish，成功即发放一次性 ticket */
  async finishReauth(
    userId: string,
    userName: string,
    finishLoginRequest: string,
    deviceId: string,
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

    return this.issueReauthTicket(userId, deviceId)
  }

  // ─── 再认证：OTP 通道（无口令 / 口令不可用的用户） ─────────────────────────

  /**
   * 解析用户本人**已绑定且已验证**的登录身份（按通道取身份行）。
   *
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

    if (!identity || !identity.verified || !identity.status) {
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

  async verifyReauthOtp(userId: string, type: IOtpType, verifyCode: string, deviceId: string) {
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

    return this.issueReauthTicket(userId, deviceId)
  }

  // ─── 忘记口令（匿名 OTP → OPAQUE 重置） ────────────────────────────────────

  /**
   * 发送重置验证码。
   *
   * 发送前校验（P1-9）：`user_identity` 必须存在且 `verified`，`sys_user` 必须存在且
   * `status=true`。任一不满足都**静默返回 true、不发码** —— 与登录 OTP 的发送口径一致，
   * 不把「该地址是否有账号」变成可枚举信号。
   */
  async sendResetCode(type: IOtpType, identifier: string, language: LocaleType) {
    const user = await this.findResetTarget(type, identifier)

    if (user === null) {
      this.logger.warn(`Password reset code skipped: no active login identity for type ${type}`)
      return true
    }

    return this.otpSharedService.sendVerifyCode(
      type,
      identifier,
      language,
      user.id,
      AUTH_OTP_PURPOSE.PASSWORD_RESET,
    )
  }

  /**
   * 忘记口令第 1 腿：验码 + 生成 OPAQUE registrationResponse + 一次性 resetToken。
   *
   * 身份不存在 / 被停用 / 未验证时抛 `verifyCodeError`（与错码同码），不额外泄露状态。
   */
  async startReset(
    type: IOtpType,
    identifier: string,
    verifyCode: string,
    registrationRequest: string,
  ) {
    const user = await this.findResetTarget(type, identifier)

    if (user === null) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' })
    }

    const codeOk = await this.otpSharedService.verifyCode(
      type,
      identifier,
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
      { userId: user.id, identifier, type },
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
   *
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

    const user = await this.userRepo.findUserByUserId(ticket.userId, em)
    if (!user || !user.status) {
      throw new WalnutAdminExceptionInvalidCredential()
    }

    // RESET-01：成功消费后清掉该用户其余重置票（索引 + 各票键），避免旧票重放。
    await this.clearPreviousResetTokens(ticket.userId)

    // ① identity 写腿（含 authzVersion INCR，P0-2）；② 全端下线（撤 RT + 清会话 +
    //    再次 INCR，幂等递增无副作用）。两步同 em：口令写失败则整体回滚。
    // P1（架构复审）：按 ticket.userId 定位（票绑定 userId），不再用 userName 回查。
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
   *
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

  /**
   * 按 (channel, identifier) 找可重置的账号：登录身份存在 + verified + status，
   * 且账号存在 + status=true。未命中返回 null（调用方决定静默或统一错误码）。
   */
  private async findResetTarget(type: IOtpType, identifier: string) {
    const valueHash = this.userIdentitySharedService.generateValueHash(identifier)

    const identity = await this.userIdentityRepo.findByValueHash(
      identityTypeOfOtp(type),
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      valueHash,
    )

    if (!identity || !identity.verified || !identity.status) return null

    const user = await this.userRepo.findUserByUserId(identity.userId)
    if (!user || !user.status) return null

    return user
  }
}
