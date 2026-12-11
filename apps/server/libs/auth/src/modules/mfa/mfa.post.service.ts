import type { IIdentityMfaPostVerification } from '@walnut-server/identity'
import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { AppTechCacheMfaService } from '@walnut-server/cache'
import { registerAfterCommitHook } from '@walnut-server/db'
import { SysUserDeviceSharedService } from '@walnut-server/identity'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'
import { AuthRefreshSharedService } from '../refresh/shared/refresh.shared.service'

@Injectable()
/** 批 6：implements 是端口绑定的编译期守护（libs/identity 只认端口）。 */
export class AuthMfaPostVerificationService implements IIdentityMfaPostVerification {
  constructor(
    private readonly sysUserDeviceSharedService: SysUserDeviceSharedService,
    private readonly cacheMfaService: AppTechCacheMfaService,
    private readonly authRefreshSharedService: AuthRefreshSharedService,
    private readonly authAuditService: AuthAuditService,
  ) {}

  /**
   * @description handle post verification for mfa
   * @param trusted - whether device is trusted
   * @param jti - jwt id
   * @param sessionId - session id
   * @param userId - user id
   * @param deviceId - device id
   * @param em - PG 事务句柄（B7b 归一：user/refresh 写腿同为 PG，单句柄）
   */
  async handlePostVerification(
    trusted: boolean,
    jti: string,
    sessionId: string,
    userId: string,
    deviceId: string,
    em?: EntityManager,
  ) {
    // update user device trusted status
    // （B7c 归一：trusted 写腿收进同一 PG 事务 —— 与 verify 后的 refresh 轮换同提交/同回滚）
    //
    // P0-1：`trusted=false` **不写设备信任** —— 旧实现无条件把客户端传入值写进
    // `sys_user.device.trusted`（false 还会顺手清掉既有信任）。这里的语义拆开：
    // - trusted=true：本次第二因子证明成功 ⇒ 设备信任 30 天（新 AT 的 mfaVerified=true）；
    // - trusted=false：只写短 TTL 的 verified 缓存（下面），设备信任保持原状。
    if (trusted) {
      await this.sysUserDeviceSharedService.updateTrustedStatusForUserDevice(
        userId,
        deviceId,
        true,
        em,
      )
    }

    // set temporary cache for guard use (out of transaction)
    // P0-1：缓存 TTL = AT（不再等于 RT，也不在 refresh 链 touch）
    registerAfterCommitHook(async () => {
      await this.cacheMfaService.setVerifiedCache(userId, deviceId)
    })

    // revoke-and-insert（2026-10-27）：轮换返回 { accessToken, jti } —— jti 是新 RT 行
    // 的 jti，必须逐层透传给 verify controller 回种 RT_JTI cookie（旧 jti 行已撤销，
    // 不回种新 jti 客户端下次 refresh 必 40102）
    //
    // RT-01（2026-12-11 安全复审）：本链只有 AT、没有 RT 签名 —— 把 AT 的 userId 作为
    // 期望归属传给轮换（行上 userId/deviceId 不一致 → 40102，legacy sid NULL → 40101），
    // 否则「A 的 AT + B 的 jti」可换出 B 的 AT。
    const rotated = await this.authRefreshSharedService.getNewAccessToken(
      jti,
      deviceId,
      sessionId,
      em,
      { userId },
    )

    // P2-6：第二因子验证通过（step-up）；放在轮换成功之后，失败不产生成功事件
    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.MFA_VERIFY,
      outcome: 'success',
      userId,
      deviceId,
      sessionId,
      reason: trusted ? 'trusted-device' : 'session-verified',
    })

    return rotated
  }
}
