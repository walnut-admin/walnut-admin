import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
  IWalnutAdminConstVerifyMethod,
  IWalnutAdminConstVerifyStrength,
} from './sensitive.const'
import type { ISecurityLevelStrategy } from './sensitive.type'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
  WalnutAdminConstVerifyStrength,
} from './sensitive.const'

/**
 * Verification method strength mapping
 */
export const VERIFY_METHOD_STRENGTH: Record<
  IWalnutAdminConstVerifyMethod,
  IWalnutAdminConstVerifyStrength
> = {
  [WalnutAdminConstVerifyMethod.EMAIL]: WalnutAdminConstVerifyStrength.LOW,
  [WalnutAdminConstVerifyMethod.PASSWORD]: WalnutAdminConstVerifyStrength.MEDIUM,
  [WalnutAdminConstVerifyMethod.SMS]: WalnutAdminConstVerifyStrength.MEDIUM,
  [WalnutAdminConstVerifyMethod.MFA]: WalnutAdminConstVerifyStrength.HIGH,
}

/**
 * Security level strategies configuration
 */
export const SECURITY_LEVEL_STRATEGIES: Record<
  IWalnutAdminConstSecurityLevel,
  ISecurityLevelStrategy & {
    operations?: Partial<
      Record<IWalnutAdminConstSecuritySensitiveType, Partial<ISecurityLevelStrategy>>
    >
  }
> = {
  [WalnutAdminConstSecurityLevel.BASIC]: {
    supportedMethods: [
      WalnutAdminConstVerifyMethod.PASSWORD,
      WalnutAdminConstVerifyMethod.SMS,
      WalnutAdminConstVerifyMethod.EMAIL,
    ],
    minStrength: WalnutAdminConstVerifyStrength.LOW,
  },

  [WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL]: {
    supportedMethods: [
      WalnutAdminConstVerifyMethod.PASSWORD,
      WalnutAdminConstVerifyMethod.SMS,
      WalnutAdminConstVerifyMethod.MFA,
    ],
    minStrength: WalnutAdminConstVerifyStrength.MEDIUM,

    // Operation-specific overrides
    operations: {
      [WalnutAdminConstSecuritySensitiveType.EMAIL_BIND]: {
        supportedMethods: [WalnutAdminConstVerifyMethod.PASSWORD],
      },
      // C10-1：mfa 校验落地后，两个身份管理操作的覆盖补回 MFA —— 原覆盖省略
      // mfa 只因当时 `verifyMfaCode` 未实现（B7c「mfa 未实现，恒不列」钉的是旧现状）。
      // sms/email 保持原逻辑并存；TOTP 绑定用户因此可用强因子完成验证。
      [WalnutAdminConstSecuritySensitiveType.EMAIL_STATUS_TOGGLE]: {
        supportedMethods: [WalnutAdminConstVerifyMethod.EMAIL, WalnutAdminConstVerifyMethod.MFA],
      },
      [WalnutAdminConstSecuritySensitiveType.PHONE_BIND]: {
        supportedMethods: [WalnutAdminConstVerifyMethod.PASSWORD],
      },
      [WalnutAdminConstSecuritySensitiveType.PASSWORD_CHANGE]: {
        // Round7：改密接入一次性 step-up ticket。除短信 / MFA 外补 email —— 未绑定
        // 安全手机 / TOTP 但绑定了安全邮箱的账号仍可完成改密验证（避免可用性锁死）；
        // 三通道都没有的账号需先绑定安全身份（与 identity_manage 的可用性前提一致）。
        supportedMethods: [
          WalnutAdminConstVerifyMethod.EMAIL,
          WalnutAdminConstVerifyMethod.SMS,
          WalnutAdminConstVerifyMethod.MFA,
        ],
      },
      // identity update/unbind 可作用于邮箱或手机号 —— 任一安全身份已绑定即可验证
      [WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE]: {
        supportedMethods: [
          WalnutAdminConstVerifyMethod.EMAIL,
          WalnutAdminConstVerifyMethod.SMS,
          WalnutAdminConstVerifyMethod.MFA,
        ],
      },
    },
  },

  [WalnutAdminConstSecurityLevel.FINANCIAL]: {
    supportedMethods: [WalnutAdminConstVerifyMethod.SMS, WalnutAdminConstVerifyMethod.MFA],
    minStrength: WalnutAdminConstVerifyStrength.HIGH,
  },

  [WalnutAdminConstSecurityLevel.ADMIN_CRITICAL]: {
    supportedMethods: [
      WalnutAdminConstVerifyMethod.PASSWORD,
      WalnutAdminConstVerifyMethod.SMS,
      WalnutAdminConstVerifyMethod.MFA,
    ],
    minStrength: WalnutAdminConstVerifyStrength.MEDIUM,

    // 2B：高角色目标的管理端敏感操作。password 通道在 `getUserAvailableMethods`
    // 里恒被摘除（OPAQUE record 无法明文比对），所以显式覆盖补上 email —— 只绑定了
    // 安全邮箱的 root 也能完成 step-up。顺序沿用 sms → email → mfa 的既有语义。
    operations: {
      [WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE]: {
        supportedMethods: [
          WalnutAdminConstVerifyMethod.SMS,
          WalnutAdminConstVerifyMethod.EMAIL,
          WalnutAdminConstVerifyMethod.MFA,
        ],
      },
    },
  },
}

/**
 * Get strategy for specific operation
 */
export function getOperationStrategy(
  level: IWalnutAdminConstSecurityLevel,
  operationType?: IWalnutAdminConstSecuritySensitiveType,
): ISecurityLevelStrategy {
  const levelStrategy = SECURITY_LEVEL_STRATEGIES[level]

  if (!operationType || !levelStrategy.operations?.[operationType]) {
    return {
      supportedMethods: levelStrategy.supportedMethods,
      minStrength: levelStrategy.minStrength,
    }
  }

  const opOverride = levelStrategy.operations[operationType]

  return {
    supportedMethods: opOverride.supportedMethods ?? levelStrategy.supportedMethods,
    minStrength: opOverride.minStrength ?? levelStrategy.minStrength,
  }
}
