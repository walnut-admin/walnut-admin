import type { IWechatPhoneInfo } from './wechat-api.service'

/** 规范化后的手机号（登录查找键） */
export interface INormalizedWechatPhone {
  /** `86` → 11 位 purePhoneNumber；非 86 → `+{countryCode}{purePhoneNumber}` */
  loginValue: string
  countryCode: string
}

/**
 * 微信手机号规范化（计划 §2.4）：`86` → `purePhoneNumber`，其余 → `+{区号}{pure}`。
 * 统一用 pure + 区号重拼，避免 `+86138…` 与 `138…` 两种形态导致 identity 查找 miss；
 * 只 trim，不改数字（补 0 / 去 0 不是本层能判断的语义）。
 */
export function normalizeWechatPhone(phone: IWechatPhoneInfo): INormalizedWechatPhone {
  const countryCode = phone.countryCode.trim()
  const purePhoneNumber = phone.purePhoneNumber.trim()

  if (countryCode === '86') {
    return { loginValue: purePhoneNumber, countryCode }
  }

  return { loginValue: `+${countryCode}${purePhoneNumber}`, countryCode }
}

/**
 * openid 等绑定标识的展示掩码（日志/状态响应只给掩码，不给完整值）。
 * 长度不足 8 时整体掩码。
 */
export function maskWechatIdentifier(value: string): string {
  if (value.length < 8) {
    return '*'.repeat(value.length)
  }

  return `${value.slice(0, 4)}${'*'.repeat(Math.max(4, value.length - 8))}${value.slice(-4)}`
}
