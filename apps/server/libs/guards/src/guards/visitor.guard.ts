import type { IWalnutAdminAuthorizationProvider } from '../authorization/authorization.port'
import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Optional,
  SetMetadata,
  UseGuards,
} from '@nestjs/common'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { Role } from '@walnut/contract'
import { WALNUT_ADMIN_AUTHORIZATION_PROVIDER } from '../authorization/authorization.port'
import { getWalnutAdminAuthContextMemo } from '../context/auth-context.memo'

/**
 * visitor 显式拒绝守卫。背景：`GET /system/menu/tree` 返回全量菜单行（含隐藏/停用行与 `permission` 权限串），
 * 此前任何登录用户（含 switchable 的 visitor）都能读。visitor 没有任何管理/导航需求
 * （导航数据来自 `/auth/permissions`，按角色下发），因此对该端点显式拒绝，而不是给菜单树挂 `system:menu:*` —— 后者会破坏普通用户的菜单管理/角色授权视图
 * （permission guard 的 visitor 白名单又恰好放行 `:list`/`:read`，挡不住 visitor）。visitor 判定与 permission/role guard 同口径 —— 用
 * **effectiveRoleMode** + effective currentRoleName（授权端口），不再看 AT/用户行值。
 * 否则 GLOBAL=COMBINE 下 junction=[visitor,admin]、currentRole=visitor 的用户会被
 * 这里按 visitor 拒绝，而 permission/role guard 却按全角色放行（口径不一致）。
 * 端口异常时 **拒绝**（fail-closed）：无法判定是否 visitor 时，宁可挡住菜单树。未登录请求交 JWT 守卫处理（这里放行）。
 */
@Injectable()
export class WalnutAdminGuardVisitorDeny implements CanActivate {
  constructor(
    /** `@Optional` 只为单测/最小上下文；生产组合根必定有绑定 */
    @Optional()
    @Inject(WALNUT_ADMIN_AUTHORIZATION_PROVIDER)
    private readonly authorizationProvider?: IWalnutAdminAuthorizationProvider,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    const user = request.user

    if (!user) {
      return true
    }

    let visitorOnly: boolean

    if (this.authorizationProvider !== undefined) {
      try {
        // 与 Role / Permission / MFA 共用请求级 AuthContextMemo（单次计算）
        const memo = getWalnutAdminAuthContextMemo(request, this.authorizationProvider)
        if (memo === null) {
          throw new WalnutAdminExceptionNoAccessPermission()
        }
        const snapshot = await memo.getRoles()
        // effective 集合恰好只有 visitor（SWITCH 当前 visitor / COMBINE 仅绑定 visitor）
        visitorOnly =
          snapshot.roleNames.length > 0 &&
          snapshot.roleNames.every((roleName) => roleName === Role.VISITOR)
      } catch {
        // fail-closed：无法判定时按 visitor 处理，不把菜单树开给未知状态
        throw new WalnutAdminExceptionNoAccessPermission()
      }
    } else {
      // 最小上下文（单测/无端口）：保持旧口径
      visitorOnly =
        user.roleMode === WalnutAdminConstRoleMode.SWITCH && user.currentRoleName === Role.VISITOR
    }

    if (visitorOnly) {
      throw new WalnutAdminExceptionNoAccessPermission()
    }

    return true
  }
}

/**
 * `@VisitorDeny` 的 metadata 标记（K5）：全局 `WalnutAdminGuardAuthorization` 据此
 * 在方法级 guard 之前复算「visitor-only → 40105」的既有优先级（旧方法级序列里
 * VisitorDeny 排在 Role/Permission 之前）。
 */
export const WALNUT_ADMIN_CONST_DECORATOR_VISITOR_DENY_KEY = Symbol(
  'WALNUT_ADMIN_CONST_DECORATOR_METADATAKEY_VISITOR_DENY',
)

/**
 * @description 标记端点对 visitor 角色关闭（方法级守卫；全局 JWT 守卫先跑，user 已挂载）
 */
export function WalnutAdminDecoratorVisitorDeny() {
  return applyDecorators(
    SetMetadata(WALNUT_ADMIN_CONST_DECORATOR_VISITOR_DENY_KEY, true),
    UseGuards(WalnutAdminGuardVisitorDeny),
  )
}
