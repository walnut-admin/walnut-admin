import type { IWalnutAdminConstDecoratorPermissionMode } from '@walnut-server/const/decorator/permissions'
import type { IWalnutAdminAuthorizationProvider } from '../authorization/authorization.port'
import { CanActivate, ExecutionContext, Inject, Injectable, Logger } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { isWalnutAdminVisitorReadOnlyPermission } from '@walnut-server/const/app/permission'
import {
  WalnutAdminConstDecoratorPermissionMetadataKey,
  WalnutAdminConstDecoratorPermissionMode,
} from '@walnut-server/const/decorator/permissions'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'

import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { Role } from '@walnut/contract'
import isNil from 'lodash/isNil.js'
import { WALNUT_ADMIN_AUTHORIZATION_PROVIDER } from '../authorization/authorization.port'
import {
  isWalnutAdminRootActor,
  matchesWalnutAdminPermissionList,
} from '../authorization/permission-matcher'

@Injectable()
export class WalnutAdminGuardPermission implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardPermission.name)

  /**
   * P2-1（2026-12-11）：Guard 只依赖授权端口，不再注入 `AppTechCachePermissionsService`。
   * 默认实现（`RbacAuthorizationProvider`）读实时 membership + 分层缓存；未来换
   * ABAC / OpenFGA / Casbin 只换绑定。
   */
  constructor(
    private readonly reflector: Reflector,
    @Inject(WALNUT_ADMIN_AUTHORIZATION_PROVIDER)
    private readonly authorizationProvider: IWalnutAdminAuthorizationProvider,
  ) {}

  /**
   * visitor 只读白名单：与 `/auth/permissions` 的 visitor 派生共用同一份后缀表
   * （`isWalnutAdminVisitorReadOnlyPermission`，含 ALI STS）—— 读接口放行、写接口 40105。
   */
  private getVisitorWhiteListPermissions(p: string) {
    return isWalnutAdminVisitorReadOnlyPermission(p)
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ctx = context.switchToHttp()
    const request = ctx.getRequest<IWalnutAdminExpressRequest>()

    const payloadPermission = this.reflector.getAllAndOverride<string | string[]>(
      WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION,
      [context.getHandler(), context.getClass()],
    )

    const payloadPermissionMode =
      this.reflector.getAllAndOverride<IWalnutAdminConstDecoratorPermissionMode>(
        WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION_MODE,
        [context.getHandler(), context.getClass()],
      )

    if (isNil(payloadPermission)) {
      this.logger.warn(
        'Your are not providing any permission(s) for access controll when using permission decorator!',
        'Please provide at least 1 permission string for this decorator.',
      )
      return true
    }

    const user = request.user

    // by default, we assume that when using this guard, user must have beed logged in
    // if we do not find user on request, just throw
    if (!user) {
      throw new WalnutAdminExceptionNoAccessPermission()
    }

    // P2-1：角色快照来自端口（实时 membership，不再是 AT 里的登录快照）
    const snapshot = await this.authorizationProvider.getRoles(user.userId, user.realm, user.ct)

    // root 短路：**effectiveRoleMode**（AUTHZ-01）—— 行值 SWITCH 在 GLOBAL=COMBINE
    // 下应合并全部角色，反过来 GLOBAL=SWITCH 下即使行值 COMBINE 也只认当前角色。
    // COMBINE 看 roleNames 集合（不依赖首位），SWITCH 只看当前角色
    // （AUTHZ-05；`includes` 语义由 P0-5 确立）。
    const isRoot = isWalnutAdminRootActor(
      snapshot.effectiveRoleMode,
      snapshot.roleNames,
      snapshot.currentRoleName,
    )
    if (isRoot) {
      return true
    }

    // visitor specific handle：仅 effective SWITCH + 当前 visitor 生效；白名单外的数组
    // 按 every（fail-closed）。visitor 的权限串由角色显式授予（AUTHZ-06 已删除「全菜单」特例）。
    if (
      snapshot.effectiveRoleMode === WalnutAdminConstRoleMode.SWITCH &&
      snapshot.currentRoleName === Role.VISITOR
    ) {
      const permissions = Array.isArray(payloadPermission) ? payloadPermission : [payloadPermission]
      const canNext = permissions.every((perm) => this.getVisitorWhiteListPermissions(perm))

      if (!canNext) {
        throw new WalnutAdminExceptionNoAccessPermission()
      }

      return canNext
    }

    // get permission strings from the provider (role → menu → permission)
    const allPermissions = await this.authorizationProvider.getPermissions(
      user.userId,
      user.realm,
      user.ct,
    )

    // P2-2：精确 + 授予侧通配符（`art.*`）+ AND/OR + `*` 仅 root。
    // 数组未显式 mode 时按 and（fail-closed）—— 旧实现该分支 canNext 保持 true，
    // 漏配 mode 会静默放行。
    const canNext = matchesWalnutAdminPermissionList(
      allPermissions,
      payloadPermission,
      payloadPermissionMode === WalnutAdminConstDecoratorPermissionMode.OR ? 'or' : 'and',
      { isRoot },
    )

    // can not go ahead, throw custom permission error
    if (!canNext) {
      throw new WalnutAdminExceptionNoAccessPermission()
    }

    return true
  }
}
