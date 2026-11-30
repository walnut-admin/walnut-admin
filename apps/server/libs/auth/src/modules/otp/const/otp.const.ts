/**
 * OTP Module Constants
 * One-Time Password authentication for Email and SMS
 *
 * C5：通道值集（email / sms）与身份类型映射的身份侧真源已上收
 * `@walnut/contract/identity`；本文件只保留 server-only 的 strategy 名与映射。
 */

import type { IOtpType, IWalnutAdminConstSysUserIdentityType } from '@walnut/contract/identity'
import { OtpType, WalnutAdminConstSysUserIdentityType } from '@walnut/contract/identity'

export { OtpType as otpType } from '@walnut/contract/identity'

/**
 * OTP Type - distinguishes between email and SMS verification
 */
/** C5：类型真源在 `@walnut/contract/identity`；本别名保持 auth 侧既有 import 面。 */
export type { IOtpType } from '@walnut/contract/identity'

/**
 * Passport strategy name for OTP authentication
 */
export const WALNUT_ADMIN_OTP_STRATEGY = 'WALNUT_ADMIN_JWT_LOCAL_OTP'

/**
 * Identity type mapping for user_identity table
 * （通道 → 身份类型是 server 实现口径；键取 contract 常量，避免第二份字面量。）
 */
export const OtpIdentityTypeMap: Record<IOtpType, IWalnutAdminConstSysUserIdentityType> = {
  [OtpType.EMAIL]: WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
  [OtpType.SMS]: WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
}
