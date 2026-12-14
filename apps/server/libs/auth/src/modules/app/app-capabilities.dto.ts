import type { IWalnutAdminAppAuthCapabilities } from '@walnut/contract'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldObject,
} from '@walnut-server/decorators/field'

/**
 * `GET /auth/app/capabilities` 的 wire DTO（B2，B3 登录页消费）。
 *
 * 只回布尔值：通道开关 / 发送开关 / 供应商凭据是否就绪。**不含**标识、密钥、
 * 模板或供应商账号。`password` 来自 `app.auth.password.authEnable`（B4 起）。
 */
export class AppAuthChannelCapabilityDTO {
  constructor(partial: Partial<AppAuthChannelCapabilityDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({})
  enabled: boolean

  @WalnutAdminDecoratorFieldBoolean({})
  sendEnabled: boolean

  @WalnutAdminDecoratorFieldBoolean({})
  configured: boolean
}

export class AppAuthOtpCapabilityDTO {
  constructor(partial: Partial<AppAuthOtpCapabilityDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldObject(AppAuthChannelCapabilityDTO, {})
  sms: AppAuthChannelCapabilityDTO

  @WalnutAdminDecoratorFieldObject(AppAuthChannelCapabilityDTO, {})
  email: AppAuthChannelCapabilityDTO
}

export class AppAuthPasswordCapabilityDTO {
  constructor(partial: Partial<AppAuthPasswordCapabilityDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({})
  enabled: boolean
}

export class AppAuthWechatCapabilityDTO {
  constructor(partial: Partial<AppAuthWechatCapabilityDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({})
  enabled: boolean

  /** 基础 openid 登录是 legacy 能力（开关控制），响应恒带 `legacy: true` */
  @WalnutAdminDecoratorFieldBoolean({})
  legacy: true
}

export class AppAuthCapabilitiesDTO implements IWalnutAdminAppAuthCapabilities {
  constructor(partial: Partial<AppAuthCapabilitiesDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldObject(AppAuthPasswordCapabilityDTO, {})
  password: AppAuthPasswordCapabilityDTO

  @WalnutAdminDecoratorFieldObject(AppAuthOtpCapabilityDTO, {})
  otp: AppAuthOtpCapabilityDTO

  @WalnutAdminDecoratorFieldObject(AppAuthWechatCapabilityDTO, {})
  wechat: AppAuthWechatCapabilityDTO
}
