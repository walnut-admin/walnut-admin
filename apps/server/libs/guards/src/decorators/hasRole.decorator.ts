import type { IWalnutAdminConstDecoratorRoleMode } from '@walnut-server/const/decorator/role'
import type { RoleType } from '@walnut/contract'

import { applyDecorators, SetMetadata } from '@nestjs/common'
import { WalnutAdminConstDecoratorRoleMetadataKey } from '@walnut-server/const/decorator/role'

/**
 * 非空角色元组：`@HasRole([])` 在类型层就不可表达（运行期 `roles.guard` 仍保留
 * 空数组 fail-closed 判据，防元数据被动态注入）。
 */
export type WalnutAdminDecoratorRoleList = readonly [RoleType, ...RoleType[]]

/**
 * @description Custom role decorator, support for `role(s)` and mode controll
 * K5：只写 metadata（不再 UseGuards），执行点唯一收口到全局 WalnutAdminGuardAuthorization；
 * 类级声明同样生效，不再要求「必须写在 JWT guard 之前」。
 */
export function WalnutAdminDecoratorHasRole(
  roles: RoleType | WalnutAdminDecoratorRoleList,
  mode: IWalnutAdminConstDecoratorRoleMode = 'and',
) {
  return applyDecorators(
    SetMetadata(WalnutAdminConstDecoratorRoleMetadataKey.ROLE, roles),
    SetMetadata(WalnutAdminConstDecoratorRoleMetadataKey.ROLE_MODE, mode),
  )
}
