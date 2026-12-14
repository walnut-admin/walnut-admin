import type { IWalnutAdminConstAppSettingAuthWechatKeys } from '@walnut-server/const/app/setting'
import { Injectable } from '@nestjs/common'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { toSettingBoolean } from '@walnut-server/const/app/setting'

/**
 * 小程序微信通道的开关 / 限流读数（`app.auth.wechat`）。
 *
 * `getThrottleLimit` / `getThrottleTtl` 同时是 `@WalnutAdminDecoratorThrottle(WechatSettingService)`
 * 的目标方法（与 OTP 的 OtpSettingService 同款），所以命名不能改。
 */
@Injectable()
export class WechatSettingService {
  constructor(private readonly cacheAppSettingsService: AppTechCacheAppSettingsService) {}

  private async getConfig(): Promise<IWalnutAdminConstAppSettingAuthWechatKeys> {
    return this.cacheAppSettingsService.getAuthWechatConfig()
  }

  /** 通道总开关（默认 0 = 关闭；关闭时端点受控 50301） */
  async isAuthEnabled(): Promise<boolean> {
    const config = await this.getConfig()
    return toSettingBoolean(config.authEnable)
  }

  /** 手机号验证后是否允许新建 app 用户（默认 1；不影响已有账号登录） */
  async isNewUserSignupEnabled(): Promise<boolean> {
    const config = await this.getConfig()
    return toSettingBoolean(config.newUserSignup)
  }

  async getThrottleLimit(): Promise<number> {
    const config = await this.getConfig()
    const value = Number(config.loginLimit)
    return Number.isFinite(value) && value > 0 ? value : 20
  }

  async getThrottleTtl(): Promise<number> {
    const config = await this.getConfig()
    const value = Number(config.loginTtl)
    return Number.isFinite(value) && value > 0 ? value : 60
  }
}
