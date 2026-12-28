import type { IWalnutAdminConstAppCacheType } from '@walnut-server/const/app/cache'

import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'

/**
 * 监控 API 不得清理的缓存分类 —— `clear()` 全清与单条删除（monitor cache delete） 共用这一份保护集（单条删除的入口检查见 `AppTechCacheService.assertDeletable`）。
 * 判据：这三类的值是**运行时状态**而不是读穿缓存 —— 删了 `auth` 会踢人 / 丢权限（`AUTH:SESSIONS` / `AUTH:PERMISSIONS`），`system` 是语言包与设备等运行期快照，`built-in` 是进程内置状态；`controller` / `shared` 是读穿缓存，可安全回收。
 * admin UI 的 `UNDELETABLE_CACHE_TYPES` 与本集合同口径。
 * 为什么落 server 常量而不是 contract：这是运维策略（经监控 API 能清什么），不是跨端语义；跨端只上收分类值集（`@walnut/contract/cache`）。
 */
export const WALNUT_ADMIN_CACHE_PROTECTED_TYPES: ReadonlySet<IWalnutAdminConstAppCacheType> =
  new Set([
    WalnutAdminConstAppCacheType.BUILT_IN,
    WalnutAdminConstAppCacheType.AUTH,
    WalnutAdminConstAppCacheType.SYSTEM,
  ])

/**
 * 监控 API 不得清理的**逻辑键前缀**（不含 `WALNUT_CACHE_` 前缀）。
 *
 * 判据与上面的类型保护不同：认证/授权运行态既有 JSON 信封，也有 **raw 整数键**（例如
 * `AUTH:USER:VERSION:*`、`AUTH:USER:AUTHZ_GEN`、`AUTH:MFA:TOTP_STEP:*`、`AUTH:INTENT:*`
 * 流程票据与限流计数）。raw 键没有 `t` 字段，单靠信封类型会漏过；`clear()` 删除版本号会让
 * 携带 `av` 的现有会话全部 40120。故 AUTH:* 整个逻辑命名空间按前缀保护。
 * 单条删除（`assertDeletable`）与 `clear()` 共用本集合。
 */
export const WALNUT_ADMIN_CACHE_PROTECTED_KEY_PREFIXES: ReadonlySet<string> = new Set([
  'AUTH:',
  `${WalnutAdminConstAppCacheKeys.AUTH_INTENT}:`,
])

/** 逻辑键是否落在受保护前缀内（调用方传入的键**不含** `WALNUT_CACHE_` 前缀） */
export function isWalnutAdminCacheKeyProtected(key: string): boolean {
  for (const prefix of WALNUT_ADMIN_CACHE_PROTECTED_KEY_PREFIXES) {
    if (key.startsWith(prefix)) return true
  }
  return false
}
