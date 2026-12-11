import type { ValueOf } from 'easy-fns-ts'
import { AppPermissions } from '@walnut/contract'

export const WalnutAdminConstAppPermissionType = {
  STRINGS: 'strings' as const,
  ROUTES: 'routes' as const,
  MENUS: 'menus' as const,
  ALL: 'all' as const,
} as const

export type IWalnutAdminConstAppPermissionType = ValueOf<typeof WalnutAdminConstAppPermissionType>

/**
 * visitor（访客角色）只读权限后缀白名单（产品语义，2026-12-11）。
 *
 * visitor = **所有页面可见 + 只读权限**，但不能改数据库。菜单行本身可能同时挂着
 * `:create` / `:update` / `:delete` 等写权限 —— visitor 的权限串只能从这些后缀里
 * 派生**非写**动作，绝不能把整行 permission 原样并入（AUTHZ-06 不回归）。
 *
 * 口径（按语义判断）：
 * - 读列表 / 单条：`list`、`read`、`tree`（层级树）、`detail`（详情）；
 * - 导出/下载：`export`、`download`（只读数据，不改库）；
 * - 读取类动作名：`getCurrentUser`、`getDevice`、`getHistoryUsers`、`getSnapshot`；
 * - 监控只读指标：`cpu`、`memory`、`memory-heap`、`memory-rss`、`os`、`system`、
 *   `disk`、`battery`、`time`、`network`、`postgres`；
 * - `app:shared:ali:sts`（现有 ALI STS 白名单）单独放行（不是 `:` 后缀）。
 *
 * **不**包含 `mine`（`system:deleted:recover:mine` 是写操作）、`refresh` / `reset` /
 * `lock` / `ban` / `recover` 等变更动作。
 */
export const WalnutAdminConstVisitorReadOnlyPermissionSuffixes: ReadonlySet<string> = new Set([
  'list',
  'read',
  'tree',
  'detail',
  'export',
  'download',
  'getCurrentUser',
  'getDevice',
  'getHistoryUsers',
  'getSnapshot',
  'cpu',
  'memory',
  'memory-heap',
  'memory-rss',
  'os',
  'system',
  'disk',
  'battery',
  'time',
  'network',
  'postgres',
])

/** 权限串是否属于 visitor 可持有的只读动作（含 ALI STS 白名单） */
export function isWalnutAdminVisitorReadOnlyPermission(permission: string): boolean {
  if (permission === AppPermissions.SHARED.ALI.STS) {
    return true
  }

  const separator = permission.lastIndexOf(':')
  const suffix = separator >= 0 ? permission.slice(separator + 1) : permission
  return WalnutAdminConstVisitorReadOnlyPermissionSuffixes.has(suffix)
}
