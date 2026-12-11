import type { IWalnutAdminAuthorizationProvider } from '../authorization/authorization.port'
import { CanActivate, ExecutionContext, Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import {
  IWalnutAdminConstDecoratorRoleMode,
  WalnutAdminConstDecoratorRoleMetadataKey,
  WalnutAdminConstDecoratorRoleMode,
} from '@walnut-server/const/decorator/role'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionNoAccessRolePermission } from '@walnut-server/exceptions/business/auth'
import { Role, RoleType } from '@walnut/contract'
import isNil from 'lodash/isNil.js'
import { WALNUT_ADMIN_AUTHORIZATION_PROVIDER } from '../authorization/authorization.port'

@Injectable()
export class WalnutAdminGuardRole implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardRole.name)

  constructor(
    private readonly reflector: Reflector,
    /**
     * P1（AUTHZ-01）：effectiveRoleMode / 有效角色集合的唯一来源。
     *
     * `@Optional` 只为纯单测 / 最小上下文；生产组合根必定有
     * `WalnutAdminAuthorizationModule` 的绑定。端口缺失时回退 `request.user`
     * （JWT live snapshot）—— 但那份 `roleMode` 是用户行值、`roleNames` 是全量
     * junction，不能单独承担 SWITCH 判定（这正是 AUTHZ-01 的击穿面）。
     */
    @Optional()
    @Inject(WALNUT_ADMIN_AUTHORIZATION_PROVIDER)
    private readonly authorizationProvider?: IWalnutAdminAuthorizationProvider,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ctx = context.switchToHttp()
    const request = ctx.getRequest<IWalnutAdminExpressRequest>()

    const payloadRole = this.reflector.getAllAndOverride<RoleType | RoleType[]>(
      WalnutAdminConstDecoratorRoleMetadataKey.ROLE,
      [context.getHandler(), context.getClass()],
    )

    const payloadRoleMode = this.reflector.getAllAndOverride<IWalnutAdminConstDecoratorRoleMode>(
      WalnutAdminConstDecoratorRoleMetadataKey.ROLE_MODE,
      [context.getHandler(), context.getClass()],
    )

    if (isNil(payloadRole)) {
      this.logger.warn(
        'Your are not providing any role(s) for access controll when using role decorator!',
        'Please provide at least 1 role string for this decorator.',
      )
      return true
    }

    const user = request.user

    // by default, we assume that when using this guard, user must have beed logged in
    // if we do not find user on request, just simply return false
    if (!user) {
      throw new WalnutAdminExceptionNoAccessRolePermission()
    }

    // P1（AUTHZ-01）：断言口径统一走授权端口的 effective 快照 ——
    // `request.user.roleMode` 是用户行值、`roleNames` 是登录时全量 junction；
    // SWITCH 下「root + 低权角色、currentRole=低权」的旧口径会让 @HasRole(root) 通过。
    let roleMode: IWalnutAdminAccessTokenPayload['roleMode'] = user.roleMode
    let roleNames: string[] = user.roleNames
    let currentRoleName: string = user.currentRoleName

    if (this.authorizationProvider !== undefined) {
      const snapshot = await this.authorizationProvider.getRoles(user.userId, user.realm, user.ct)
      roleMode = snapshot.effectiveRoleMode
      roleNames = snapshot.roleNames
      currentRoleName = snapshot.currentRoleName
    }

    // 装饰器角色是内置 `Role` 常量（RoleType），与运行时角色名（可能含自定义 string）
    // 比较时按 string 视图处理，不做类型断言。
    const payloadRoles: readonly string[] = Array.isArray(payloadRole) ? payloadRole : [payloadRole]

    // if current effective role mode is combine
    // and current user has root role, just return true
    // P0-5：`includes` 取代「首位角色」—— root 短路不应依赖展示顺序
    if (roleMode === WalnutAdminConstRoleMode.COMBINE && roleNames.includes(Role.ROOT)) return true

    // if current effective role mode is switch
    // and current role is root
    if (roleMode === WalnutAdminConstRoleMode.SWITCH && currentRoleName === Role.ROOT) return true

    // get role names（effective 集合：SWITCH 下只有当前角色）
    const allRoleNames = roleNames

    // visitor specfic handle
    if (roleMode === WalnutAdminConstRoleMode.SWITCH && currentRoleName === Role.VISITOR) {
      // simply throw error
      // controller with role guard visitor cannot access
      throw new WalnutAdminExceptionNoAccessRolePermission()
    }

    // define the flag, default true
    let canNext = true

    // handle role strings
    if (Array.isArray(payloadRole)) {
      // and mode, use `every` to judge
      if (payloadRoleMode === WalnutAdminConstDecoratorRoleMode.AND) {
        if (roleMode === WalnutAdminConstRoleMode.COMBINE) {
          // combine && and
          canNext = payloadRole.every((i) => allRoleNames.includes(i))
        } else {
          // switch && and
          // P3-32 修复（2026-10-29）：旧实现只打日志、canNext 保持默认 true —— 误配
          // （数组角色 + 默认 mode='and' + switchable 用户）会静默放行任意角色，是安全
          // 陷阱。当前全部数组调用方都显式传 'or'（device/log.operate），修复零破坏；
          // 未来误配由 40106 受控拒绝，不再放行。
          this.logger.error('Role `and` decorator and role mode `switch` cannot be used together')
          throw new WalnutAdminExceptionNoAccessRolePermission()
        }
      }

      // or mode, use `some` to judge
      if (payloadRoleMode === WalnutAdminConstDecoratorRoleMode.OR) {
        if (roleMode === WalnutAdminConstRoleMode.COMBINE) {
          // combine && or
          canNext = allRoleNames.some((i) => payloadRoles.includes(i))
        } else {
          // switch && or
          canNext = payloadRoles.includes(currentRoleName)
        }
      }
    }

    // only one string, use the same semantic as array + OR（AUTHZ-30，2026-12-10）：
    // SWITCH 只认当前角色（与「switch 只激活当前角色」的产品语义一致），
    // COMBINE 才在 junction 集合里判。旧实现单角色分支恒用 allRoleNames，
    // 一个 SWITCH + visitor 的用户只要 junction 里有 root 就能过 @HasRole(root)。
    if (typeof payloadRole === 'string') {
      canNext =
        roleMode === WalnutAdminConstRoleMode.SWITCH
          ? currentRoleName === payloadRole
          : allRoleNames.includes(payloadRole)
    }

    // can not go ahead, throw custom permission error
    if (!canNext) {
      throw new WalnutAdminExceptionNoAccessRolePermission()
    }

    return canNext
  }
}
