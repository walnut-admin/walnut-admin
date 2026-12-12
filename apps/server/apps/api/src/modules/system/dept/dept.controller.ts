import { Body, Controller, Get, HttpCode, HttpStatus, Query } from '@nestjs/common'
import { ApiQuery, ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'
import { WalnutCrudDecorators } from '@walnut-server/crud'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import { WalnutAdminExceptionInvalidID } from '@walnut-server/exceptions/base/400'

import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import {
  SysDeptDTOCreateRequest,
  SysDeptDTOCreateResponse,
  SysDeptDTODeleteResponse,
  SysDeptDTOListRequest,
  SysDeptDTOListResponse,
  SysDeptDTOReadResponse,
  SysDeptDTOResponse,
  SysDeptDTOTree,
  SysDeptDTOUpdateRequest,
  SysDeptDTOUpdateResponse,
  SysDeptService,
} from '@walnut-server/system'
import { Realm, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { isUuid } from '@walnut/contract/id'
import { plainToInstance } from 'class-transformer'

const {
  WalnutAdminDecoratorCreate,
  WalnutAdminDecoratorRead,
  WalnutAdminDecoratorUpdate,
  WalnutAdminDecoratorDelete,
  WalnutAdminDecoratorList,
} = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.DEPT,
  // C2：create/read/update/delete 的响应面 id 恒有 —— 用响应版 DTO 声明
  // （Safe 继续只做请求派生基座，list 过滤面不受影响）
  DTO: SysDeptDTOResponse,
  // list 行是 RealPartialType(SysDeptDTOSafe)：字段集一致、全部可选 + 主键 id 必填（收尾）。
  listResponseDTO: SysDeptDTOListResponse,
})

// children 的 parentId 是可选 query（缺省 = 根层）：与路由参数的必填 pipe 不同，
// 这里做「给了就必须是 uuid」的语法级校验（真源 `@walnut/contract/id`），非法值回 40002

/**
 * 部门 controller —— 标准 CRUD + 三个只读树端点：
 * - `GET tree`：全量树（children 嵌套，管理页树表格的数据源）；
 * - `GET children?parentId=`：按父查一层（缺省根层；懒加载/级联选择器）；
 * - `GET :id/subtree`：递归 CTE 子树（含深度与 CYCLE 兜底，数据权限的「本部门及以下」取数口）。
 *
 * 路由声明顺序有要求：`tree` / `children` 必须先于 `:id`（Nest 按声明序匹配）。
 */
@Controller(SystemRoutes.DEPT)
@ApiTags('system/dept')
@RequireRealm(Realm.ADMIN)
export class SysDeptController {
  constructor(private readonly deptService: SysDeptService) {}

  @Get('tree')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.DEPT.LIST)
  @ApiWalnutOkResponse({
    description: 'return full dept tree',
    DTO: SysDeptDTOTree,
    isArray: true,
  })
  async tree() {
    return plainToInstance(SysDeptDTOTree, await this.deptService.tree())
  }

  @Get('children')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.DEPT.LIST)
  @ApiQuery({
    name: 'parentId',
    type: String,
    required: false,
    description: 'parent dept id, omitted => root level',
  })
  @ApiWalnutOkResponse({
    description: 'return direct children of one dept',
    DTO: SysDeptDTOResponse,
    isArray: true,
  })
  async children(@Query('parentId') parentId?: string) {
    if (parentId !== undefined && parentId !== '' && !isUuid(parentId)) {
      throw new WalnutAdminExceptionInvalidID()
    }

    const normalized = parentId === undefined || parentId === '' ? null : parentId
    return plainToInstance(SysDeptDTOResponse, await this.deptService.children(normalized))
  }

  @Get(':id/subtree')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.DEPT.LIST)
  @ApiWalnutOkResponse({
    description: 'return the subtree rooted at one dept (recursive CTE)',
    DTO: SysDeptDTOTree,
  })
  async subtree(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysDeptDTOTree, await this.deptService.subtree(id))
  }

  // F-25：create / update 与 delete 统一事务口径 —— service 的「查重 / 存在性 / 防环」
  // 前置校验与随后的写腿必须在同一事务里（并把 em 逐层透传），否则校验与写入之间
  // 存在可被并发穿过的窗口；update 的防环读腿还要在事务内加行锁（见 service）。
  @WalnutAdminDecoratorHasPermission(SystemPermissions.DEPT.CREATE)
  @WalnutAdminDecoratorCreate()
  @WalnutTx()
  async create(@WalnutTxSession() ctx: WalnutTxContext, @Body() payload: SysDeptDTOCreateRequest) {
    return plainToInstance(SysDeptDTOCreateResponse, await this.deptService.create(payload, ctx.em))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DEPT.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysDeptDTOReadResponse, await this.deptService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DEPT.UPDATE)
  @WalnutAdminDecoratorUpdate()
  @WalnutTx()
  async update(
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() payload: SysDeptDTOUpdateRequest,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysDeptDTOUpdateResponse,
      await this.deptService.update(id, payload, ctx.em),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DEPT.DELETE)
  @WalnutAdminDecoratorDelete()
  @WalnutTx()
  async delete(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysDeptDTODeleteResponse,
      await this.deptService.delete(id, user.userId, ctx.em),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DEPT.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: SysDeptDTOListRequest) {
    return plainToInstance(SysDeptDTOListResponse, await this.deptService.list(payload))
  }
}
