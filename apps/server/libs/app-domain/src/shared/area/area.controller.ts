import { Controller, Get, HttpCode, HttpStatus, Query } from '@nestjs/common'
import { ApiQuery, ApiTags } from '@nestjs/swagger'

import { WalnutAdminDecoratorQueryArray } from '@walnut-server/decorators/query'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import { RequireRealm, WalnutAdminDecoratorHasPermission } from '@walnut-server/guards'
import { WalnutAdminPipeAreaPcode } from '@walnut-server/pipes'
import { AppPermissions, Realm, SharedRoutes } from '@walnut/contract'
import { SharedAreaService } from './area.service'
import { SharedAreaDTO } from './dto/area.dto'

@Controller(SharedRoutes.AREA)
@ApiTags('shared/area')
// 行政区划是纯只读 shared 数据能力：admin / app 两个账号域共用同一 controller（不按端复制）。
// 访问仍受 @HasPermission 约束；Round17 起 app realm 内置 app-user 默认持有两权限，
// 其他 app 角色（无授权）仍 → 40105，需显式授予才可用。
@RequireRealm(Realm.ADMIN, Realm.APP)
export class SharedAreaController {
  constructor(private readonly areaService: SharedAreaService) {}

  @Get('children')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.SHARED.AREA.CHILDREN_LIST)
  @ApiWalnutOkResponse({
    description: 'lazy load cascader data with `pcode`',
    DTO: SharedAreaDTO,
  })
  async getChildren(
    // pcode 形态闸：行政区划码 varchar(12) / 顶层 '0' —— 白名单正则拦注入面（受控 40099）
    @Query('pcode', new WalnutAdminPipeAreaPcode()) pcode: string,
  ) {
    return this.areaService.getChildrenByPcodeWithCache(pcode)
  }

  @Get('feedback')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.SHARED.AREA.FEEDBACK_LIST)
  // F-49（DOC-13）：codes 是**数组**（WalnutAdminDecoratorQueryArray 按 ',' 切分），
  // 原先声明 type: String 与实现不符。
  @ApiQuery({
    name: 'codes',
    type: [String],
    required: true,
    description: 'area codes to give feedback for, comma separated (e.g. codes=110000,120000)',
  })
  @ApiWalnutOkResponse({
    description: 'feedback with whole area tree',
    DTO: SharedAreaDTO,
  })
  async feedback(
    @WalnutAdminDecoratorQueryArray({ fieldName: 'codes' })
    codes: string[],
  ) {
    return this.areaService.feedbackMultiple(codes)
  }
}
