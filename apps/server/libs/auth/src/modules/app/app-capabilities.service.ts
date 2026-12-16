import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type {
  IWalnutAdminAuthCapabilitiesSettings,
  IWalnutAdminAuthResolverPolicyInput,
} from '../admission/auth-policy.resolver'
import type { IOtpType } from '../otp/const/otp.const'
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { toSettingBoolean } from '@walnut-server/const/app/setting'
import { DefaultClientType, isWalnutAdminClientType, Realm } from '@walnut/contract'
import { resolveAuthCapabilities, toPolicySnapshot } from '../admission/auth-policy.resolver'
import { AuthClientPolicyService } from '../client/client-policy.service'
import { LoginIntentSettingService } from '../login-intent/login-intent.setting.service'
import { OtpSettingService } from '../otp/otp.setting.service'
import {
  AppAuthCapabilitiesDTO,
  AppAuthChannelCapabilityDTO,
  AppAuthOtpCapabilityDTO,
  AppAuthPasswordCapabilityDTO,
  AppAuthWechatCapabilityDTO,
  AuthCapabilitiesCarrierDTO,
  AuthCapabilitiesChannelEnabledDTO,
  AuthCapabilitiesChannelsDTO,
  AuthCapabilitiesDTO,
  AuthCapabilitiesOAuthDTO,
  AuthCapabilitiesOAuthProvidersDTO,
  AuthCapabilitiesOtpDTO,
  AuthCapabilitiesRegistrationDTO,
} from './app-capabilities.dto'

/**
 * app realm 登录能力探测（计划 §3.6 / §4.3）：通道开关来自 `app.auth.*`，
 * 供应商凭据只判存在性（`vendor.ali.OSS.id/secret`、`EMAIL_*`），**只回布尔**。
 * 旧 `password` 字段（app Argon2id）已硬切：仅保留兼容形状并恒返回 false；
 * 统一口令能力以 `/auth/capabilities` 的 OPAQUE（`app.auth.opaque`）为准。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md
 */
