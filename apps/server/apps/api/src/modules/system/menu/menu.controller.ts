import { Body, Controller, Get, HttpCode, HttpStatus } from '@nestjs/common'
import { ApiQuery, ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'
import { WalnutCrudDecorators } from '@walnut-server/crud'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import { WalnutAdminDecoratorQueryDeleteCascade } from '@walnut-server/decorators/query'

import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'

import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
  WalnutAdminDecoratorVisitorDeny,
} from '@walnut-server/guards'

import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import {
  assembleSysMenu,
  SysMenuDTOCreateRequest,
  SysMenuDTOCreateResponse,
  SysMenuDTODeleteResponse,
  SysMenuDTOListRequest,
  SysMenuDTOListResponse,
  SysMenuDTOReadResponse,
  SysMenuDTOResponse,
  SysMenuDTOTreeResponse,
  SysMenuDTOUpdateRequest,
  SysMenuDTOUpdateResponse,
  SysMenuService,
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
  title: WalnutAdminConstDecoratorLogOperateTitle.MENU,
  // C2：create/read/update/delete 的响应面 id 恒有 —— 用响应版 DTO 声明
  // （Safe 继续只做请求派生基座，list 过滤面不受影响）
  DTO: SysMenuDTOResponse,
  // list 行是 RealPartialType(SysMenuDTOSafe)：字段集一致、全部可选 + 主键 id 必填（收尾）。
  listResponseDTO: SysMenuDTOListResponse,
})

/**
 * B5 迁移模板（controller 层，B1 同款）：路由参数 ParamMongoId → uuid 参数装饰器；
 * 事务句柄 `ctx.dbSession` → `ctx.em`；`.toObject()` 移除，改在原位置调
 * `assembleSysMenu`（19 拍平列 → meta 对象出参组装，DTO 层 helper）后
 * plainToInstance(DTO, entity)。
 */
@Controller(SystemRoutes.MENU)
@ApiTags('system/menu')
@RequireRealm(Realm.ADMIN)
export class SysMenuController {
  constructor(private readonly menuService: SysMenuService) {}

  // need to put this in front
  @Get('tree')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'return full menu tree and tree without type element',
    // 响应真身是 SysMenuDTOTreeResponse（fullTree / treeWithoutTypeElement /
    // menuActiveNamesOptions），此前文档只挂了单节点 SysMenuDTOTree —— OpenAPI
    // codegen 一期修正（响应 DTO 三字段补齐 ApiProperty 后可完整反射）
    DTO: SysMenuDTOTreeResponse,
  })
  // 菜单树含全量菜单行与 permission 权限串 —— visitor 显式拒绝。不挂 system:menu:* 的原因：tree 是菜单管理/角色授权视图的数据源（useMenuTree），
  // 普通非 root 用户可能被授予菜单管理权；permission guard 的 visitor 白名单又恰好
  // 放行 :list/:read，挡不住 visitor。导航数据走 /auth/permissions，不受本守卫影响。
  @WalnutAdminDecoratorVisitorDeny()
  async getTree() {
    const res = await this.menuService.getMenuTreeAndTreeWithoutTypeElement()
    // 节点行是组装后的 POJO（拍平列 + meta），经 @Type 元数据转成 SysMenuDTOTree 链
    return plainToInstance(SysMenuDTOTreeResponse, res)
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.MENU.CREATE)
  @WalnutAdminDecoratorCreate()
  async create(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Body() payload: SysMenuDTOCreateRequest,
  ) {
    return plainToInstance(
      SysMenuDTOCreateResponse,
      assembleSysMenu(await this.menuService.create(payload, user)),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.MENU.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysMenuDTOReadResponse, assembleSysMenu(await this.menuService.read(id)))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.MENU.UPDATE)
  @WalnutAdminDecoratorUpdate()
  async update(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Body() payload: SysMenuDTOUpdateRequest,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysMenuDTOUpdateResponse,
      assembleSysMenu(await this.menuService.update(id, payload, user)),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.MENU.DELETE)
  @WalnutAdminDecoratorDelete()
  @WalnutTx()
  // F-50（DOC-14）：_cascade 由 WalnutAdminDecoratorQueryDeleteCascade 生成，
  // 实现链是 DefaultValuePipe(0) + ParseIntPipe + 枚举管道 ⇒ **可选**（默认 0），
  // 而 Nest 对 @Query('_cascade') 的反射声明恒为 required: true。这里显式改回 false。
  @ApiQuery({
    name: '_cascade',
    required: false,
    type: Number,
    enum: [0, 1],
    description:
      '0 (default) = soft-delete the menu only; 1 = also cascade soft-delete the locale rows sharing the same title',
  })
  async delete(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
    @WalnutAdminDecoratorQueryDeleteCascade() cascade: number,
  ) {
    return plainToInstance(
      SysMenuDTODeleteResponse,
      assembleSysMenu(await this.menuService.delete(id, user.userId, cascade, ctx.em, user)),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.MENU.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: SysMenuDTOListRequest) {
    const res = await this.menuService.list(payload)

    return plainToInstance(SysMenuDTOListResponse, {
      data: res.data.map((entity) => assembleSysMenu(entity)),
      total: res.total,
    })
  }
}
