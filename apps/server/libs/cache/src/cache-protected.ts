import type { IWalnutAdminConstAppCacheType } from '@walnut-server/const/app/cache'

import { WalnutAdminConstAppCacheType } from '@walnut-server/const/app/cache'

/**
 * 监控 API 不得清理的缓存分类 —— `clear()` 全清与单条删除（monitor cache delete）
 * 共用这一份保护集（单条删除的入口检查见 `AppTechCacheService.assertDeletable`）。
 *
 * 判据：这三类的值是**运行时状态**而不是读穿缓存 —— 删了 `auth` 会踢人 / 丢权限
 * （`AUTH:SESSIONS` / `AUTH:PERMISSIONS`），`system` 是语言包与设备等运行期快照，
 * `built-in` 是进程内置状态；`controller` / `shared` 是读穿缓存，可安全回收。
 * admin UI 的 `UNDELETABLE_CACHE_TYPES` 与本集合同口径。
 *
 * 为什么落 server 常量而不是 contract：这是运维策略（经监控 API 能清什么），不是跨端
 * 语义；跨端只上收分类值集（`@walnut/contract/cache`）。
 */
export const WALNUT_ADMIN_CACHE_PROTECTED_TYPES: ReadonlySet<IWalnutAdminConstAppCacheType> =
  new Set([
    WalnutAdminConstAppCacheType.BUILT_IN,
    WalnutAdminConstAppCacheType.AUTH,
    WalnutAdminConstAppCacheType.SYSTEM,
  ])