@Injectable()
export class AppAuthCapabilitiesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AppAuthCapabilitiesService.name)

  constructor(
    private readonly otpSettingService: OtpSettingService,
    private readonly appSettingsService: AppTechCacheAppSettingsService,
    private readonly configService: ConfigService,
    private readonly clientPolicyService: AuthClientPolicyService,
    private readonly loginIntentSettingService: LoginIntentSettingService,
  ) {}

  /**
   * 启动诊断（§8.3）：通道开着但供应商凭据缺失时 warn（不含密钥）。
   * 不阻断启动；放在 `onApplicationBootstrap`，等所有 `onModuleInit`（含 APP:SETTING
   * 预热）完成后再读，避免新库首启在预热前打 cache-missing 告警（AU-25）。
   */
  async onApplicationBootstrap(): Promise<void> {
    // 预热前/worker 未起时缓存为空是正常冷启动：跳过诊断，不触发 cache-missing 告警
    // （请求路径仍按 fail-closed 默认值）；缓存读取本身失败仍记录 warn。
    let cached: unknown
    try {
      cached = await this.appSettingsService.getAppSettings()
    } catch (error) {
      this.logger.warn(
        `[AppAuthCapabilities] settings cache read failed at startup; skipping capability diagnostic: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return
    }

    if (cached === null || cached === undefined) {
      this.logger.log(
        '[AppAuthCapabilities] settings cache not warmed yet; skipping startup capability diagnostic',
      )
      return
    }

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
    const [smsEnabled, smsSendEnabled, emailEnabled, emailSendEnabled, wechatConfig] =
      await Promise.all([
        this.otpSettingService.getAuthEnabled('sms'),
        this.otpSettingService.getSendEnabled('sms'),
        this.otpSettingService.getAuthEnabled('email'),
        this.otpSettingService.getSendEnabled('email'),
        this.appSettingsService.getAuthWechatConfig(),
      ])

    return new AppAuthCapabilitiesDTO({
      // 旧 app 账号密码（Argon2id / `/auth/app/password/*`）已硬切移除：兼容响应形状
      // 保留 `password` 字段但恒为 false；口令能力统一以 OPAQUE 为准（`/auth/capabilities`）。
      password: new AppAuthPasswordCapabilityDTO({ enabled: false }),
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

  /**
   * 统一能力探测（`GET /auth/capabilities`）：载体能力 + 通道公开可用性 +
   * 注册策略摘要；只消费开关 / 策略行的布尔与枚举，绝不返回账号 / 密钥 / 模板。
   */
  async getUnifiedCapabilities(clientTypeInput?: IWalnutAdminClientType) {
    const clientType = isWalnutAdminClientType(clientTypeInput)
      ? clientTypeInput
      : DefaultClientType

    const settings = await this.readCapabilitiesSettings()
    const [adminPolicy, appPolicy] = await Promise.all([
      this.readCapabilitiesPolicy(Realm.ADMIN, clientType),
      this.readCapabilitiesPolicy(Realm.APP, clientType),
    ])

    const unified = resolveAuthCapabilities({
      clientType,
      settings,
      policies: { admin: adminPolicy, app: appPolicy },
    })

    return new AuthCapabilitiesDTO({
      carrier: new AuthCapabilitiesCarrierDTO(unified.carrier),
      channels: new AuthCapabilitiesChannelsDTO({
        otp: new AuthCapabilitiesOtpDTO({
          sms: new AppAuthChannelCapabilityDTO(unified.channels.otp.sms),
          email: new AppAuthChannelCapabilityDTO(unified.channels.otp.email),
        }),
        opaque: new AuthCapabilitiesChannelEnabledDTO(unified.channels.opaque),
        qr: new AuthCapabilitiesChannelEnabledDTO(unified.channels.qr),
        oauth: new AuthCapabilitiesOAuthDTO({
          enabled: unified.channels.oauth.enabled,
          providers: new AuthCapabilitiesOAuthProvidersDTO(unified.channels.oauth.providers),
        }),
        wechat: new AppAuthWechatCapabilityDTO(unified.channels.wechat),
      }),
      registration: new AuthCapabilitiesRegistrationDTO(unified.registration),
    })
  }

  /** 汇总 app 设置（读取失败按通道关闭 fail-closed） */
  private async readCapabilitiesSettings(): Promise<IWalnutAdminAuthCapabilitiesSettings> {
    const fallback = <T>(value: T): T => value

    const safe = async <T>(read: () => Promise<T>, defaultValue: T): Promise<T> => {
      try {
        return await read()
      } catch (error) {
        this.logger.warn(
          `[AppAuthCapabilities] settings read failed (fail-closed): ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        return fallback(defaultValue)
      }
    }

    const [
      smsEnabled,
      smsSendEnabled,
      smsSignup,
      emailEnabled,
      emailSendEnabled,
      emailSignup,
      opaqueConfig,
      qrEnabled,
      wechatConfig,
      googleConfig,
      githubConfig,
      giteeConfig,
    ] = await Promise.all([
      safe(async () => this.otpSettingService.getAuthEnabled('sms'), false),
      safe(async () => this.otpSettingService.getSendEnabled('sms'), false),
      safe(async () => this.otpSettingService.getNewUserSignup('sms'), false),
      safe(async () => this.otpSettingService.getAuthEnabled('email'), false),
      safe(async () => this.otpSettingService.getSendEnabled('email'), false),
      safe(async () => this.otpSettingService.getNewUserSignup('email'), false),
      safe(async () => this.appSettingsService.getAuthOpaqueConfig(), {
        authEnable: 0,
        register: 0,
        forget: 0,
        change: 0,
      }),
      safe(async () => this.loginIntentSettingService.isQrEnabled(), false),
      safe(async () => this.appSettingsService.getAuthWechatConfig(), {
        authEnable: 0,
        newUserSignup: 1,
        loginLimit: 20,
        loginTtl: 60,
      }),
      safe(async () => this.appSettingsService.getAuthOAuthGoogleConfig(), {
        authEnable: 0,
        newUserSignup: 0,
      }),
      safe(async () => this.appSettingsService.getAuthOAuthGitHubConfig(), {
        authEnable: 0,
        newUserSignup: 0,
      }),
      safe(async () => this.appSettingsService.getAuthOAuthGiteeConfig(), {
        authEnable: 0,
        newUserSignup: 0,
      }),
    ])

    return {
      otp: {
        sms: {
          enabled: smsEnabled,
          sendEnabled: smsSendEnabled,
          configured: this.isConfigured('sms'),
          newUserSignup: smsSignup,
        },
        email: {
          enabled: emailEnabled,
          sendEnabled: emailSendEnabled,
          configured: this.isConfigured('email'),
          newUserSignup: emailSignup,
        },
      },
      opaque: { enabled: toSettingBoolean(opaqueConfig.authEnable) },
      qr: { enabled: qrEnabled },
      oauth: {
        providers: {
          google: toSettingBoolean(googleConfig.authEnable),
          github: toSettingBoolean(githubConfig.authEnable),
          gitee: toSettingBoolean(giteeConfig.authEnable),
        },
      },
      wechat: { enabled: toSettingBoolean(wechatConfig.authEnable) },
    }
  }

  /** 读 `(realm, clientType)` 策略行；未装配 / 抛错按 readFailed=true（fail-closed） */
  private async readCapabilitiesPolicy(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): Promise<IWalnutAdminAuthResolverPolicyInput> {
    try {
      const meta = await this.clientPolicyService.resolveWithMeta(realm, clientType)
      return { policy: toPolicySnapshot(meta.policy), readFailed: meta.readFailed }
    } catch (error) {
      this.logger.warn(
        `[AppAuthCapabilities] client policy read failed for ${realm}:${clientType}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return { policy: null, readFailed: true }
    }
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
