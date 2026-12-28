import type { CanActivate, ExecutionContext } from '@nestjs/common'
import type { IWalnutAdminAuthorizationProvider } from '../authorization/authorization.port'

import { Inject, Injectable, Optional } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutAdminConstDecoratorRoleMetadataKey } from '@walnut-server/const/decorator/role'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import isNil from 'lodash/isNil.js'

import { WALNUT_ADMIN_AUTHORIZATION_PROVIDER } from '../authorization/authorization.port'
import { getWalnutAdminAuthContextMemo } from '../context/auth-context.memo'
import { WalnutAdminGuardPermission } from './permission.guard'
import { WalnutAdminGuardRole } from './roles.guard'
import { WALNUT_ADMIN_CONST_DECORATOR_VISITOR_DENY_KEY } from './visitor.guard'

/**
 * K5 · 全局资源授权（排在 Throttler 之后），是 @HasPermission / @HasRole 的唯一执行点。
 * @Public 跳过；@AuthenticatedOnly 仍进入；@DynamicAuthorization 跳过静态 PERMISSION；
 * 同时挂权限+角色时先角色后权限（旧方法级 GUARDS_METADATA 顺序）；@VisitorDeny 的
 * visitor-only 40105 在资源门前复算（否则回退成 40106）。无资源元数据直接放行，缺准入
 * 元数据的 40122 归 AdmissionGuard。非 HTTP 上下文不读 HTTP request。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-kernel-refactor-plan.md（K5）
 */
@Injectable()
export class WalnutAdminGuardAuthorization implements CanActivate {
  private readonly permissionGuard: WalnutAdminGuardPermission
  private readonly roleGuard: WalnutAdminGuardRole

  constructor(
    private readonly reflector: Reflector,
    /**
     * `@Optional` 只为纯单测 / 最小上下文；生产组合根必定有
     * `WalnutAdminAuthorizationModule` 的绑定。端口缺失时子 guard 仍 fail-closed。
     */
    @Optional()
    @Inject(WALNUT_ADMIN_AUTHORIZATION_PROVIDER)
    private readonly authorizationProvider?: IWalnutAdminAuthorizationProvider,
  ) {
    this.permissionGuard = new WalnutAdminGuardPermission(
      reflector,
      authorizationProvider as IWalnutAdminAuthorizationProvider,
    )
    this.roleGuard = new WalnutAdminGuardRole(reflector, authorizationProvider)
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true
    }

    const targets = [context.getHandler(), context.getClass()]

    // `@Public` 是匿名声明：JWT guard 已放行，资源授权不参与（覆盖门禁另管 reason）。
    const publicMetadata = this.reflector.getAllAndOverride<unknown>(
      WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC,
      targets,
    )
    if (!isNil(publicMetadata)) {
      return true
    }

    const roleMetadata = this.reflector.getAllAndOverride<unknown>(
      WalnutAdminConstDecoratorRoleMetadataKey.ROLE,
      targets,
    )
    const permissionMetadata = this.reflector.getAllAndOverride<unknown>(
      WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION,
      targets,
    )

    const hasRole = !isNil(roleMetadata)
    const hasPermission = !isNil(permissionMetadata)

    if (!hasRole && !hasPermission) {
      // 资源类由元数据声明；缺声明时 AdmissionGuard 的 default-deny（40122）才是 owner。
      return true
    }

    // 旧方法级序列里 VisitorDeny 排在 Role / Permission 之前：visitor-only 必须在
    // 资源门前返回 40105（判定与 VisitorDeny 同源：effective 集合恰好只有 visitor）。
    const visitorDeny = this.reflector.getAllAndOverride<unknown>(
      WALNUT_ADMIN_CONST_DECORATOR_VISITOR_DENY_KEY,
      targets,
    )
    if (!isNil(visitorDeny) && (await this.isVisitorOnly(context))) {
      throw new WalnutAdminExceptionNoAccessPermission()
    }

    if (hasRole) {
      await this.roleGuard.canActivate(context)
    }

    if (hasPermission) {
      const dynamicAuthorization = this.reflector.getAllAndOverride<unknown>(
        WalnutAdminConstDecoratorAuthMetadataKey.DYNAMIC_AUTHORIZATION,
        targets,
      )

      // 动态授权路由的静态 PERMISSION 只服务于显式动态 guard 的某个分支
      // （AppKeyCurrent 的 RSA_PAIR），全局管线不得对另一分支误杀。
      if (isNil(dynamicAuthorization)) {
        await this.permissionGuard.canActivate(context)
      }
    }

    return true
  }

  /** 只读角色（effective 选择非空且全为 is_read_only）；端口 / memo 失败返回 false，由子 guard fail-closed */
  private async isVisitorOnly(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    const memo = getWalnutAdminAuthContextMemo(request, this.authorizationProvider)

    return memo === null ? false : memo.isReadOnlyOnly()
  }
}
