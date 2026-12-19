import type { SysRoleRepoService } from '../repo/role.repo.service'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { Role } from '@walnut/contract'

/**
 * `app.functional.role.defaultRole` 写入判据（setting 写通道 / 回收站恢复 / Policy Center
 * 共用）：拒绝 safe role（UUID 归一）、root/developer、停用 / 跨 realm 角色。
 * 下沉 libs/system 避免 app-domain 与 auth 两份校验漂移。
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/authorization.md
 */
function normalizeUuid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

const SAFE_ROLE_UUID_SET = new Set(WalnutAdminConstSafeRoleId.map(normalizeUuid))

/** defaultRole 是否是 safe role（root / developer）—— 与 user.crud 同口径 */
export function isSafeDefaultRoleId(roleId: string): boolean {
  return SAFE_ROLE_UUID_SET.has(normalizeUuid(roleId))
}

/**
 * 解析 setting_value 并取出 defaultRole。JSON 形态不合法（非对象 / 缺字段）→ 40099，
 * 这是「请求数据错误」；语义非法（safe role / 角色不存在等）→ 40000。
 */
export function parseDefaultRoleFromSettingValue(settingValue: unknown): string {
  let parsed: unknown

  try {
    parsed = typeof settingValue === 'string' ? JSON.parse(settingValue) : settingValue
  } catch {
    throw new WalnutAdminExceptionRequestDataError(
      'app.functional.role settingValue must be valid JSON',
    )
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new WalnutAdminExceptionRequestDataError(
      'app.functional.role settingValue must be a JSON object',
    )
  }

  const defaultRole = (parsed as { defaultRole?: unknown }).defaultRole

  if (typeof defaultRole !== 'string' || defaultRole.trim() === '') {
    throw new WalnutAdminExceptionRequestDataError(
      'app.functional.role.defaultRole must be a non-empty string',
    )
  }

  return defaultRole
}

/**
 * 校验「可被写成默认角色的值」。调用方必须在写库**之前** await 本方法。
 * 判据（全部满足才放行）：非 safe role id、角色行存在、角色名不是 root/developer、
 * `status === true`、`realm === 'admin'`（空值按缺省 admin）。
 */
export async function assertDefaultRoleAssignable(
  settingValue: unknown,
  roleRepoService: Pick<SysRoleRepoService, 'findById'>,
  em?: Parameters<SysRoleRepoService['findById']>[1],
): Promise<void> {
  const defaultRole = parseDefaultRoleFromSettingValue(settingValue)

  if (isSafeDefaultRoleId(defaultRole)) {
    throw new WalnutAdminExceptionBadRequest({
      _devMsg: 'app.functional.role.defaultRole cannot be a safe role (root/developer)',
    })
  }

  const role = await roleRepoService.findById(defaultRole, em)

  if (role === null || role === undefined) {
    throw new WalnutAdminExceptionBadRequest({
      _devMsg: 'app.functional.role.defaultRole must reference an existing role',
    })
  }

  if (role.roleName === Role.ROOT || role.roleName === Role.DEVELOPER) {
    throw new WalnutAdminExceptionBadRequest({
      _devMsg: 'app.functional.role.defaultRole cannot be root/developer',
    })
  }

  if (role.status !== true) {
    throw new WalnutAdminExceptionBadRequest({
      _devMsg: 'app.functional.role.defaultRole must be an active role',
    })
  }

  if ((role.realm ?? 'admin') !== 'admin') {
    throw new WalnutAdminExceptionBadRequest({
      _devMsg: 'app.functional.role.defaultRole must belong to the admin realm',
    })
  }
}
