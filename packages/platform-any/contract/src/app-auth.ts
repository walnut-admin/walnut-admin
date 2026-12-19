import type { IWalnutAdminCarrierCapabilities, IWalnutAdminRealm } from './auth-policy'

/**
 * app realm 登录能力探测（`GET /auth/app/capabilities`）的 wire 形状。
 * 只回布尔值与通道配置状态，**不回**任何标识、密钥、模板或供应商账号。
 * 消费方是小程序登录页：`enabled && sendEnabled && configured` 才展示对应输入卡片；
 * 探测失败时 UI fail-open（不隐藏 OTP，由服务端 50301 / 42901 兜底）。
 * 开关真源（server）：`app.auth.phone` / `app.auth.email` / `app.auth.wechat`；
 * `configured` 只看供应商凭据是否存在（短信 `vendor.ali.OSS.id/secret`，邮件
 * `EMAIL_HOST` / `EMAIL_AUTH_USER` / `EMAIL_FROM_ADDRESS`）。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §3.6
 */
export interface IWalnutAdminAppAuthChannelCapability {
  /** 通道开关（`authEnable`） */
  enabled: boolean
  /** 发送开关（`sendEnable`）；`enabled` 为 false 时无意义 */
  sendEnabled: boolean
  /** 供应商凭据是否就绪（只回布尔，不回值） */
  configured: boolean
}

export interface IWalnutAdminAppAuthCapabilities {
  /** 旧 app 账号密码（Argon2id 已硬切移除；兼容字段恒 false；口令统一以 OPAQUE 为准） */
  password: { enabled: boolean }
  otp: {
    sms: IWalnutAdminAppAuthChannelCapability
    email: IWalnutAdminAppAuthChannelCapability
  }
  /** 基础 openid 登录（legacy，开关控制） */
  wechat: { enabled: boolean; legacy: true }
}

/** 统一能力探测的 OAuth provider 开关摘要（只回布尔值） */
export interface IWalnutAdminAuthCapabilitiesOAuthProviders {
  google: boolean
  github: boolean
  gitee: boolean
}

/**
 * 统一能力探测（`GET /auth/capabilities`）的 wire 形状：
 * 载体能力 + 通道可用性 + 注册策略摘要；只回布尔 / 枚举，**不含**账号 / 密钥 / 模板。
 * admin 前端统一登录页消费该形状（后续接线；当前保持 `/auth/app/capabilities` 兼容）。
 */
export interface IWalnutAdminAuthCapabilities {
  carrier: IWalnutAdminCarrierCapabilities
  channels: {
    otp: {
      sms: IWalnutAdminAppAuthChannelCapability
      email: IWalnutAdminAppAuthChannelCapability
    }
    opaque: { enabled: boolean }
    qr: { enabled: boolean }
    oauth: {
      enabled: boolean
      providers: IWalnutAdminAuthCapabilitiesOAuthProviders
    }
    wechat: {
      enabled: boolean
      legacy: true
    }
  }
  registration: {
    /** 当前载体 / 通道是否存在可用的自助注册入口 */
    allowed: boolean
    /** 注册目标域（恒为 app；不可用时为 null） */
    targetRealm: IWalnutAdminRealm | null
    /** 静态允许的自助注册域列表 */
    allowedRealms: readonly IWalnutAdminRealm[]
  }
}
