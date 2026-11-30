// sensitive.const.ts
//
// C5：安全等级 / 敏感操作类型 / 验证方式三组 wire 值集已上收
// `@walnut/contract/security`（40119 跨端协议，admin 拦截器与 VerifyAuth 弹窗同源消费）。
// 本文件退化为 re-export 壳，只保留 server-only 的**验证强度**档位（内部策略，不跨端）。

import type { ValueOf } from 'easy-fns-ts'

export {
  type IWalnutAdminConstSecurityLevel,
  type IWalnutAdminConstSecuritySensitiveType,
  type IWalnutAdminConstVerifyMethod,
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from '@walnut/contract/security'

/**
 * Verification strength levels
 */
export const WalnutAdminConstVerifyStrength = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
} as const

export type IWalnutAdminConstVerifyStrength = ValueOf<typeof WalnutAdminConstVerifyStrength>
