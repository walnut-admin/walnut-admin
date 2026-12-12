import { Body, Controller } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'
import { WalnutCrudDecorators } from '@walnut-server/crud'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'

import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import {
  SysPostDTOCreateRequest,
  SysPostDTOCreateResponse,
  SysPostDTODeleteResponse,
  SysPostDTOListRequest,
  SysPostDTOListResponse,
  SysPostDTOReadResponse,
  SysPostDTOSafe,
  SysPostDTOUpdateRequest,
  SysPostDTOUpdateResponse,
  SysPostService,
} from '@walnut-server/system'
import { Realm, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'

const {
  WalnutAdminDecoratorCreate,
  WalnutAdminDecoratorRead,
  WalnutAdminDecoratorUpdate,
  WalnutAdminDecoratorDelete,
  WalnutAdminDecoratorList,
} = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.POST,
  DTO: SysPostDTOSafe,
  // list 行是 RealPartialType(SysPostDTOSafe)：字段集一致、全部可选（收尾）。
  listResponseDTO: SysPostDTOListResponse,
})

/** 岗位 controller —— 平表标准 CRUD（无树端点） */
@Controller(SystemRoutes.POST)
@ApiTags('system/post')
@RequireRealm(Realm.ADMIN)
export class SysPostController {
  constructor(private readonly postService: SysPostService) {}

  @WalnutAdminDecoratorHasPermission(SystemPermissions.POST.CREATE)
  @WalnutAdminDecoratorCreate()
  async create(@Body() payload: SysPostDTOCreateRequest) {
    return plainToInstance(SysPostDTOCreateResponse, await this.postService.create(payload))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.POST.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysPostDTOReadResponse, await this.postService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.POST.UPDATE)
  @WalnutAdminDecoratorUpdate()
  async update(
    @Body() payload: SysPostDTOUpdateRequest,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(SysPostDTOUpdateResponse, await this.postService.update(id, payload))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.POST.DELETE)
  @WalnutAdminDecoratorDelete()
  @WalnutTx()
  async delete(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysPostDTODeleteResponse,
      await this.postService.delete(id, user.userId, ctx.em),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.POST.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: SysPostDTOListRequest) {
    return plainToInstance(SysPostDTOListResponse, await this.postService.list(payload))
  }
}
