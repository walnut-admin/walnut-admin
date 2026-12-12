import { Body, Controller } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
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
} from '@walnut-server/guards'
import {
  SysDictDataDTOCreateRequest,
  SysDictDataDTOCreateResponse,
  SysDictDataDTODeleteResponse,
  SysDictDataDTOListRequest,
  SysDictDataDTOListResponse,
  SysDictDataDTOReadResponse,
  SysDictDataDTOResponse,
  SysDictDataDTOUpdateRequest,
  SysDictDataDTOUpdateResponse,
  SysDictDataService,
} from '@walnut-server/system'
import { Realm, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'

const {
  WalnutAdminDecoratorCreate,
  WalnutAdminDecoratorRead,
  WalnutAdminDecoratorUpdate,
  WalnutAdminDecoratorDelete,
  WalnutAdminDecoratorDeleteMany,
  WalnutAdminDecoratorList,
} = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.DICT_DATA,
  // C2：create/read/update/delete 的响应面 id 恒有 —— 用响应版 DTO 声明
  // （Safe 继续只做请求派生基座，list 过滤面不受影响）
  DTO: SysDictDataDTOResponse,
  // list 行是 RealPartialType(SysDictDataDTOSafe)：字段集一致、全部可选 + 主键 id 必填（收尾）。
  listResponseDTO: SysDictDataDTOListResponse,
})

/**
 * B3 迁移模板（controller 层）：路由参数 ParamMongoId → uuid 参数装饰器；事务句柄
 * `ctx.dbSession` → `ctx.em`（dict data 与级联删的 locale 都在 PG 侧，同一事务）；
 * `.toObject()` 移除，统一 plainToInstance(DTO, entity)。
 */
@Controller(SystemRoutes.DICT_DATA)
@ApiTags('system/dict/data')
@RequireRealm(Realm.ADMIN)
export class SysDictDataController {
  constructor(private readonly dictDataService: SysDictDataService) {}

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DICT.DATA.CREATE)
  @WalnutAdminDecoratorCreate()
  async create(@Body() payload: SysDictDataDTOCreateRequest) {
    return plainToInstance(SysDictDataDTOCreateResponse, await this.dictDataService.create(payload))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DICT.DATA.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysDictDataDTOReadResponse, await this.dictDataService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DICT.DATA.UPDATE)
  @WalnutAdminDecoratorUpdate()
  async update(
    @Body() payload: SysDictDataDTOUpdateRequest,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysDictDataDTOUpdateResponse,
      await this.dictDataService.update(id, payload),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DICT.DATA.DELETE)
  @WalnutAdminDecoratorDelete()
  @WalnutTx()
  async delete(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysDictDataDTODeleteResponse,
      await this.dictDataService.delete(id, user.userId, ctx.em),
    )
  }

  // 修复：SystemPermissions.DICT.DATA.DELETE_MANY 常量原已存在但装饰器未接线，
  // 路由 40400；补挂 deleteMany（逐行软删 + locale 级联软删，与单删同语义）。
  @WalnutAdminDecoratorHasPermission(SystemPermissions.DICT.DATA.DELETE_MANY)
  @WalnutAdminDecoratorDeleteMany()
  @WalnutTx()
  async deleteMany(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuids() ids: string[],
  ) {
    const deleted = await this.dictDataService.deleteMany(ids, user.userId, ctx.em)

    return deleted.map((i) => plainToInstance(SysDictDataDTODeleteResponse, i))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DICT.DATA.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: SysDictDataDTOListRequest) {
    return plainToInstance(SysDictDataDTOListResponse, await this.dictDataService.list(payload))
  }
}
