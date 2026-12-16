import type { IOtpType } from './const/otp.const'
// Note: IWalnutAdminOtpThrottleConfigProvider has been moved to global IWalnutAdminOtpThrottleConfigProvider
import { Injectable, Logger } from '@nestjs/common'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { toSettingBoolean } from '@walnut-server/const/app/setting'

@Injectable()
export class OtpSettingService {
  private readonly logger = new Logger(OtpSettingService.name)

  constructor(private readonly cacheAppSettingsService: AppTechCacheAppSettingsService) {}

  /**
   * Get throttle limit based on OTP type
   */
  async getThrottleLimit(type: IOtpType): Promise<number> {
    const config = await this.getConfig(type)
    const value = +config.sendLimit
    this.logger.log(`${type} send limit: ${value}`)
    return value
  }

  /**
   * Get throttle TTL based on OTP type
   */
  async getThrottleTtl(type: IOtpType): Promise<number> {
    const config = await this.getConfig(type)
    const value = +config.sendTtl
    this.logger.log(`${type} send TTL: ${value}`)
    return value
  }

  /**
   * Get verification code figure (length) based on OTP type
   */
  async getVerifyFigure(type: IOtpType): Promise<number> {
    const config = await this.getConfig(type)
    const value = +config.verifyFigure
    this.logger.log(`${type} verify figure: ${value}`)
    return value
  }

  /**
   * Get verification code TTL based on OTP type
   */
  async getVerifyTtl(type: IOtpType): Promise<number> {
    const config = await this.getConfig(type)
    const value = +config.verifyTtl
    this.logger.log(`${type} verify TTL: ${value}`)
    return value
  }

  /**
   * Get new user signup enabled based on OTP type
   */
  async getNewUserSignup(type: IOtpType): Promise<boolean> {
    const config = await this.getConfig(type)
    const value = toSettingBoolean(config.newUserSignup)
    this.logger.log(`${type} new user signup: ${value}`)
    return value
  }

  /**
   * admin realm 自动注册开关（`app.auth.<email|phone>.adminSignup`）。
   * 缺省 / 未配置一律视为 `false`：通道通用开关 `newUserSignup` 只开放 app realm
   * 自助注册；admin 新账号必须由运营显式打开本开关才允许经 OTP 建号（BE-02），
   * 且仍受端策略约束。
   */
  async getAdminSignupEnabled(type: IOtpType): Promise<boolean> {
    const config = (await this.getConfig(type)) as { adminSignup?: unknown }
    const value = toSettingBoolean(config.adminSignup)
    this.logger.log(`${type} admin signup: ${value}`)
    return value
  }

  /**
   * Get auth enabled based on OTP type
   */
  async getAuthEnabled(type: IOtpType): Promise<boolean> {
    const config = await this.getConfig(type)
    const value = toSettingBoolean(config.authEnable)
    this.logger.log(`${type} auth enabled: ${value}`)
    return value
  }

  /**
   * Get send enabled based on OTP type
   */
  async getSendEnabled(type: IOtpType): Promise<boolean> {
    const config = await this.getConfig(type)
    const value = toSettingBoolean(config.sendEnable)
    this.logger.log(`${type} send enabled: ${value}`)
    return value
  }

  /**
   * 通道日预算（`app.auth.*.dailyLimit`，0 = 不限）。**不能依赖默认对象兜底**：
   * `getSetting` 只 `JSON.parse` 缓存里的整段 JSON，旧行没有该字段时 `config.dailyLimit`
   * 是 `undefined`（`+undefined` 是 `NaN`）—— 必须显式 `Number.isFinite` + `> 0`。
   */
  async getDailyLimit(type: IOtpType): Promise<number> {
    const config = await this.getConfig(type)
    const value = +config.dailyLimit
    return Number.isFinite(value) && value > 0 ? value : 0
  }

  /**
   * Private method to get config based on type
   */
  private async getConfig(type: IOtpType) {
    if (type === 'email') {
      return this.cacheAppSettingsService.getAuthEmailConfig()
    } else {
      return this.cacheAppSettingsService.getAuthSmsConfig()
    }
  }
}
