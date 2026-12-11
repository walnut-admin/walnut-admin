import { Injectable } from '@nestjs/common'

/**
 * 再认证（旧口令 OPAQUE 交换 start/finish）的限流配置。
 *
 * 复用 `@walnut-server/guards` 的 `WalnutAdminDecoratorThrottle` + 全局
 * `WalnutAdminGuardThrottler`（tracker = realIp），不新增限流框架：
 * - start/finish 是口令猜测面（每请求都跑一次 OPAQUE 验算），与设备/CAP 端点同档；
 * - 4 次 / 60s 与 `SysDeviceSettingService` 同口径；账号维度由
 *   `AUTH:USER:VERSION` / 登录锁定等其它腿兜底，这里只压 IP 侧暴力重放。
 *
 * 不放进 app 侧是因为 `WalnutAdminDecoratorThrottle` 的目标类必须能在
 * ModuleRef 里解析；`AuthPasswordModule` 已随 `AuthOpaqueUserModule` 进图。
 */
@Injectable()
export class AuthOpaqueReauthSettingService implements IWalnutAdminThrottleConfigProvider {
  async getThrottleLimit() {
    return 4
  }

  async getThrottleTtl() {
    return 60
  }
}
