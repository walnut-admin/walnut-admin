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
 * visitor（访客角色）只读权限后缀白名单（产品语义）。
 * visitor = 所有页面可见 + 只读，不能改数据库；菜单行可能同时挂写权限，
 * 因此只能从后缀派生非写动作，不能把整行 permission 原样并入。
 * 口径：`list/read/tree/detail/export/download`、读取类 `getDevice/getSnapshot`、
 * 监控只读指标、ALI STS；不含 `mine/refresh/reset/lock/ban/recover`。
 * 设备隐私反查（`getCurrentUser/getHistoryUsers`）不在白名单；设备敏感只读端点
 * 另由 root/developer/admin 角色策略收口。
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/authorization.md
 */
export const WalnutAdminConstVisitorReadOnlyPermissionSuffixes: ReadonlySet<string> = new Set([
  'list',
  'read',
  'tree',
  'detail',
  'export',
  'download',
  'getDevice',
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
