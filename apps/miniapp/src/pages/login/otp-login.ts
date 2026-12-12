import type { IOtpType } from '@walnut/contract'
import type { AppAuthCapabilities } from '@/api/app-capabilities'
import { OtpType } from '@walnut/contract'
import { getOtpChannelCapability } from '@/api/app-capabilities'
import { OTP_RESEND_SECONDS } from '@/api/otp'

/**
 * 登录页 OTP 卡片的**纯逻辑**（tab 可用性 / 倒计时 / 提交前置条件）。
 *
 * 页面只负责把这里的结果映射到模板与 wx API；单测不启动微信运行时。
 * 判据与计划 §3.10 / §3.12 对齐：`enabled && sendEnabled` 才展示可用 tab；
 * capabilities 拉取失败（`null`）时 fail-open，两通道都可用，由服务端兜底。
 */

export const OTP_CHANNELS: readonly IOtpType[] = [OtpType.SMS, OtpType.EMAIL]

/**
 * 用户协议 / 隐私政策的静态 URL（登录页同目录常量，B3 先留空）。
 *
 * 计划 §3.12 要求「不把 404 链接放进必选 checkbox」：没有可达 URL 时页面只展示
 * 《用户协议》《隐私政策》文字，不渲染可点链接；owner 提供正式地址后填这里即可。
 */
export const LOGIN_AGREEMENT_URLS = {
  userAgreement: '',
  privacyPolicy: '',
} as const

export interface OtpChannelView {
  type: IOtpType
  /** tab 可点 / 可发送（服务端通道与发送开关都开） */
  selectable: boolean
  /** 通道开关 */
  enabled: boolean
  /** 发送开关 */
  sendEnabled: boolean
  /** 供应商凭据是否就绪（false 只提示，不禁用） */
  configured: boolean
}

export function resolveOtpChannels(capabilities: AppAuthCapabilities | null): OtpChannelView[] {
  return OTP_CHANNELS.map((type) => {
    const capability = getOtpChannelCapability(capabilities, type)
    return {
      type,
      selectable: capability.enabled && capability.sendEnabled,
      enabled: capability.enabled,
      sendEnabled: capability.sendEnabled,
      configured: capability.configured,
    }
  })
}

/** 首个可用的通道；全部关闭时返回 `null`（页面显示「通道未开通」）。 */
export function resolveInitialOtpChannel(
  capabilities: AppAuthCapabilities | null,
): IOtpType | null {
  return resolveOtpChannels(capabilities).find((channel) => channel.selectable)?.type ?? null
}

/** tab 切换：目标通道不可用时保持当前通道（不会切到必败表单）。 */
export function nextOtpChannel(
  current: IOtpType,
  requested: IOtpType,
  capabilities: AppAuthCapabilities | null,
): IOtpType {
  const target = resolveOtpChannels(capabilities).find((channel) => channel.type === requested)
  return target?.selectable ? requested : current
}

export interface SendOtpGuardInput {
  agreed: boolean
  identifierValid: boolean
  channelSelectable: boolean
  sending: boolean
  /** 剩余冷却秒数；> 0 时禁止重发 */
  countdown: number
}

/** 发送按钮是否可点（协议未勾选 / 标识非法 / 冷却中都不发请求）。 */
export function canSendOtpCode(input: SendOtpGuardInput): boolean {
  return (
    input.agreed &&
    input.identifierValid &&
    input.channelSelectable &&
    !input.sending &&
    input.countdown <= 0
  )
}

export interface SubmitOtpGuardInput {
  agreed: boolean
  identifierValid: boolean
  codeValid: boolean
  channelSelectable: boolean
  loading: boolean
}

/** 登录按钮是否可点（协议、标识、验证码三者缺一不可）。 */
export function canSubmitOtpCode(input: SubmitOtpGuardInput): boolean {
  return (
    input.agreed &&
    input.identifierValid &&
    input.codeValid &&
    input.channelSelectable &&
    !input.loading
  )
}

/** 倒计时递减：最低到 0，不会出现负值（页面用 1s interval 调用）。 */
export function tickCountdown(remaining: number): number {
  if (!Number.isFinite(remaining) || remaining <= 0) return 0
  return Math.min(OTP_RESEND_SECONDS, Math.floor(remaining)) - 1
}
