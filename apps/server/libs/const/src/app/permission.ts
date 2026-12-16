import type { ValueOf } from 'easy-fns-ts'

export const WalnutAdminConstAppPermissionType = {
  STRINGS: 'strings' as const,
  ROUTES: 'routes' as const,
  MENUS: 'menus' as const,
  ALL: 'all' as const,
} as const

export type IWalnutAdminConstAppPermissionType = ValueOf<typeof WalnutAdminConstAppPermissionType>

// visitor 只读后缀白名单与其判据的规范真源在 @walnut/contract（admin 同用一份），
// 这里保留 server 既有导出名，避免调用面大规模改名。
export {
  isWalnutAdminVisitorReadOnlyPermission,
  WalnutAdminConstVisitorReadOnlyPermissionSuffixes,
} from '@walnut/contract'
