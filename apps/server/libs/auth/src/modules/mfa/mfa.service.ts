import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { AppTechCacheMfaService } from '@walnut-server/cache'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionMfaVerifyFailed } from '@walnut-server/exceptions/business/auth'
import { SysUserMfaSharedService, SysUserSharedService } from '@walnut-server/identity'
import { AuthMfaVerifyDTO } from './mfa.dto'
import { AuthMfaPostVerificationService } from './mfa.post.service'

/**
 * mfa 状态读写腿（sys_user_mfa）与 user.mfaSetup 写腿、refresh 轮换
 * 同为 PG —— 双句柄（em + dbSession）收成单 em。
 * `verifyMfaStatus` 不再以「用户登记过 MFA 类型」作为放行判据 ——
 * 那是账号属性，不是本次请求的第二因子证明。真正的证明只有一条：TOTP 绑定 /
 * WebAuthn 注册成功后签发的**一次性短时 ticket**（键含 userId+deviceId+sessionId，
 * 原子 GETDEL 消费）。没有 ticket = 只有第一因子 = 40115。
 */
@Injectable()
export class AuthMfaService {
  constructor(
    private readonly sysUserSharedService: SysUserSharedService,
    private readonly sysUserMfaDeviceSharedService: SysUserMfaSharedService,
    private readonly authMfaPostVerificationService: AuthMfaPostVerificationService,
    private readonly cacheMfaService: AppTechCacheMfaService,
  ) {}

  /**
   * @description get mfa available methods for user
   */
  async getMfaStatus(userId: string, deviceId: string, em?: EntityManager) {
    return this.sysUserMfaDeviceSharedService.getCurrentUserMfaSetupStatus(userId, deviceId, em)
  }

  /**
   * @description 第二因子证明 + 设备信任声明
   * 调用前置：TOTP/WebAuthn 的自助绑定或登录验证已成功，并在成功路径写入了
   * `AUTH:MFA:TICKET:<userId>:<deviceId>:<sessionId>`（120s，一次性）。
   * 本方法先原子消费 ticket —— 缺失/已用过 → 40115（客户端转 MfaVerified 页输入码）。
   */
  async verifyMfaStatus(
    jti: string,
    dto: AuthMfaVerifyDTO,
    userId: string,
    sessionId: string,
    deviceId: string,
    em?: EntityManager,
  ) {
    // 票据同时携带因子标签（TOTP / WebAuthn 绑定成功后签发），用于 mfa_verify 审计归因。
    const proof = await this.cacheMfaService.consumeVerificationTicketProof(
      userId,
      deviceId,
      sessionId,
    )

    if (!proof) {
      throw new WalnutAdminExceptionMfaVerifyFailed()
    }

    // 就绪判据是用户维度（类型集合跨设备去重），deviceId 只用于后续 post-verification
    const verified = await this.sysUserMfaDeviceSharedService.getIsCurrentUserMfaVerified(
      userId,
      em,
    )

    if (!verified) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.mfa.verifyFail' })
    }

    // update user mfa setup status
    await this.sysUserSharedService.updateMfaStatus(userId, verified, em)

    // post verification
    return this.authMfaPostVerificationService.handlePostVerification(
      dto.trusted,
      jti,
      sessionId,
      userId,
      deviceId,
      em,
      proof.factor,
    )
  }
}
