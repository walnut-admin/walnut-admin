/**
 * App 缓存分类契约（C5：wire 枚举上收）。
 *
 * 值集来源：`apps/server/libs/const/src/app/cache.ts` 的 `WalnutAdminConstAppCacheType`
 * （`app_monitor_cache.type` / `sys_setting` 缓存登记的 `t` 字段）。5 值 = 缓存条目的
 * 分类桶：`built-in` 不可经 controller 清理，其余按域分桶（`auth` / `controller` /
 * `shared` / `system`）。
 *
 * 只上收**分类值集**；缓存 key 字面量（`APP:SETTING` / `AUTH:PERMISSIONS` …）是实现
 * 细节，留在 server。字典 `app_cache_type` 的 seed 对齐归 C7。
 *
 * 形态纪律同 permissions.ts：`as const` 嵌套对象 + `ValueOf` 派生联合，无 enum 无函数。
 */

import type { ValueOf } from 'easy-fns-ts'

/** App 缓存分类（`t` 字段的封闭值集） */
export const WalnutAdminConstAppCacheType = {
  /** 内置缓存：不可经 controller 清理 */
  BUILT_IN: 'built-in',
  AUTH: 'auth',
  CONTROLLER: 'controller',
  SHARED: 'shared',
  SYSTEM: 'system',
} as const

export type IWalnutAdminConstAppCacheType = ValueOf<typeof WalnutAdminConstAppCacheType>
