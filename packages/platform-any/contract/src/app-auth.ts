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
  /** app 账号密码（B4 落地前恒 false） */
  password: { enabled: boolean }
  otp: {
    sms: IWalnutAdminAppAuthChannelCapability
    email: IWalnutAdminAppAuthChannelCapability
  }
  /** 基础 openid 登录（legacy，开关控制） */
  wechat: { enabled: boolean; legacy: true }
}
