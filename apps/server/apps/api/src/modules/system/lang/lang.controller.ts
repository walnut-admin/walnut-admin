import { Body, Controller, Get, HttpCode, HttpStatus } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'

import { WalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'
import { WalnutCrudDecorators } from '@walnut-server/crud'

import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'

import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'

import {
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorCache,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'

import {
  SysLangDTOCreateRequest,
  SysLangDTOCreateResponse,
  SysLangDTOListPublicResponse,
  SysLangDTOListRequest,
  SysLangDTOListResponse,
  SysLangDTOReadResponse,
  SysLangDTOResponse,
  SysLangDTOUpdateRequest,
  SysLangDTOUpdateResponse,
  SysLangService,
} from '@walnut-server/system'
import { ClientType, Realm, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'

const {
  WalnutAdminDecoratorCreate,
  WalnutAdminDecoratorRead,
  WalnutAdminDecoratorUpdate,
  WalnutAdminDecoratorList,
} = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.LANG,
  // C2：create/read/update/delete 的响应面 id 恒有 —— 用响应版 DTO 声明
  // （SysLangDTO 继续只做请求派生基座，list 过滤面不受影响）
  DTO: SysLangDTOResponse,
  // list 行是 RealPartialType(SysLangDTOSafe)：字段集与 SysLangDTO 一致，但全部可选
  // （收尾）。把真实响应类交给 list 装饰器，行 schema 不再把字段标成 required。
  listResponseDTO: SysLangDTOListResponse,
})

/**
 * B2 迁移模板（controller 层）：路由参数 ParamMongoId → uuid 参数装饰器；
 * `.toObject()` 移除（PG 实体即 POJO），统一 plainToInstance(DTO, entity)。
 */
@Controller(SystemRoutes.LANG)
@ApiTags('system/lang')
export class SysLangController {
  constructor(private readonly langService: SysLangService) {}

  @WalnutAdminDecoratorHasPermission(SystemPermissions.LANG.CREATE)
  @WalnutAdminDecoratorCreate()
  @RequireRealm(Realm.ADMIN)
  async create(@Body() payload: SysLangDTOCreateRequest) {
    return plainToInstance(SysLangDTOCreateResponse, await this.langService.create(payload))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.LANG.READ)
  @WalnutAdminDecoratorRead()
  @RequireRealm(Realm.ADMIN)
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysLangDTOReadResponse, await this.langService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.LANG.UPDATE)
  @WalnutAdminDecoratorUpdate()
  @RequireRealm(Realm.ADMIN)
  async update(
    @Body() payload: SysLangDTOUpdateRequest,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(SysLangDTOUpdateResponse, await this.langService.update(id, payload))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.LANG.LIST)
  @WalnutAdminDecoratorList()
  @RequireRealm(Realm.ADMIN)
  async list(@Body() payload: SysLangDTOListRequest) {
    return plainToInstance(SysLangDTOListResponse, await this.langService.list(payload))
  }

  @Get('list/public')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardLockFree()
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardCapFree()
  @WalnutAdminGuardDeviceFree()
  @ApiWalnutOkResponse({
    description: 'get public language list',
    DTO: SysLangDTOListPublicResponse,
    isArray: true,
  })
  @WalnutAdminDecoratorCache({ key: WalnutAdminConstAppCacheKeys.SYS_LANG_LIST_PUBLIC })
  @Public({ reason: 'public language list: static reference data used before login' })
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.ADMIN_MOBILE,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async listPublic() {
    return this.langService.listPublic()
  }
}
