import type { WalnutTxContext } from '@walnut-server/db'
import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateTitle,
  WalnutAdminConstDecoratorLogOperateType,
} from '@walnut-server/const/decorator/logOperate'
import { WalnutAdminConstDecoratorRoleMode } from '@walnut-server/const/decorator/role'
import { WalnutCrudDecorators } from '@walnut-server/crud'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import {
  WalnutAdminDecoratorParamUuid,
  WalnutAdminDecoratorParamUuids,
} from '@walnut-server/decorators/params'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorHasRole,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'

import { SysDeletedService } from '@walnut-server/system'
import { Realm, Role, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'
import { WalnutAdminDecoratorOperateLog } from '@/decorators/walnut/log.operate.decorator'
import {
  SysDeletedDTORecoverRequest,
  SysDeletedDTOResponse,
  SystemDeletedDTODeleteResponse,
  SystemDeletedDTOListRequest,
  SystemDeletedDTOListResponse,
  SystemDeletedDTOReadResponse,
} from './dto/deleted.dto'

const { WalnutAdminDecoratorRead, WalnutAdminDecoratorDeleteMany, WalnutAdminDecoratorList } =
  WalnutCrudDecorators({
    title: WalnutAdminConstDecoratorLogOperateTitle.DELETED,
    // C2：read 的响应面 id 恒有 —— 用响应版 DTO 声明（Safe 继续只做请求派生基座）
    DTO: SysDeletedDTOResponse,
    // list 行是 RealOmitType(RealPartialType(SysDeletedDTOSafe), ['content'])：
    // content 是 jsonb 旁路，列表行不带（收尾）。
    listResponseDTO: SystemDeletedDTOListResponse,
    extra: {
      needOperateLog: false,
    },
  })

@Controller(SystemRoutes.DELETED)
@ApiTags('system/deleted')
@RequireRealm(Realm.ADMIN)
export class SysDeletedController {
  constructor(private readonly deletedService: SysDeletedService) {}

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DELETED.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SystemDeletedDTOReadResponse, await this.deletedService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DELETED.DELETE_MANY)
  @WalnutAdminDecoratorHasRole(
    [Role.ROOT, Role.DEVELOPER, Role.ADMIN],
    WalnutAdminConstDecoratorRoleMode.OR,
  )
  @WalnutAdminDecoratorDeleteMany()
  async deleteMany(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorParamUuids() ids: string[],
  ) {
    const deleted = await this.deletedService.deleteMany(ids, user.userId)
    return deleted.map((i) => plainToInstance(SystemDeletedDTODeleteResponse, i))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DELETED.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: SystemDeletedDTOListRequest) {
    return plainToInstance(SystemDeletedDTOListResponse, await this.deletedService.list(payload))
  }

  @Post('me/recover')
  @HttpCode(HttpStatus.OK)
  // 接线独立权限点（与管理端 recover 解耦）—— 授予该权限点的角色只能恢复自己删的行（属主校验在 service），不再复用管理端 `system:deleted:recover`。
  // root 仍按 permission.guard 的短路放行；菜单 seed 里 `system:deleted:recover:mine`
  // element 行本就存在，按角色在管理台勾选即可授权。
  @WalnutAdminDecoratorHasPermission(SystemPermissions.DELETED.RECOVER_MINE)
  @WalnutTx()
  // F-18（DOC-07）：recover 两个端点的 200 此前无 schema（handler 返回 boolean）。
  @ApiWalnutOkResponse({
    description: 'recover a deleted row deleted by the current user (owner check in service)',
    primitive: 'boolean',
  })
  async recoverMine(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() payload: SysDeletedDTORecoverRequest,
  ) {
    return this.deletedService.recoverMine(payload, user.userId, ctx.em)
  }

  @Post('recover')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.DELETED.RECOVER)
  @WalnutAdminDecoratorHasRole(
    [Role.ROOT, Role.DEVELOPER, Role.ADMIN],
    WalnutAdminConstDecoratorRoleMode.OR,
  )
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'recover a deleted row (management side; root / developer / admin only)',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.DELETED,
    action: WalnutAdminConstDecoratorLogOperateAction.UPDATE,
    operateType: WalnutAdminConstDecoratorLogOperateType.DELETED_RECOVER,
  })
  async recover(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() payload: SysDeletedDTORecoverRequest,
  ) {
    return this.deletedService.recover(payload, user.userId, ctx.em)
  }
}
