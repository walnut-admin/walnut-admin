import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common'
import { ApiParam, ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'
import { WalnutCrudDecorators } from '@walnut-server/crud'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'

import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import {
  SysEmployeeDTOBindUserRequest,
  SysEmployeeDTOCreateRequest,
  SysEmployeeDTOCreateResponse,
  SysEmployeeDTODeleteResponse,
  SysEmployeeDTOListRequest,
  SysEmployeeDTOListResponse,
  SysEmployeeDTOReadResponse,
  SysEmployeeDTOSafe,
  SysEmployeeDTOUpdateRequest,
  SysEmployeeDTOUpdateResponse,
  SysEmployeeService,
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
  title: WalnutAdminConstDecoratorLogOperateTitle.EMPLOYEE,
  DTO: SysEmployeeDTOSafe,
  // list 行是 RealPartialType(SysEmployeeDTOSafe)：字段集一致、全部可选（收尾）。
  listResponseDTO: SysEmployeeDTOListResponse,
})

/**
 * 职工 controller —— 标准 CRUD + 账号绑定/解绑两个动作端点。
 *
 * 绑定/解绑挂 `system:employee:update` 权限点（不新增独立的权限串 —— 人事维护是一组
 * 写操作，拆细会逼角色配置多一个维度；如需审计可后续补自定义 operateLog 类型，
 * 但 log_operate.operation 的 CHECK 是既有枚举，新增值要走新 migration，本批不做）。
 */
@Controller(SystemRoutes.EMPLOYEE)
@ApiTags('system/employee')
@RequireRealm(Realm.ADMIN)
export class SysEmployeeController {
  constructor(private readonly employeeService: SysEmployeeService) {}

  @Post(':id/bind-user')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.EMPLOYEE.UPDATE)
  @WalnutTx()
  @ApiParam({ name: 'id', type: String, required: true, description: 'employee id' })
  @ApiWalnutOkResponse({
    description: 'bind one login account to the employee (one account one employee)',
    DTO: SysEmployeeDTOUpdateResponse,
  })
  async bindUser(
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() payload: SysEmployeeDTOBindUserRequest,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysEmployeeDTOUpdateResponse,
      await this.employeeService.bindUser(id, payload.userId, ctx.em),
    )
  }

  @Post(':id/unbind-user')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.EMPLOYEE.UPDATE)
  @WalnutTx()
  @ApiParam({ name: 'id', type: String, required: true, description: 'employee id' })
  @ApiWalnutOkResponse({
    description: 'unbind the login account from the employee (idempotent)',
    DTO: SysEmployeeDTOUpdateResponse,
  })
  async unbindUser(
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysEmployeeDTOUpdateResponse,
      await this.employeeService.unbindUser(id, ctx.em),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.EMPLOYEE.CREATE)
  @WalnutAdminDecoratorCreate()
  async create(@Body() payload: SysEmployeeDTOCreateRequest) {
    return plainToInstance(SysEmployeeDTOCreateResponse, await this.employeeService.create(payload))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.EMPLOYEE.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysEmployeeDTOReadResponse, await this.employeeService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.EMPLOYEE.UPDATE)
  @WalnutAdminDecoratorUpdate()
  async update(
    @Body() payload: SysEmployeeDTOUpdateRequest,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysEmployeeDTOUpdateResponse,
      await this.employeeService.update(id, payload),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.EMPLOYEE.DELETE)
  @WalnutAdminDecoratorDelete()
  @WalnutTx()
  async delete(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysEmployeeDTODeleteResponse,
      await this.employeeService.delete(id, user.userId, ctx.em),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.EMPLOYEE.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: SysEmployeeDTOListRequest) {
    return plainToInstance(SysEmployeeDTOListResponse, await this.employeeService.list(payload))
  }
}
