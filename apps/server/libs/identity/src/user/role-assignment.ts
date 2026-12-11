import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'

/**
 * safe role（root/developer）赋值判据：管理端 create/update、OTP/OAuth 自动注册的
 * defaultRole、以及 junction 最终写入点共用。UUID 归一（去连字符 + 小写）与 PG 同口径。
 *
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/authorization.md
 */
function normalizeUuid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

const SAFE_ROLE_UUID_SET = new Set(WalnutAdminConstSafeRoleId.map(normalizeUuid))

export function hasSafeRole(roles: readonly unknown[] | undefined): boolean {
  return (
    roles?.some(
      (roleId) => typeof roleId === 'string' && SAFE_ROLE_UUID_SET.has(normalizeUuid(roleId)),
    ) ?? false
  )
}

/**
 * 拒绝把 safe role（或非法角色 id）写进用户 junction。`roles` 缺省/空集不拦截
 * （零角色用户由 `checkUserAndRoleStatus` 在业务层判定）。
 */
export function assertNoSafeRoleAssignment(roles: readonly unknown[] | undefined): void {
  const roleIds = roles ?? []

  if (roleIds.some((roleId) => typeof roleId !== 'string' || roleId.trim() === '')) {
    throw new WalnutAdminExceptionBadRequest({
      _devMsg: 'role ids assigned to a user must be non-empty strings',
    })
  }

  if (hasSafeRole(roleIds)) {
    throw new WalnutAdminExceptionBadRequest({
      _devMsg: 'safe role (root/developer) cannot be assigned through user create/signup',
    })
  }
}
