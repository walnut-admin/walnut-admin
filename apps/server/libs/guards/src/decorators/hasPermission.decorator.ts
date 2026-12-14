import type { IWalnutAdminConstDecoratorPermissionMode } from '@walnut-server/const/decorator/permissions'

import { applyDecorators, SetMetadata } from '@nestjs/common'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'

/**
 * @description Custom permission decorator, support for `permission(s)` and mode controll
 * K5：只写 metadata（不再 UseGuards），执行点唯一收口到全局 WalnutAdminGuardAuthorization；
 * 显式 UseGuards(WalnutAdminGuardPermission) 只留给 AppKeyCurrent 这类动态授权入口。
 */
export function WalnutAdminDecoratorHasPermission(
  permission: string | string[],
  mode: IWalnutAdminConstDecoratorPermissionMode = 'and',
) {
  return applyDecorators(
    SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, permission),
    SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION_MODE, mode),
  )
}
