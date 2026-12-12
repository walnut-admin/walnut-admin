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
 * 判据与上面的类型保护不同：`AUTH:INTENT:*` 是**流程中的一次性票据**（登录二维码 /
 * 本机设备登录），监控页的「清缓存」不能把它们删掉 —— 否则用户正在扫的码 / 正在确认的
 * 登录会突然变成「未知票据」，且状态机里的 owner 租约与 tombstone 一起消失。
 * 缓存信封的 `t` 未必是 `auth`（状态机可写普通类型），所以必须按**键前缀**再挡一道；
 * 单条删除（`assertDeletable`）与 `clear()` 共用本集合。
 */
export const WALNUT_ADMIN_CACHE_PROTECTED_KEY_PREFIXES: ReadonlySet<string> = new Set([
  `${WalnutAdminConstAppCacheKeys.AUTH_INTENT}:`,
])

/** 逻辑键是否落在受保护前缀内（调用方传入的键**不含** `WALNUT_CACHE_` 前缀） */
export function isWalnutAdminCacheKeyProtected(key: string): boolean {
  for (const prefix of WALNUT_ADMIN_CACHE_PROTECTED_KEY_PREFIXES) {
    if (key.startsWith(prefix)) return true
  }
  return false
}
