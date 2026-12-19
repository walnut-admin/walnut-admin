import type { IWalnutLoginIdentifierChannel } from '@walnut/utils'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import {
  getLoginIdentifierAliases as getAliasesPure,
  normalizeLoginIdentifier as normalizePure,
} from '@walnut/utils'
import {
  IWalnutAdminConstSysUserIdentityType,
  WalnutAdminConstSysUserIdentityType,
} from './identity.const'

/**
 * 登录标识规范化的 **server 唯一 adapter**（计划 §3.9）：纯函数在 `@walnut/utils`，
 * 本文件只做 type → 通道映射，并把 `{ ok: false }` 转 40099（不返回空串 / 原串）。
 * 所有登录身份的写 / 查都必须经过这里，只改 app 侧会让同一 admin 身份被判成新用户。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md
 */

/** 身份 type → 登录标识通道；只有手机号 / 邮箱参与规范化 */
export function loginChannelOfIdentityType(
  type: IWalnutAdminConstSysUserIdentityType | string,
): IWalnutLoginIdentifierChannel | null {
  if (type === WalnutAdminConstSysUserIdentityType.PHONE_NUMBER) {
    return 'sms'
  }

  if (type === WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS) {
    return 'email'
  }

  return null
}

/** 规范化身份值；非手机号/邮箱原样返回。非法输入 → 40099 */
export function normalizeIdentityValue(
  type: IWalnutAdminConstSysUserIdentityType | string,
  value: string,
): string {
  const channel = loginChannelOfIdentityType(type)

  if (channel === null) {
    return value
  }

  const normalized = normalizePure(channel, value)

  if (!normalized.ok) {
    throw new WalnutAdminExceptionRequestDataError(
      `invalid ${channel} login identifier (length/shape rejected; value not echoed)`,
    )
  }

  return normalized.value
}

/**
 * 登录身份可用性唯一判据（BE-06）：`status === true` 恒为硬条件；口令/找回/微信
 * 须 `verified === true`，OTP 由验证码本身再证明（成功后回写 verified）。
 */
export function isLoginIdentityUsable(
  identity: { status?: boolean | null; verified?: boolean | null } | null | undefined,
  options: { requireVerified?: boolean } = {},
): boolean {
  if (identity === null || identity === undefined) {
    return false
  }

  if (identity.status !== true) {
    return false
  }

  if (options.requireVerified === true) {
    return identity.verified === true
  }

  return true
}

/** 过渡期 alias（canonical 首位）；非手机号/邮箱只返回原值。非法输入 → [] */
export function loginIdentityAliases(
  type: IWalnutAdminConstSysUserIdentityType | string,
  value: string,
): string[] {
  const channel = loginChannelOfIdentityType(type)

  if (channel === null) {
    return [value]
  }

  return getAliasesPure(channel, value)
}
