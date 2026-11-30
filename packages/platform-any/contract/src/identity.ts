/**
 * 身份 / 认证 wire 枚举契约（C5：wire 枚举上收）。
 *
 * 这里的值集来源是 server 的四份真源（迁移模式沿用 C3：按值迁 + server re-export 壳）：
 *
 * - 身份 type / purpose：`libs/identity/src/user_identity/identity.const.ts`
 * - OTP 通道：`libs/auth/src/modules/otp/const/otp.const.ts`
 * - OPAQUE 客户端错误码：`apps/api/src/modules/auth/modules/opaque/dto/opaque.dto.ts`
 * - OAuth 提供方：`libs/identity/src/user_oauth/dto/user_oauth.dto.ts`
 *
 * 三条纪律（与 permissions.ts 同口径）：
 *
 * 1. **值零变更**：本模块只换真源，不改任何既有 value 的拼写 / 大小写；快照 diff 只允许
 *    「新增模块 / 新增键」。
 * 2. **形态统一**：`as const` 嵌套对象 + `ValueOf` 派生联合；无 enum、无函数（contract
 *    只放类型与常量）。
 * 3. **值集全集**：身份 type 收 server 的 4 值全集（`idCard` / `password` 也在内），
 *    admin 的 2 值窄化是 **UI 面**，由 `@walnut/api-types` 用 `Extract` 显式派生，不在
 *    本模块复制。
 */

import type { ValueOf } from 'easy-fns-ts'

/**
 * 用户身份类型（`sys_user_identity.type`，CHECK `ck_user_identity_type`）。
 *
 * admin 的 40119 / 安全中心只暴露 phoneNumber / emailAddress 两条路径 —— 那是消费面的
 * 窄化（见 `@walnut/api-types` 的 `SystemUserIdentityType`），不是值集本体。
 */
export const WalnutAdminConstSysUserIdentityType = {
  PHONE_NUMBER: 'phoneNumber',
  EMAIL_ADDRESS: 'emailAddress',
  ID_CARD: 'idCard',
  PASSWORD: 'password',
} as const

export type IWalnutAdminConstSysUserIdentityType = ValueOf<
  typeof WalnutAdminConstSysUserIdentityType
>

/**
 * 用户身份用途（`sys_user_identity.purpose`，CHECK `ck_user_identity_purpose`）。
 * `login` = 登录凭据面；`security` = 敏感操作 / 通知的验证面。
 */
export const WalnutAdminConstSysUserIdentityPurpose = {
  LOGIN: 'login',
  SECURITY: 'security',
} as const

export type IWalnutAdminConstSysUserIdentityPurpose = ValueOf<
  typeof WalnutAdminConstSysUserIdentityPurpose
>

/**
 * OTP 通道（`otpType`）：email / sms。
 *
 * 登录侧 `OtpVerifyDTO.type`、身份侧路径参数 `send-code/:type` 与 admin 的验证弹窗
 * 共用这一组值；通道 → 身份类型的映射（`OtpIdentityTypeMap`）留在 server（它是
 * 实现口径，不是 wire 值集）。
 */
export const OtpType = {
  EMAIL: 'email',
  SMS: 'sms',
} as const

export type IOtpType = ValueOf<typeof OtpType>

/**
 * OPAQUE 登录 finish 的**客户端错误码**：客户端本地判定失败时回报给 server 写登录日志。
 *
 * 值就是 server DTO 的枚举值（`AuthOpaqueClientErrorDTO.clientError`），改一个字母
 * 就是客户端回报与日志侧失配。
 */
export const OpaqueClientError = {
  PASSWORD_ERROR: 'passwordError',
  SERVER_STATIC_KEY_MISMATCH: 'serverStaticKeyMismatch',
} as const

export type IOpaqueClientError = ValueOf<typeof OpaqueClientError>

/**
 * OAuth 提供方（`sys_user_oauth.provider`，CHECK `ck_user_oauth_provider`）。
 *
 * 真源此前是扁平数组（`['google-one-tap', 'gitee', 'github']`）；上收时按 contract
 * 形态规范改为具名对象（值逐字不变），server 侧 `WalnutAdminDecoratorFieldEnum`
 * 与 CHECK 对账都按值集消费（`Object.values`），形态不影响行为。
 */
export const WalnutAdminConstSysUserOAuthProvider = {
  GOOGLE_ONE_TAP: 'google-one-tap',
  GITEE: 'gitee',
  GITHUB: 'github',
} as const

export type IWalnutAdminConstSysUserOAuthProvider = ValueOf<
  typeof WalnutAdminConstSysUserOAuthProvider
>
