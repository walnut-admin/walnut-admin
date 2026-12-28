import type { IWalnutAdminConstDecoratorPermissionMode } from '@walnut-server/const/decorator/permissions'
import type { IWalnutAdminAuthorizationProvider } from '../authorization/authorization.port'
import type { WalnutAdminAuthContextMemo } from '../context/auth-context.memo'
import { CanActivate, ExecutionContext, Inject, Injectable, Logger } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { isWalnutAdminVisitorReadOnlyPermission } from '@walnut-server/const/app/permission'
import {
  WalnutAdminConstDecoratorPermissionMetadataKey,
  WalnutAdminConstDecoratorPermissionMode,
} from '@walnut-server/const/decorator/permissions'

import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import isNil from 'lodash/isNil.js'
import { WALNUT_ADMIN_AUTHORIZATION_PROVIDER } from '../authorization/authorization.port'
import { matchesWalnutAdminPermissionList } from '../authorization/permission-matcher'
import { getWalnutAdminAuthContextMemo } from '../context/auth-context.memo'

@Injectable()
export class WalnutAdminGuardPermission implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardPermission.name)

  /**
   * 只依赖授权端口；角色 / 权限的单次计算由 `AuthContextMemo` 承担（与 Role / MFA
   * 同源）——memo 失败时 fail-closed（40105），不回落 AT 快照。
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

  /** 读 memo 的权限串；失败一律 40105（fail-closed，不回退 AT 快照） */
  private async readPermissions(memo: WalnutAdminAuthContextMemo): Promise<readonly string[]> {
    try {
      return await memo.getPermissions()
    } catch (error) {
      this.logger.error(
        `Authorization memo failed; refusing the request (fail-closed): ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      throw new WalnutAdminExceptionNoAccessPermission()
    }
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
      // 盘点：生产代码里本 guard 只有 `@HasPermission`（同时 SetMetadata）与
      // AppKeyCurrentGuard（handler 直写 PERMISSION）两个入口。nil 只能是装配错误，
      // warn 后放行会把漏挂装饰器的端点向所有登录用户开放 —— 一律 fail-closed。
      this.logger.error(
        'Permission guard activated without permission metadata; refusing the request (fail-closed)',
      )
      throw new WalnutAdminExceptionNoAccessPermission()
    }

    const user = request.user

    // by default, we assume that when using this guard, user must have beed logged in
    // if we do not find user on request, just throw
    if (!user) {
      throw new WalnutAdminExceptionNoAccessPermission()
    }

    // 角色快照 / 权限串来自 memo（实时 membership 的单次计算）。
    // memo 创建失败（无 subject / 端口缺失）或读取失败 → 40105（fail-closed，
    // 不回退 AT 快照）。
    const memo = getWalnutAdminAuthContextMemo(request, this.authorizationProvider)

    if (memo === null) {
      this.logger.error('Authorization memo unavailable; refusing the request (fail-closed)')
      throw new WalnutAdminExceptionNoAccessPermission()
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
      throw new WalnutAdminExceptionNoAccessPermission()
    }

    // super 短路：只认显式 `is_super` 属性（effective 选择口径，由 provider 计算），
    // 不再按角色名短路。
    if (snapshot.hasSuper) {
      return true
    }

    // 只读角色（有效选择非空且全为 `is_read_only`）：后缀白名单只是**上限**，仍须由
    // effective 权限集实际授予（否则等于绕过授权表）；判定复用普通分支 matcher
    //（AND/OR 一致，`*` 仍只属于 super）。
    if (snapshot.readOnlyOnly) {
      const permissions = Array.isArray(payloadPermission) ? payloadPermission : [payloadPermission]
      const withinWhiteList = permissions.every((perm) => this.getVisitorWhiteListPermissions(perm))

      if (!withinWhiteList) {
        throw new WalnutAdminExceptionNoAccessPermission()
      }

      const granted = matchesWalnutAdminPermissionList(
        await this.readPermissions(memo),
        payloadPermission,
        payloadPermissionMode === WalnutAdminConstDecoratorPermissionMode.OR ? 'or' : 'and',
        { isRoot: false },
      )

      if (!granted) {
        throw new WalnutAdminExceptionNoAccessPermission()
      }

      return true
    }

    // 精确 + 授予侧通配符（`art.*`）+ AND/OR + `*` 仅 super。
    // 数组未显式 mode 时按 and（fail-closed）—— 旧实现该分支 canNext 保持 true，
    // 漏配 mode 会静默放行。
    const canNext = matchesWalnutAdminPermissionList(
      await this.readPermissions(memo),
      payloadPermission,
      payloadPermissionMode === WalnutAdminConstDecoratorPermissionMode.OR ? 'or' : 'and',
      { isRoot: false },
    )

    // can not go ahead, throw custom permission error
    if (!canNext) {
      throw new WalnutAdminExceptionNoAccessPermission()
    }

    return true
  }
}
