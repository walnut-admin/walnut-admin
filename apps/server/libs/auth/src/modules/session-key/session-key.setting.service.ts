import { Injectable } from '@nestjs/common'

/**
 * `/auth/session-key/*` 生命周期端点（**仅** challenge / register / rotate）的前置限流配置。
 *
 * 与 R2-B 的设备 RSA 挑战限流（`SecuritySignSettingService`）相互独立：Throttler 键含 handler
 * 与 tracker（`req.realIp`），每个 handler 各有独立桶。值参考 ADR 0055 §4.8 的候选区间：
 * 正常客户端登录后只调用 1 次 challenge + 1 次 register，20 次 / 60s / IP 容忍重试与共享出口；
 * 超限统一 42900 + Retry-After（动态 ttl 同步 blockDuration）。
 * `status`（只读、廉价）与 `DELETE` revoke 不挂本桶（V3R-07）：前者留给全局 Throttler，
 * 后者是救急自救动作 —— 不能被 20/60s 桶挡住；decorator 只挂在三个方法上，不挂在类上。
 */
@Injectable()
export class SecuritySessionKeySettingService implements IWalnutAdminThrottleConfigProvider {
  static readonly LIFECYCLE_THROTTLE_LIMIT = 20
  static readonly LIFECYCLE_THROTTLE_TTL_SECONDS = 60

  async getThrottleLimit() {
    return SecuritySessionKeySettingService.LIFECYCLE_THROTTLE_LIMIT
  }

  async getThrottleTtl() {
    return SecuritySessionKeySettingService.LIFECYCLE_THROTTLE_TTL_SECONDS
  }
}
