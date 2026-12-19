import { Injectable } from '@nestjs/common'

/**
 * TOTP 备用码重新生成的限流配置（全局 `WalnutAdminDecoratorThrottle` + 共享 Redis storage）。
 * 与再认证 / 设备登记同档：IP 维度 4 次 / 60s；账号维度由再认证票据 + 因子证明 + 已有
 * 登录锁定 / 风控兜底。
 */
@Injectable()
export class SysUserMfaBackupCodesSettingService implements IWalnutAdminThrottleConfigProvider {
  async getThrottleLimit() {
    return 4
  }

  async getThrottleTtl() {
    return 60
  }
}
