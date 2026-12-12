import type { IOtpType } from '../otp/const/otp.const'
import { Injectable, Logger, OnModuleInit } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { toSettingBoolean } from '@walnut-server/const/app/setting'
import { OtpSettingService } from '../otp/otp.setting.service'
import {
  AppAuthCapabilitiesDTO,
  AppAuthChannelCapabilityDTO,
  AppAuthOtpCapabilityDTO,
  AppAuthPasswordCapabilityDTO,
  AppAuthWechatCapabilityDTO,
} from './app-capabilities.dto'

/**
 * app realm 登录能力探测（计划 §3.6 / §4.3）：通道开关来自 `app.auth.*`，
 * 供应商凭据只判存在性（`vendor.ali.OSS.id/secret`、`EMAIL_*`），**只回布尔**。
 * `password` 读 `app.auth.password.authEnable`（B4），不伪造第二套开关。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md
 */
@Injectable()
export class AppAuthCapabilitiesService implements OnModuleInit {
  private readonly logger = new Logger(AppAuthCapabilitiesService.name)

  constructor(
    private readonly otpSettingService: OtpSettingService,
    private readonly appSettingsService: AppTechCacheAppSettingsService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * 启动诊断（§8.3）：通道开着但供应商凭据缺失时 warn（不含密钥）。
   * 不阻断启动 —— capabilities 的 `configured=false` 让客户端提前提示。
   */
  async onModuleInit(): Promise<void> {
    for (const type of ['sms', 'email'] as const) {
      try {
        const [enabled, sendEnabled] = await Promise.all([
          this.otpSettingService.getAuthEnabled(type),
          this.otpSettingService.getSendEnabled(type),
        ])

        if ((enabled || sendEnabled) && !this.isConfigured(type)) {
          this.logger.warn(
            `[AppAuthCapabilities] ${type} OTP is enabled but the provider credentials are missing; ` +
              `capabilities will report configured=false`,
          )
        }
      } catch (error) {
        this.logger.warn(
          `[AppAuthCapabilities] startup capability check failed for ${type}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
  }

  async getCapabilities(): Promise<AppAuthCapabilitiesDTO> {
    const [
      smsEnabled,
      smsSendEnabled,
      emailEnabled,
      emailSendEnabled,
      wechatConfig,
      passwordConfig,
    ] = await Promise.all([
      this.otpSettingService.getAuthEnabled('sms'),
      this.otpSettingService.getSendEnabled('sms'),
      this.otpSettingService.getAuthEnabled('email'),
      this.otpSettingService.getSendEnabled('email'),
      this.appSettingsService.getAuthWechatConfig(),
      this.appSettingsService.getAuthPasswordConfig(),
    ])

    return new AppAuthCapabilitiesDTO({
      password: new AppAuthPasswordCapabilityDTO({
        enabled: toSettingBoolean(passwordConfig.authEnable),
      }),
      otp: new AppAuthOtpCapabilityDTO({
        sms: new AppAuthChannelCapabilityDTO({
          enabled: smsEnabled,
          sendEnabled: smsSendEnabled,
          configured: this.isConfigured('sms'),
        }),
        email: new AppAuthChannelCapabilityDTO({
          enabled: emailEnabled,
          sendEnabled: emailSendEnabled,
          configured: this.isConfigured('email'),
        }),
      }),
      wechat: new AppAuthWechatCapabilityDTO({
        enabled: toSettingBoolean(wechatConfig.authEnable),
        legacy: true,
      }),
    })
  }

  /** 供应商凭据是否就绪（存在性判断，不回值、不读模板配置） */
  private isConfigured(type: IOtpType): boolean {
    if (type === 'sms') {
      const id = this.configService.get<string>('vendor.ali.OSS.id')
      const secret = this.configService.get<string>('vendor.ali.OSS.secret')
      return (
        typeof id === 'string' &&
        id.trim() !== '' &&
        typeof secret === 'string' &&
        secret.trim() !== ''
      )
    }

    const host = this.configService.get<string>('email.host')
    const user = this.configService.get<string>('email.auth.user')
    const from = this.configService.get<string>('email.defaults.from.address')

    return (
      typeof host === 'string' &&
      host.trim() !== '' &&
      typeof user === 'string' &&
      user.trim() !== '' &&
      typeof from === 'string' &&
      from.trim() !== ''
    )
  }
}
