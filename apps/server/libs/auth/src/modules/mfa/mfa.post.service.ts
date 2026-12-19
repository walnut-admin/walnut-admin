import type {
  IIdentityMfaPostVerification,
  IIdentityMfaVerificationFactor,
} from '@walnut-server/identity'
import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { AppTechCacheMfaService } from '@walnut-server/cache'
import { registerAfterCommitHook } from '@walnut-server/db'
import { SysUserDeviceSharedService } from '@walnut-server/identity'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'
import { AuthRefreshSharedService } from '../refresh/shared/refresh.shared.service'

@Injectable()
/** implements 是端口绑定的编译期守护（libs/identity 只认端口）。*/
export class AuthMfaPostVerificationService implements IIdentityMfaPostVerification {
  constructor(
    private readonly sysUserDeviceSharedService: SysUserDeviceSharedService,
    private readonly cacheMfaService: AppTechCacheMfaService,
    private readonly authRefreshSharedService: AuthRefreshSharedService,
    private readonly authAuditService: AuthAuditService,
  ) {}

  /**
   * MFA 通过后的 step-up：写设备信任 / verified 缓存并轮换 RT。
   * `trusted=false` 不写设备信任；`em` 为 PG 事务句柄（user/refresh 写腿同库单句柄）。
   */
  async handlePostVerification(
    trusted: boolean,
    jti: string,
    sessionId: string,
    userId: string,
    deviceId: string,
    em?: EntityManager,
    factor?: IIdentityMfaVerificationFactor,
  ) {
    // trusted 写腿收进同一 PG 事务（与刷新轮换同提交/回滚）。`trusted=false` 不写设备信任
    // （旧实现会清掉既有信任）；只有 trusted=true 的本次第二因子证明才授予 30 天设备信任
    // （新 AT 的 mfaVerified=true），false 只写短 TTL 的 verified 缓存。
    if (trusted) {
      await this.sysUserDeviceSharedService.updateTrustedStatusForUserDevice(
        userId,
        deviceId,
        true,
        em,
      )
    }

    // set temporary cache for guard use (out of transaction)
    // 缓存 TTL = AT（不再等于 RT，也不在 refresh 链 touch）；键含 sid ——
    // 一次 MFA 证明只对完成证明的会话生效，同设备另一端不会直接通过。
    registerAfterCommitHook(async () => {
      await this.cacheMfaService.setVerifiedCache(userId, deviceId, sessionId)
    })

    // 轮换返回 { accessToken, jti }；jti 是新 RT 行，必须透传给 controller 回种 RT_JTI
    // cookie（旧行已撤销，不回种则下次 refresh 必 40102）。本链只有 AT：把 AT 的 userId
    // 作为期望归属传入（不一致 → 40102，legacy sid NULL → 40101），防用别人的 jti 轮换。
    const rotated = await this.authRefreshSharedService.getNewAccessToken(
      jti,
      deviceId,
      sessionId,
      em,
      { userId },
    )

    // 第二因子验证通过（step-up）；放在轮换成功之后，失败不产生成功事件
    const auditFactor = factor ?? 'unknown'
    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.MFA_VERIFY,
      outcome: 'success',
      userId,
      deviceId,
      sessionId,
      reason: trusted ? 'trusted-device' : 'session-verified',
      // 审计归因：此前只能从请求路径区分 TOTP / WebAuthn / 备用码；因子不是敏感值。
      factor: auditFactor,
      meta: { factor: auditFactor },
    })

    return rotated
  }
}
