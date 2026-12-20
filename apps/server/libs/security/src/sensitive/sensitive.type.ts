import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
  IWalnutAdminConstVerifyMethod,
  IWalnutAdminConstVerifyStrength,
} from './sensitive.const'

/**
 * 高敏 step-up 守卫允许把「同一请求内有效的一次性 reauth ticket」当作 sensitive proof
 * 等价物的操作白名单（Round8）。只有 `@WalnutAdminGuardRequireSensitive({ reauthOperation })`
 * 显式声明且账号**无可用 step-up 方式**（`getUserAvailableMethods` 为空，如 OTP-only 无 security
 * 身份）时，才以 body.reauthToken（`assertReauthTicket` 只验不消费）替代第二次 `X-Sign-Ticket`；
 * 有可用方式仍 40119；票绑定 user/device/sid/操作，仍由 controller GETDEL 消费一次。
 * 当前仅 `change-password`（OTP-only 无 security 身份，二次 step-up 恒 40000）。
 * **不默认放宽**：未声明端点仍只认 `X-Sign-Ticket`；新增操作须逐个确认单次 + 绑定后才扩此类型。
 */
export type IWalnutAdminGuardReauthOperation = 'change-password'

/**
 * Decorator options for sensitive operation guard
 */
export interface IWalnutAdminGuardRequireSensitiveOptions {
  level: IWalnutAdminConstSecurityLevel
  type: IWalnutAdminConstSecuritySensitiveType
  allowChoose?: boolean // Whether user can choose verification method
  /**
   * 声明该端点接受「同一请求体 `reauthToken` 中有效的一次性 reauth ticket」在账号**无可用
   * step-up 方式**时作为 `X-Sign-Ticket` 的等价 proof；有可用方式仍走 40119（即使带了有效票），
   * 缺省 / 验证失败照常走 step-up，不改变其他高敏端点的行为。见 {@link IWalnutAdminGuardReauthOperation}。
   */
  reauthOperation?: IWalnutAdminGuardReauthOperation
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
