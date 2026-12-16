import type { CanActivate, ExecutionContext } from '@nestjs/common'
import type { IWalnutAdminAuthorizationProvider } from '@walnut-server/guards'
import { Inject, Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import {
  WALNUT_ADMIN_AUTHORIZATION_PROVIDER,
  WalnutAdminGuardPermission,
} from '@walnut-server/guards'
import { Realm } from '@walnut/contract'

/**
 * `PUT /system/user/mfa/totp/status` 的域内分权（双域自助）：
 * - app realm：本人 TOTP 启停是账号自助能力（app-user 不持有管理面权限点
 *   `system:user:mfa:totp:updateStatus`），放行到处理器；服务层 `assertCanManageFactors`
 *   仍要求既有因子证明（停用已配置因子无证明 → 40115）。
 * - admin realm：原样复用 permission guard（root 短路 / visitor 只读 40105 / 权限串
 *   精确匹配 40105），保持管理面权限点语义不变。
 * 未知 / 缺失 realm 一律走 admin 分支（fail-closed，不因缺 claim 自我提权）。
 */
@Injectable()
export class SysUserMfaTotpStatusGuard extends WalnutAdminGuardPermission implements CanActivate {
  constructor(
    reflector: Reflector,
    @Inject(WALNUT_ADMIN_AUTHORIZATION_PROVIDER)
    authorizationProvider: IWalnutAdminAuthorizationProvider,
  ) {
    super(reflector, authorizationProvider)
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()

    if (request.user?.realm === Realm.APP) {
      return true
    }

    return super.canActivate(context)
  }
}
