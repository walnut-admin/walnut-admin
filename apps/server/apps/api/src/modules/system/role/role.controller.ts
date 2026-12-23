import { Body, Controller } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutCrudDecorators } from '@walnut-server/crud'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'

import {
  SysRoleDTOCreateRequest,
  SysRoleDTOCreateResponse,
  SysRoleDTOListRequest,
  SysRoleDTOListResponse,
  SysRoleDTOReadResponse,
  SysRoleDTOResponse,
  SysRoleDTOUpdateRequest,
  SysRoleDTOUpdateResponse,
  SysRoleService,
} from '@walnut-server/system'

import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import { Realm, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'

const {
  WalnutAdminDecoratorCreate,
  WalnutAdminDecoratorRead,
  WalnutAdminDecoratorUpdate,
  WalnutAdminDecoratorList,
} = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.ROLE,
  // C2：create/read/update 的响应面 id 恒有 —— 用响应版 DTO 声明
  // （Safe 继续只做请求派生基座，list 过滤面不受影响）
  DTO: SysRoleDTOResponse,
  // list 行不是完整 SysRoleDTOResponse：controller 返回的 SysRoleDTOListResponse 只含
  // RealPartialType(SysRoleDTOSafeWithoutMenus)（menus / deptIds 不在行里）。
  // 把真实响应类交给 list 装饰器，swagger 行 schema 才与 wire 一致（收尾）。
  listResponseDTO: SysRoleDTOListResponse,
})

/**
 * B5 迁移模板（controller 层，B1 同款）：路由参数 ParamMongoId → uuid 参数装饰器；
 * `.toObject()` 移除，统一 plainToInstance(DTO, entity)。create/update 加
 * @WalnutTx —— menus 拆 junction 后角色行与关联行必须同事务（Mongo 版
 * 单文档原子，PG 版靠 em 贯通）。
 */
@Controller(SystemRoutes.ROLE)
@ApiTags('system/role')
@RequireRealm(Realm.ADMIN)
export class SysRoleController {
  constructor(private readonly roleService: SysRoleService) {}

  @WalnutAdminDecoratorHasPermission(SystemPermissions.ROLE.CREATE)
  @WalnutAdminDecoratorCreate()
  @WalnutTx()
  async create(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() payload: SysRoleDTOCreateRequest,
  ) {
    return plainToInstance(
      SysRoleDTOCreateResponse,
      await this.roleService.create(payload, ctx.em, user),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.ROLE.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysRoleDTOReadResponse, await this.roleService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.ROLE.UPDATE)
  @WalnutAdminDecoratorUpdate()
  @WalnutTx()
  async update(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
    @Body() payload: SysRoleDTOUpdateRequest,
  ) {
    return plainToInstance(
      SysRoleDTOUpdateResponse,
      await this.roleService.update(id, payload, ctx.em, user),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.ROLE.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: SysRoleDTOListRequest) {
    return plainToInstance(SysRoleDTOListResponse, await this.roleService.list(payload))
  }
}
