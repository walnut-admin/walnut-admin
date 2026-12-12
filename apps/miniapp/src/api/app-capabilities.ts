import type {
  IOtpType,
  IWalnutAdminAppAuthCapabilities,
  IWalnutAdminAppAuthChannelCapability,
} from '@walnut/contract'
import { AuthRoutes, OtpType } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'

/**
 * `GET /auth/app/capabilities`（公开只读）的消费面。
 *
 * 服务端只回布尔值：某条通道是否开启 / 是否允许发送 / 供应商凭据是否就绪。小程序登录页
 * 据此隐藏或禁用入口；**探测失败时 fail-open**（返回 `null`，页面仍展示 OTP 表单，
 * 真正的拒绝由服务端 50301 / 42901 兜底）。
 *
 * 形状真源是 contract 的 `IWalnutAdminAppAuthCapabilities`（B2 引入），本文件不复制字段定义。
 */

export type AppAuthCapabilities = IWalnutAdminAppAuthCapabilities

/** 本地总开关：基础 openid 登录只在「服务端开启 + 本端允许」时出现，默认关闭。 */
export const MINIAPP_WECHAT_OPENID_ENABLED = false

/**
 * 服务端关闭 / 未返回 capabilities 时的保守值。
 * 注意：`loadAppAuthCapabilities()` 失败返回 `null`（fail-open），不要把它当成「全部关闭」。
 */
export const APP_AUTH_CAPABILITIES_UNAVAILABLE: AppAuthCapabilities = {
  password: { enabled: false },
  otp: {
    sms: { enabled: false, sendEnabled: false, configured: false },
    email: { enabled: false, sendEnabled: false, configured: false },
  },
  wechat: { enabled: false, legacy: true },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readChannel(value: unknown): IWalnutAdminAppAuthChannelCapability {
  if (!isRecord(value)) return { enabled: false, sendEnabled: false, configured: false }

  return {
    enabled: value.enabled === true,
    sendEnabled: value.sendEnabled === true,
    configured: value.configured === true,
  }
}

/** 把 wire 上的不可信 JSON 收窄成 capabilities；形状完全不对时返回 `null`。 */
export function normalizeAppAuthCapabilities(value: unknown): AppAuthCapabilities | null {
  if (!isRecord(value) || !isRecord(value.otp)) return null

  return {
    password: { enabled: isRecord(value.password) && value.password.enabled === true },
    otp: {
      sms: readChannel(value.otp.sms),
      email: readChannel(value.otp.email),
    },
    wechat: {
      enabled: isRecord(value.wechat) && value.wechat.enabled === true,
      legacy: true,
    },
  }
}

export function getAppAuthCapabilitiesAPI() {
  return httpClient.get<AppAuthCapabilities>({ url: AuthRoutes.APP_CAPABILITIES })
}

/**
 * 拉一次能力探测。失败 / 形状不对返回 `null`：页面按 fail-open 处理（OTP 表单照常展示，
 * 只提示「服务状态未知」），不把网络故障伪装成「通道全部关闭」。
 */
export async function loadAppAuthCapabilities(): Promise<AppAuthCapabilities | null> {
  try {
    return normalizeAppAuthCapabilities(await getAppAuthCapabilitiesAPI())
  } catch {
    return null
  }
}

export function getOtpChannelCapability(
  capabilities: AppAuthCapabilities | null,
  type: IOtpType,
): IWalnutAdminAppAuthChannelCapability {
  if (!capabilities) return { enabled: true, sendEnabled: true, configured: true }

  return type === OtpType.EMAIL ? capabilities.otp.email : capabilities.otp.sms
}

/**
 * 基础 openid 登录入口的显隐：服务端 `wechat.enabled` 与本地开关同时为真才展示。
 * 手机号快速验证（`getPhoneNumber`）不是任何降级路径。
 */
export function shouldShowWechatLogin(
  capabilities: AppAuthCapabilities | null,
  localEnabled: boolean = MINIAPP_WECHAT_OPENID_ENABLED,
): boolean {
  return localEnabled && capabilities?.wechat.enabled === true
}
