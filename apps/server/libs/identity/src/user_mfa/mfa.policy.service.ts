import type { EntityManager } from 'typeorm'
import type { IIdentityMfaEnrollProof } from '../identity.ports'
import { Inject, Injectable } from '@nestjs/common'
import { AppTechCacheMfaService } from '@walnut-server/cache'
import { WalnutAdminExceptionMfaVerifyFailed } from '@walnut-server/exceptions/business/auth'
import { WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF } from '../identity.ports'
import { SysUserDeviceSharedService } from '../user_device/shared/user_device.shared.service'
import { SysUserMfaRepositoryService } from './repo/user_mfa.repo.service'

/**
 * MFA 凭据变更策略。
 * - 未配置（无启用因子）：允许首次开启；
 * - 已配置：必须本设备 `AUTH:MFA:VERIFIED` 或 trusted，否则 40115；
 * - `firstSetup` 决定是否签发 /auth/mfa/verify ticket（仅首次开启）。
 * 绑定/换绑统一先验 MFA_ENROLL 再认证 ticket：`enabledTypeCount===0` 可能是备用码
 * 耗尽后的脏状态，不能单独放行；`assertCanEnrollFactors` 先验票再走上述判据。
 */

/** 绑定/换绑端点从 AT 与请求体收拢的再认证材料（会话 id + 一次性 ticket） */
export interface IIdentityMfaEnrollInput {
  reauthToken: string
  sessionId: string
}

@Injectable()
export class SysUserMfaPolicyService {
  constructor(
    private readonly sysUserMfaRepo: SysUserMfaRepositoryService,
    private readonly sysUserDeviceSharedService: SysUserDeviceSharedService,
    private readonly cacheMfaService: AppTechCacheMfaService,
    @Inject(WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF)
    private readonly enrollProof: IIdentityMfaEnrollProof,
  ) {}

  /**
   * 绑定 / 换绑（generate / bind / register options / register verify）的入口判据。
   * `mode='assert'` 用于 start 腿（只验不消费，客户端算错可重试）；
   * `mode='consume'` 用于 finish 腿（GETDEL 原子消费）。
   */
  async assertCanEnrollFactors(
    userId: string,
    deviceId: string,
    sessionId: string,
    reauthToken: string,
    mode: 'assert' | 'consume',
    em?: EntityManager,
  ): Promise<{ firstSetup: boolean }> {
    if (mode === 'consume') {
      await this.enrollProof.consumeEnrollTicket(userId, deviceId, sessionId, reauthToken)
    } else {
      await this.enrollProof.assertEnrollTicket(userId, deviceId, sessionId, reauthToken)
    }

    return this.assertCanManageFactors(userId, deviceId, sessionId, em)
  }

  /**
   * 因子管理（解绑 / 停用 / 列表）的既有因子证明：已配置账号必须当前会话
   * `AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>` 已验证，或设备被信任。
   * 不能按设备级聚合（同设备另一会话的验证结果不能借给当前 sid），与 MFA guard
   * 的会话级判据保持一致；缺少 sid 时视为未验证（仅 trusted 设备可放行）。
   */
  async assertCanManageFactors(
    userId: string,
    deviceId: string,
    sessionId: string,
    em?: EntityManager,
  ): Promise<{ firstSetup: boolean }> {
    const enabledTypeCount = await this.sysUserMfaRepo.countEnabledMfaTypesByUserId(userId, em)
    // 判据以**启用中的因子行**为准：`sys_user.mfa_setup` 是派生标志，脏数据（true 但零因子）
    // 若也要求证明，会把用户锁死在「无因子可证明」的死胡同。有因子才存在可被绕过的凭据。
    const configured = enabledTypeCount > 0

    if (!configured) {
      return { firstSetup: true }
    }

    const [verified, trusted] = await Promise.all([
      sessionId === ''
        ? Promise.resolve(null)
        : this.cacheMfaService.getVerifiedCache(userId, deviceId, sessionId),
      this.sysUserDeviceSharedService.getUserDeviceTrusted(userId, deviceId, em),
    ])

    if (!verified && !trusted) {
      throw new WalnutAdminExceptionMfaVerifyFailed()
    }

    return { firstSetup: false }
  }
}
