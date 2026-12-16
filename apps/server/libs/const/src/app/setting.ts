import type { IWalnutAdminConstAppSettingScopeType } from '@walnut/contract/setting'
import type { ValueOf } from 'easy-fns-ts'

// force-quit 的 wire 值集已上收 @walnut/contract（前端 socket 同源消费）；本文件只保留 server-only 的 setting key / revoke 类型字面量。
// 类型面只转出 `IWalnutAdminConstAppSettingForceQuit`（libs/cache 从这条路径消费）；
// `IWalnutAdminConstAppSettingForceQuitStrategy` 全仓零消费，已随兼容层清理删除。
export {
  type IWalnutAdminConstAppSettingForceQuit,
  WalnutAdminConstAppSettingForceQuitStrategy,
} from '@walnut/contract/setting'

// C5：设置类型 / 作用域是 `sys_setting.setting_type` / `mode` 的 wire 值集，
// 上收 @walnut/contract/setting；作用域值在 C0已统一为 `scope`，contract 保持该值。
export {
  type IWalnutAdminConstAppSettingScopeType,
  type IWalnutAdminConstAppSettingType,
  WalnutAdminConstAppSettingScopeType,
  WalnutAdminConstAppSettingType,
} from '@walnut/contract/setting'

/**
 * 设置项布尔值统一解析：**仅 `1` / `"1"` / `true` 为真**，其余（含 `"0"`、
 * `0`、`false`、`undefined`）一律为假。设置值可能以三种形态出现，历史实现
 * `!!value` 与 `value === 0` 对字符串 `"0"` 的解释相反。
 */
export function toSettingBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === '1'
}

export const WalnutAdminConstRevokeRTType = {
  // RT 轮换（revoke-and-insert）：旧 jti 行轮换即撤销的唯一非安全类原因
  rotate: 'rotate',
  updatePass: 'updatePass',
  resetPass: 'resetPass',
  updateEmail: 'updateEmail',
  updatePhoneNumber: 'updatePhoneNumber',
  forceQuitOnline: 'forceQuitOnline',
  forceQuitOffline: 'forceQuitOffline',
  currentRoleBanned: 'currentRoleBanned',
  currentUserBanned: 'currentUserBanned',
  deviceBanned: 'deviceBanned',
  deviceHighRisk: 'deviceHighRisk',
  versionUpgrade: 'versionUpgrade',
  userKickOther: 'userKickOther',
} as const

export type IWalnutAdminConstRevokeRTType = ValueOf<typeof WalnutAdminConstRevokeRTType>

// crypto hkdf setting keys
export interface IWalnutAdminConstAppSettingCryptoHKDFKeys {
  API_SIGN: string
}

// mfa setting keys
export interface IWalnutAdminConstAppSettingMfaKeys {
  methodsRequiredCount: number
}

// capjs setting keys
export interface IWalnutAdminConstAppSettingCapJSKeys {
  count: number
  size: number
  difficulty: number
  ttl: number

  throttleLimit: number
  throttleTtl: number
}

// email auth setting keys
export interface IWalnutAdminConstAppSettingAuthEmailKeys {
  authEnable: number
  newUserSignup: number
  /**
   * admin realm 经邮箱 OTP 自助注册开关（BE-02，默认关闭）。
   * `newUserSignup` 只开放 app realm 自助注册；admin 新账号必须由运营显式打开本开关，
   * 且仍受端策略约束。旧 JSON 行缺该字段时按 `0`（关闭）读。
   */
  adminSignup: number
  sendEnable: number
  verifyFigure: number
  verifyTtl: number
  sendLimit: number
  sendTtl: number
  /** 通道日预算（0 = 不限；旧 JSON 行没有该字段时按 0 读） */
  dailyLimit: number
}

// sms auth setting keys
export interface IWalnutAdminConstAppSettingAuthSmsKeys {
  authEnable: number
  newUserSignup: number
  /**
   * admin realm 经短信 OTP 自助注册开关（BE-02，默认关闭）。
   * `newUserSignup` 只开放 app realm 自助注册；admin 新账号必须由运营显式打开本开关，
   * 且仍受端策略约束。旧 JSON 行缺该字段时按 `0`（关闭）读。
   */
  adminSignup: number
  sendEnable: number
  verifyFigure: number
  verifyTtl: number
  sendLimit: number
  sendTtl: number
  /** 通道日预算（0 = 不限；旧 JSON 行没有该字段时按 0 读） */
  dailyLimit: number
}

// oauth github setting keys
export interface IWalnutAdminConstAppSettingAuthOAuthGitHubKeys {
  authEnable: number
  newUserSignup: number
}

// oauth gitee setting keys
export interface IWalnutAdminConstAppSettingAuthOAuthGiteeKeys {
  authEnable: number
  newUserSignup: number
}

// google auth setting keys
export interface IWalnutAdminConstAppSettingAuthOAuthGoogleKeys {
  authEnable: number
  newUserSignup: number
}

// opaque auth setting keys
export interface IWalnutAdminConstAppSettingAuthOpaqueKeys {
  authEnable: number
  register: number
  forget: number
  change: number
}

/**
 * app realm 账号密码设置（`app.auth.password`，B4）。
 *
 * 只有一个总开关：口令登录 / 设置 / 修改 / reauth OTP 全部受它约束（关闭时 50301）。
 * 失败限流与 KDF 参数是代码常量（不是运营可调项），避免把安全参数暴露成可改配置。
 */
export interface IWalnutAdminConstAppSettingAuthPasswordKeys {
  authEnable: number
}

/**
 * 小程序微信通道设置（`app.auth.wechat`）。
 *
 * `authEnable` 默认 0：代码与迁移就绪但通道保持关闭，上线时由运营显式打开。
 * `newUserSignup` 默认 1 只对 app realm 生效 —— 新账号仍必须由微信验证过的手机号创建。
 * `loginLimit` / `loginTtl` 是动态限流（每 IP 每 `loginTtl` 秒），与 OTP 的 sendLimit/sendTtl 同款口径。
 */
export interface IWalnutAdminConstAppSettingAuthWechatKeys {
  authEnable: number
  newUserSignup: number
  loginLimit: number
  loginTtl: number
}

// scope resolver config
export interface IWalnutAdminScopeResolverConfig<T> {
  scope: IWalnutAdminConstAppSettingScopeType
  globalValue: T
  localKey: string
}

// functional role setting keys
export interface IWalnutAdminConstAppSettingFunctionalRoleKeys<
  T,
> extends IWalnutAdminScopeResolverConfig<T> {
  defaultRole: string
}

// functional frontend scope setting keys
export interface IWalnutAdminConstAppSettingFunctionalFrontendScopeKeys<
  T,
> extends IWalnutAdminScopeResolverConfig<T> {
  status: boolean
}

// functional pure frontend
export interface IWalnutAdminConstAppSettingFunctionalFrontendKeys {
  fullScreen: number
  search: number
  dark: number
  locale: number
}
