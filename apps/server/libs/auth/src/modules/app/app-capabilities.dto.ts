import type {
  IWalnutAdminAppAuthCapabilities,
  IWalnutAdminAuthCapabilities,
  IWalnutAdminCarrierCapabilities,
  IWalnutAdminClientType,
  IWalnutAdminRealm,
} from '@walnut/contract'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { ClientType, Realm } from '@walnut/contract'

/**
 * `GET /auth/app/capabilities` 的 wire DTO（B2，B3 登录页消费）。
 *
 * 只回布尔值：通道开关 / 发送开关 / 供应商凭据是否就绪。**不含**标识、密钥、
 * 模板或供应商账号。`password` 为兼容形状，旧 app 口令硬切后恒为 false；
 * 统一 OPAQUE 能力由 `/auth/capabilities` 暴露。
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

/* ─────────────────── 统一能力探测（GET /auth/capabilities） ─────────────────── */

export class AuthCapabilitiesCarrierDTO implements IWalnutAdminCarrierCapabilities {
  constructor(partial: Partial<AuthCapabilitiesCarrierDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => ClientType, {})
  clientType: IWalnutAdminClientType

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { title: 'refresh token transport', enum: ['cookie', 'body'] },
  })
  refreshToken: IWalnutAdminCarrierCapabilities['refreshToken']

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'CAP solver capability', enum: ['cap-js', 'cap-wx'], nullable: true },
  })
  capSolver: IWalnutAdminCarrierCapabilities['capSolver']

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { title: 'request signing channel', enum: ['browser', 'session'] },
  })
  sign: IWalnutAdminCarrierCapabilities['sign']

  @WalnutAdminDecoratorFieldBoolean({ swaggerOptions: { title: 'has MFA factor UI' } })
  mfaFactorUi: boolean

  @WalnutAdminDecoratorFieldBoolean({ swaggerOptions: { title: 'has QR confirm UI' } })
  qrConfirmUi: boolean

  @WalnutAdminDecoratorFieldBoolean({ swaggerOptions: { title: 'has OPAQUE client runtime' } })
  opaqueClient: boolean
}

export class AuthCapabilitiesChannelEnabledDTO {
  constructor(partial: Partial<AuthCapabilitiesChannelEnabledDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({})
  enabled: boolean
}

export class AuthCapabilitiesOAuthProvidersDTO {
  constructor(partial: Partial<AuthCapabilitiesOAuthProvidersDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({})
  google: boolean

  @WalnutAdminDecoratorFieldBoolean({})
  github: boolean

  @WalnutAdminDecoratorFieldBoolean({})
  gitee: boolean
}

export class AuthCapabilitiesOAuthDTO {
  constructor(partial: Partial<AuthCapabilitiesOAuthDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({})
  enabled: boolean

  @WalnutAdminDecoratorFieldObject(AuthCapabilitiesOAuthProvidersDTO, {})
  providers: AuthCapabilitiesOAuthProvidersDTO
}

export class AuthCapabilitiesOtpDTO {
  constructor(partial: Partial<AuthCapabilitiesOtpDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldObject(AppAuthChannelCapabilityDTO, {})
  sms: AppAuthChannelCapabilityDTO

  @WalnutAdminDecoratorFieldObject(AppAuthChannelCapabilityDTO, {})
  email: AppAuthChannelCapabilityDTO
}

export class AuthCapabilitiesChannelsDTO {
  constructor(partial: Partial<AuthCapabilitiesChannelsDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldObject(AuthCapabilitiesOtpDTO, {})
  otp: AuthCapabilitiesOtpDTO

  @WalnutAdminDecoratorFieldObject(AuthCapabilitiesChannelEnabledDTO, {})
  opaque: AuthCapabilitiesChannelEnabledDTO

  @WalnutAdminDecoratorFieldObject(AuthCapabilitiesChannelEnabledDTO, {})
  qr: AuthCapabilitiesChannelEnabledDTO

  @WalnutAdminDecoratorFieldObject(AuthCapabilitiesOAuthDTO, {})
  oauth: AuthCapabilitiesOAuthDTO

  @WalnutAdminDecoratorFieldObject(AppAuthWechatCapabilityDTO, {})
  wechat: AppAuthWechatCapabilityDTO
}

export class AuthCapabilitiesRegistrationDTO {
  constructor(partial: Partial<AuthCapabilitiesRegistrationDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({})
  allowed: boolean

  @WalnutAdminDecoratorFieldEnum(() => Realm, {
    validateOptions: { optional: true },
    swaggerOptions: { nullable: true },
  })
  targetRealm: IWalnutAdminRealm | null

  @WalnutAdminDecoratorFieldEnum(() => Realm, { isArray: true })
  allowedRealms: readonly IWalnutAdminRealm[]
}

/** `GET /auth/capabilities` 响应 DTO：载体能力 + 通道可用性 + 注册摘要（纯布尔 / 枚举） */
export class AuthCapabilitiesDTO implements IWalnutAdminAuthCapabilities {
  constructor(partial: Partial<AuthCapabilitiesDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldObject(AuthCapabilitiesCarrierDTO, {})
  carrier: AuthCapabilitiesCarrierDTO

  @WalnutAdminDecoratorFieldObject(AuthCapabilitiesChannelsDTO, {})
  channels: AuthCapabilitiesChannelsDTO

  @WalnutAdminDecoratorFieldObject(AuthCapabilitiesRegistrationDTO, {})
  registration: AuthCapabilitiesRegistrationDTO
}
