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
import { getWalnutAdminAuthContextMemo } from '../context/auth-context.memo'

@Injectable()
export class WalnutAdminGuardRole implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardRole.name)

  constructor(
    private readonly reflector: Reflector,
    /**
     * effectiveRoleMode / 有效角色集合的唯一来源。
     * `@Optional` 只为纯单测 / 最小上下文；生产组合根必定有
     * `WalnutAdminAuthorizationModule` 的绑定。**端口缺失 / memo 失败一律 fail-closed**
     * （40106）—— 不再回退 `request.user` 的 AT 快照：那份 `roleMode` 是用户行值、
     * `roleNames` 是全量 junction，SWITCH 下会重新打开 `@HasRole(root)` 的提权面。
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
      // guard 被直接 UseGuards 却没有 @HasRole 元数据 = 装配错误。旧实现 warn 后
      // `return true`（fail-open）：任何漏挂装饰器的端点会对所有登录用户开放。
      // 生产路径只有 @HasRole 会注入本 guard（元数据恒存在），这里收紧为零破坏。
      this.logger.error(
        'Role guard activated without role metadata; refusing the request (fail-closed)',
      )
      throw new WalnutAdminExceptionNoAccessRolePermission()
    }

    // 空数组 = 没有可满足的角色需求。旧实现 COMBINE 下 every([]) 恒 true ⇒
    // 「任意已登录用户」都能过；按 fail-closed 拒绝。
    if (Array.isArray(payloadRole) && payloadRole.length === 0) {
      this.logger.error('Role guard received an empty role array; refusing the request')
      throw new WalnutAdminExceptionNoAccessRolePermission()
    }

    const user = request.user

    // by default, we assume that when using this guard, user must have beed logged in
    // if we do not find user on request, just simply return false
    if (!user) {
      throw new WalnutAdminExceptionNoAccessRolePermission()
    }

    // 断言口径统一走 `AuthContextMemo` 的 effective 快照（单次计算，与 Permission /
    // MFA 同源）。memo 不可用 / 读取失败 → 40106（fail-closed，不回退 AT 快照）。
    const memo = getWalnutAdminAuthContextMemo(request, this.authorizationProvider)

    if (memo === null) {
      this.logger.error('Authorization memo unavailable; refusing the request (fail-closed)')
      throw new WalnutAdminExceptionNoAccessRolePermission()
    }

    let snapshot: Awaited<ReturnType<typeof memo.getRoles>>

    try {
      snapshot = await memo.getRoles()
    } catch (error) {
      this.logger.error(
        `Authorization memo failed; refusing the request (fail-closed): ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      throw new WalnutAdminExceptionNoAccessRolePermission()
    }

    const roleMode: IWalnutAdminAccessTokenPayload['roleMode'] = snapshot.effectiveRoleMode
    const roleNames: string[] = snapshot.roleNames
    const currentRoleName: string = snapshot.currentRoleName

    // 装饰器角色是内置 `Role` 常量（RoleType），与运行时角色名（可能含自定义 string）
    // 比较时按 string 视图处理，不做类型断言。
    const payloadRoles: readonly string[] = Array.isArray(payloadRole) ? payloadRole : [payloadRole]

    // if current effective role mode is combine
    // and current user has root role, just return true
    // `includes` 取代「首位角色」—— root 短路不应依赖展示顺序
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

    // 数组未显式 mode 时按 AND（fail-closed）—— 旧实现两个分支都不命中，canNext
    // 保持默认 true，漏配 mode 等于「任意已登录用户可过」。
    const effectiveRoleMode = payloadRoleMode ?? WalnutAdminConstDecoratorRoleMode.AND

    // handle role strings
    if (Array.isArray(payloadRole)) {
      // and mode, use `every` to judge
      if (effectiveRoleMode === WalnutAdminConstDecoratorRoleMode.AND) {
        if (roleMode === WalnutAdminConstRoleMode.COMBINE) {
          // combine && and
          canNext = payloadRole.every((i) => allRoleNames.includes(i))
        } else {
          // switch && and 旧实现只打日志、canNext 保持默认 true —— 误配
          // （数组角色 + 默认 mode='and' + switchable 用户）会静默放行任意角色，是安全
          // 陷阱。当前全部数组调用方都显式传 'or'（device/log.operate），修复零破坏；未来误配由 40106 受控拒绝，不再放行。
          this.logger.error('Role `and` decorator and role mode `switch` cannot be used together')
          throw new WalnutAdminExceptionNoAccessRolePermission()
        }
      }

      // or mode, use `some` to judge
      if (effectiveRoleMode === WalnutAdminConstDecoratorRoleMode.OR) {
        if (roleMode === WalnutAdminConstRoleMode.COMBINE) {
          // combine && or
          canNext = allRoleNames.some((i) => payloadRoles.includes(i))
        } else {
          // switch && or
          canNext = payloadRoles.includes(currentRoleName)
        }
      }
    }

    // only one string, use the same semantic as array + OR：
    // SWITCH 只认当前角色（与「switch 只激活当前角色」的产品语义一致），COMBINE 才在 junction 集合里判。旧实现单角色分支恒用 allRoleNames，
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
