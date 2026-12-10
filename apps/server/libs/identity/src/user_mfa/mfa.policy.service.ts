import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { AppTechCacheMfaService } from '@walnut-server/cache'
import { WalnutAdminExceptionMfaVerifyFailed } from '@walnut-server/exceptions/business/auth'
import { SysUserDeviceSharedService } from '../user_device/shared/user_device.shared.service'
import { SysUserMfaRepositoryService } from './repo/user_mfa.repo.service'

/**
 * MFA 凭据变更策略（P0-A，2026-12-10 安全复审）。
 *
 * 背景：generate/bind/unbind/register 都是 MFAFree 的自助端点 —— 只拿第一因子 AT 的
 * 攻击者可以「解绑已有 TOTP → 用自己的验证器重绑 → 拿 ticket」完成 MFA 绕过。
 *
 * 判据：
 * - 账号**尚未配置** MFA（`mfa_setup=false` 且无启用因子）→ 允许首次开启；
 * - 账号**已配置** MFA → 必须已有第二因子证明：本设备 `AUTH:MFA:VERIFIED` 缓存命中，
 *   或设备已是 trusted（trusted 只可能由真实因子验证写入）。否则 40115。
 *
 * 返回值 `firstSetup` 同时决定「是否签发 /auth/mfa/verify 的 ticket」：只有首次开启
 * 才签发；已配置账号的凭据变更不再产生新 ticket（ticket 只服务于首次绑定收尾）。
 */
@Injectable()
export class SysUserMfaPolicyService {
  constructor(
    private readonly sysUserMfaRepo: SysUserMfaRepositoryService,
    private readonly sysUserDeviceSharedService: SysUserDeviceSharedService,
    private readonly cacheMfaService: AppTechCacheMfaService,
  ) {}

  async assertCanManageFactors(
    userId: string,
    deviceId: string,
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
      this.cacheMfaService.getVerifiedCache(userId, deviceId),
      this.sysUserDeviceSharedService.getUserDeviceTrusted(userId, deviceId, em),
    ])

    if (!verified && !trusted) {
      throw new WalnutAdminExceptionMfaVerifyFailed()
    }

    return { firstSetup: false }
  }
}
