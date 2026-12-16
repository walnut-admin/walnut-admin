import { WalnutAdminConstAppSettingKeys } from './cache'

/**
 * `app_setting` ↔ Policy Center 配置迁移口径（唯一真源）：
 * - 迁移到 Policy Center 的有界策略键 → 权威值在 `sys_policy_value`，APP:SETTING 仅做投影；
 * - 退出的静态不变量 / 重复键 → 由代码常量 / 合并后的策略族承载，不再出现在 app_setting；
 * - 通用设置写接口（/app/setting create/update）遇到这些键必须拒绝，不能绕过策略中心。
 */

/** 不再属于 app_setting、由代码 / 契约不变量承载的键（Policy Center 目录只读投影） */
export const WalnutAdminConstInvariantSettingKeys = {
  /** HKDF 派生 info 参数（签名 / 加密不变量，服务端代码拥有） */
  APP_CRYPTO_HKDF_INFO: 'app.crypto.hkdfInfo',
} as const

/** 迁移到 Policy Center 的有界策略族键（16 个；权威值在 sys_policy_value） */
export const WalnutAdminConstMigratedAppSettingKeys = [
  WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
  WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL,
  WalnutAdminConstAppSettingKeys.APP_AUTH_PHONE,
  WalnutAdminConstAppSettingKeys.APP_AUTH_WECHAT,
  WalnutAdminConstAppSettingKeys.APP_AUTH_QR,
  WalnutAdminConstAppSettingKeys.APP_AUTH_DEVICE_LOGIN,
  WalnutAdminConstAppSettingKeys.APP_AUTH_MFA,
  WalnutAdminConstAppSettingKeys.APP_AUTH_GITHUB,
  WalnutAdminConstAppSettingKeys.APP_AUTH_GITEE,
  WalnutAdminConstAppSettingKeys.APP_AUTH_GOOGLE,
  WalnutAdminConstAppSettingKeys.APP_GLOBAL_CAPJS_CONFIG,
  WalnutAdminConstAppSettingKeys.APP_GLOBAL_FORCE_QUIT_CONFIG,
  WalnutAdminConstAppSettingKeys.APP_GLOBAL_IP_BLACKLIST,
  WalnutAdminConstAppSettingKeys.APP_GLOBAL_OS_WHITELIST,
  WalnutAdminConstAppSettingKeys.APP_GLOBAL_BROWSER_WHITELIST,
  WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE,
] as const

export const WalnutAdminConstMigratedAppSettingKeySet: ReadonlySet<string> = new Set(
  WalnutAdminConstMigratedAppSettingKeys,
)

/** 已删除 / 去重的历史 app_setting 键（不得再写入或从 seed 重建） */
export const WalnutAdminConstRetiredAppSettingKeys = [
  WalnutAdminConstInvariantSettingKeys.APP_CRYPTO_HKDF_INFO,
  'app.default.role',
] as const

/** 通用设置接口必须拒绝的键：迁移到 Policy Center 或退化为代码 / 契约不变量 */
export const WalnutAdminConstPolicyManagedSettingKeySet: ReadonlySet<string> = new Set([
  ...WalnutAdminConstMigratedAppSettingKeys,
  ...WalnutAdminConstRetiredAppSettingKeys,
])

export function isWalnutAdminPolicyManagedSettingKey(key: string | null | undefined): boolean {
  return typeof key === 'string' && WalnutAdminConstPolicyManagedSettingKeySet.has(key)
}

export function isWalnutAdminMigratedAppSettingKey(key: string | null | undefined): boolean {
  return typeof key === 'string' && WalnutAdminConstMigratedAppSettingKeySet.has(key)
}
