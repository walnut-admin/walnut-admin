/**
 * 身份 / 认证 wire 枚举契约（C5：wire 枚举上收）。
 *
 * 这里的值集来源是 server 的四份真源（迁移模式沿用 C3：按值迁 + server re-export 壳）：
 *
 * - 身份 type / purpose：`libs/identity/src/user_identity/identity.const.ts`
 * - OTP 通道：`libs/auth/src/modules/otp/const/otp.const.ts`
 * - OPAQUE 客户端错误码：`apps/api/src/modules/auth/modules/opaque/dto/opaque.dto.ts`
 * - OAuth 提供方：`libs/identity/src/user_oauth/dto/user_oauth.dto.ts`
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
 * 统一 OPAQUE 口令身份的规范存储格式（`sys_user_identity.metadata.format`）。
 *
 * - 新写入（admin / app / 重置 / 改密 / 管理端改密）一律写本值；
 * - 存量 admin OPAQUE 行 `metadata` 为 `{}`（无 format）保持可读兼容；
 * - 存量 app Argon2id 行 `format='app-password-v1'` 与任何未知显式格式一律视为不可用
 *   （需 OTP 重置），绝不按 OPAQUE 读取。
 */
export const OPAQUE_IDENTITY_FORMAT = 'opaque-v1'

/**
 * 统一 OPAQUE 登录 `identifierType`：登录输入可解析到账号的三种标识形态。
 * 解析到账号后，OPAQUE 协议的 canonical identifier 恒为账号 `userName`。
 */
export const OpaqueIdentifierType = {
  USER_NAME: 'userName',
  EMAIL: 'email',
  SMS: 'sms',
} as const

export type IOpaqueIdentifierType = ValueOf<typeof OpaqueIdentifierType>

/** 统一 OPAQUE 登录 start 请求（`POST /auth/opaque/login/start`） */
export interface IWalnutAdminOpaqueLoginStartRequest {
  /** 登录输入：账号 / 已验证邮箱 / 已验证手机号 */
  identifier: string
  /** 缺省按输入形态自动识别（含 `@` → email；手机号形态 → sms；其余 → userName） */
  identifierType?: IOpaqueIdentifierType
  /** OPAQUE client startLoginRequest（base64） */
  start: string
}

/** 统一 OPAQUE 登录 start 响应：`identifier` 恒为 canonical userName */
export interface IWalnutAdminOpaqueLoginStartResponse {
  start: string
  identifier: string
}

/**
 * 口令身份状态（`GET /auth/opaque/user/status`，也作为 `getUserIdentityStatus` 的
 * `password` 字段形状）：
 * - `set`：password/login identity 行是否存在（含 legacy 残留行）；
 * - `usable`：该行是 OPAQUE 兼容格式且 status/verified 可用；
 * - `resetRequired`：行存在但不可用（legacy app-password / 未知格式 / 停用 / 未验证），
 *   需要经 OTP 证明后重新设置 OPAQUE 口令。
 */
export interface IWalnutAdminOpaquePasswordStatus {
  set: boolean
  usable: boolean
  resetRequired: boolean
}

/** `GET /auth/opaque/user/status` 响应（直接返回口令状态） */
export type IWalnutAdminOpaqueUserStatusResponse = IWalnutAdminOpaquePasswordStatus

/**
 * 口令强度 / 泄露检查请求：客户端只发送小写或大写 SHA-1 十六进制前缀（5 位），
 * 不发送明文口令或完整哈希（k-anonymity）。
 */
export interface IWalnutAdminPasswordStrengthCheckRequest {
  /** SHA-1 hex 前 5 位（大小写不敏感，响应统一大写） */
  prefix: string
}

export interface IWalnutAdminPasswordStrengthEntry {
  /** SHA-1 hex 剩余 35 位（大写） */
  suffix: string
  /** 匹配计数（本地弱口令集 + 可选远端泄露集的合计） */
  count: number
}

export interface IWalnutAdminPasswordStrengthCheckResponse {
  /** 归一化后的大写 5 位前缀 */
  prefix: string
  entries: IWalnutAdminPasswordStrengthEntry[]
}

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
