import { Body, Controller, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { JwtAccessGuard } from '@walnut-server/auth'

import { WalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutCrudDecorators } from '@walnut-server/crud'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'

import {
  WalnutAdminDecoratorParamUuid,
  WalnutAdminDecoratorParamUuids,
} from '@walnut-server/decorators/params'
import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
  WalnutAdminDecoratorVisitorDeny,
} from '@walnut-server/guards'
import {
  SysLogAuthDTODeleteResponse,
  SysLogAuthDTOListRequest,
  SysLogAuthDTOListResponse,
  SysLogAuthDTOResponse,
  SysLogAuthService,
} from '@walnut-server/system'
import { Realm, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'

const { WalnutAdminDecoratorDelete, WalnutAdminDecoratorDeleteMany, WalnutAdminDecoratorList } =
  WalnutCrudDecorators({
    title: WalnutAdminConstDecoratorLogOperateTitle.LOG_AUTH,
    // C2：delete 的响应面 id 恒有 —— 用响应版 DTO 声明（SysLogAuthDTO 继续只做派生基座）
    DTO: SysLogAuthDTOResponse,
    // list 行是 RealPartialType(SysLogAuthDTOSafe)：字段集一致、全部可选 + 主键 id 必填（收尾）。
    listResponseDTO: SysLogAuthDTOListResponse,
  })

/**
 * B8 迁移（controller 层，B1 模板）：路由参数 ParamMongoId(s) → uuid 参数装饰器；
 * 事务句柄 `ctx.dbSession` → `ctx.em`（PG 单引擎，B7b 归一口径）；`.toObject()` 移除，
 * 响应组装统一 `plainToInstance(DTO, entity)`。
 */
@Controller(SystemRoutes.LOG_AUTH)
@ApiTags('system/log/auth')
@UseGuards(JwtAccessGuard)
@RequireRealm(Realm.ADMIN)
export class SysLogAuthController {
  constructor(private readonly logAuthService: SysLogAuthService) {}

  @WalnutAdminDecoratorHasPermission(SystemPermissions.LOG.AUTH.DELETE)
  @WalnutAdminDecoratorDelete()
  @WalnutTx()
  async delete(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysLogAuthDTODeleteResponse,
      await this.logAuthService.delete(id, user.userId, ctx.em),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.LOG.AUTH.DELETE_MANY)
  @WalnutAdminDecoratorDeleteMany()
  @WalnutTx()
  async deleteMany(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuids() ids: string[],
  ) {
    const deleted = await this.logAuthService.deleteMany(ids, user.userId, ctx.em)

    return deleted.map((i) => plainToInstance(SysLogAuthDTODeleteResponse, i))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.LOG.AUTH.LIST)
  @WalnutAdminDecoratorList()
  @WalnutAdminDecoratorVisitorDeny()
  async list(@Body() payload: SysLogAuthDTOListRequest) {
    return plainToInstance(SysLogAuthDTOListResponse, await this.logAuthService.list(payload))
  }
}
