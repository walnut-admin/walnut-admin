import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
  IWalnutAdminConstVerifyMethod,
  IWalnutAdminConstVerifyStrength,
} from './sensitive.const'

/**
 * Decorator options for sensitive operation guard
 */
export interface IWalnutAdminGuardRequireSensitiveOptions {
  level: IWalnutAdminConstSecurityLevel
  type: IWalnutAdminConstSecuritySensitiveType
  allowChoose?: boolean // Whether user can choose verification method
}

/**
 * Redis stored permission data
 */
export interface ISensitivePermissionData {
  operationType: IWalnutAdminConstSecuritySensitiveType
  verifyMethod: IWalnutAdminConstVerifyMethod
  grantedAt: number
  expiresAt: number
}

/**
 * Security level verification strategy
 *
 * `minStrength` 是**策略意图声明，不由代码执行**：真正决定用户可选哪些验证方式的是
 * `supportedMethods`（40119 的 `availableMethods` 由它派生）。当前 `account_critical`
 * 允许 email（`LOW`）通过是有意的产品现实 —— email 已验证过本人身份；若按 `minStrength`
 * 强执强度闸，会直接阻断未绑定手机 / TOTP 的用户。强执强度闸属未来安全增强，不是现状。
 */
export interface ISecurityLevelStrategy {
  supportedMethods: IWalnutAdminConstVerifyMethod[]
  /** 策略意图（声明的期望最低强度）：不参与校验、不拦截任何 method —— 见接口注释。 */
  minStrength: IWalnutAdminConstVerifyStrength
}

/**
 * Operation type specific strategy (override level strategy)
 */
export interface IOperationTypeStrategy extends ISecurityLevelStrategy {
  operationType: IWalnutAdminConstSecuritySensitiveType
}
