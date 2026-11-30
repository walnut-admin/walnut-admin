import { Body, Controller, Get, HttpCode, HttpStatus } from '@nestjs/common'
import { ApiQuery, ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'

import { WalnutCrudDecorators } from '@walnut-server/crud'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import { WalnutAdminDecoratorQueryArray } from '@walnut-server/decorators/query'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'

import { WalnutAdminDecoratorHasPermission, WalnutAdminDecoratorUser } from '@walnut-server/guards'

import {
  SysDictTypeDTOCreateRequest,
  SysDictTypeDTOCreateResponse,
  SysDictTypeDTODeleteResponse,
  SysDictTypeDTOListRequest,
  SysDictTypeDTOListResponse,
  SysDictTypeDTOReadResponse,
  SysDictTypeDTOResponse,
  SysDictTypeDTOUpdateRequest,
  SysDictTypeDTOUpdateResponse,
  SysDictTypeDTOWithDictDataResponse,
  SysDictTypeService,
} from '@walnut-server/system'
import { SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'

const Permissions = {
  CREATE: 'system:dict:type:create',
  READ: 'system:dict:type:read',
  UPDATE: 'system:dict:type:update',
  DELETE: 'system:dict:type:delete',
  LIST: 'system:dict:type:list',
} as const

const {
  WalnutAdminDecoratorCreate,
  WalnutAdminDecoratorRead,
  WalnutAdminDecoratorUpdate,
  WalnutAdminDecoratorDelete,
  WalnutAdminDecoratorList,
} = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.DICT_TYPE,
  // C2 / D5：create/read/update/delete 的响应面 id 恒有 —— 用响应版 DTO 声明
  // （Safe 继续只做请求派生基座，list 过滤面不受影响）
  DTO: SysDictTypeDTOResponse,
  // list 行是 RealPartialType(SysDictTypeDTOSafe)：字段集一致、全部可选 + 主键 id 必填（P2-6 收尾）。
  listResponseDTO: SysDictTypeDTOListResponse,
})

/**
 * B3 迁移模板（controller 层）：路由参数 ParamMongoId → uuid 参数装饰器；事务句柄
 * `ctx.dbSession` → `ctx.em`；`.toObject()` 移除（PG 实体即 POJO），统一
 * plainToInstance(DTO, entity)。
 */
@Controller(SystemRoutes.DICT_TYPE)
@ApiTags('system/dict/type')
export class SysDictTypeController {
  constructor(private readonly dictTypeService: SysDictTypeService) {}

  // need to put this in front
  @Get('s')
  @HttpCode(HttpStatus.OK)
  // F-49（DOC-13）：入参是**数组**（WalnutAdminDecoratorQueryArray 按 ',' 切分），
  // 原先声明 type: String 把「多个 dict type」写成了单值，客户端会照单传一个串。
  @ApiQuery({
    name: 'types',
    type: [String],
    required: true,
    description:
      'dict types, comma separated (e.g. types=sys_user_status,sys_user_gender); no validation on the values',
  })
  @ApiWalnutOkResponse({
    description: 'get dict data by dict type, support multiple fetch',
    DTO: SysDictTypeDTOWithDictDataResponse,
  })
  async getDictByType(@WalnutAdminDecoratorQueryArray({ fieldName: 'types' }) types: string[]) {
    const dictData = await this.dictTypeService.getByTypeMany(types)

    return dictData.map((i) => plainToInstance(SysDictTypeDTOWithDictDataResponse, i))
  }

  @WalnutAdminDecoratorHasPermission(Permissions.CREATE)
  @WalnutAdminDecoratorCreate()
  async create(@Body() payload: SysDictTypeDTOCreateRequest) {
    return plainToInstance(SysDictTypeDTOCreateResponse, await this.dictTypeService.create(payload))
  }

  @WalnutAdminDecoratorHasPermission(Permissions.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysDictTypeDTOReadResponse, await this.dictTypeService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(Permissions.UPDATE)
  @WalnutAdminDecoratorUpdate()
  async update(
    @Body() payload: SysDictTypeDTOUpdateRequest,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysDictTypeDTOUpdateResponse,
      await this.dictTypeService.update(id, payload),
    )
  }

  @WalnutAdminDecoratorHasPermission(Permissions.DELETE)
  @WalnutAdminDecoratorDelete()
  @WalnutTx()
  async delete(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysDictTypeDTODeleteResponse,
      await this.dictTypeService.delete(id, user.userId, ctx.em),
    )
  }

  @WalnutAdminDecoratorHasPermission(Permissions.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: SysDictTypeDTOListRequest) {
    return plainToInstance(SysDictTypeDTOListResponse, await this.dictTypeService.list(payload))
  }
}
