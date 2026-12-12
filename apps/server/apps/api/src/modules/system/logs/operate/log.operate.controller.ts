import { Body, Controller, Get, HttpCode, HttpStatus, UseGuards } from '@nestjs/common'
import { ApiParam, ApiTags } from '@nestjs/swagger'

import { JwtAccessGuard } from '@walnut-server/auth'
import { WalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'
import { WalnutCrudDecorators } from '@walnut-server/crud'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import { RequireRealm, WalnutAdminDecoratorHasPermission } from '@walnut-server/guards'
import {
  assembleSysDevice,
  SysDeviceDTOReadResponse,
  SysLogOperateDTOListRequest,
  SysLogOperateDTOListResponse,
  SysLogOperateDTOReadResponse,
  SysLogOperateDTOResponse,
  SysLogOperateDTOSnapshotResponse,
  SysLogOperateService,
} from '@walnut-server/system'
import { Realm, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'

const { WalnutAdminDecoratorRead, WalnutAdminDecoratorList } = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.LOG_OPERATE,
  // C2：read 的响应面 id 恒有 —— 用响应版 DTO 声明（SysLogOperateDTO 继续只做派生基座）
  DTO: SysLogOperateDTOResponse,
  // list 行是 RealPartialType(SysLogOperateDTOSafe)：字段集一致、全部可选 + 主键 id 必填（收尾）。
  listResponseDTO: SysLogOperateDTOListResponse,
  extra: {
    needOperateLog: false,
  },
})

/**
 * B8 迁移（controller 层，B1 模板）：路由参数 ParamMongoId → uuid 参数装饰器；
 * `.toObject()` 移除（PG 实体即 POJO），响应组装统一 `plainToInstance(DTO, entity)`；
 * 设备行经 assembleSysDevice 组装回 Mongo 版嵌套形态（sr/vp/geoLocation 拍平列还原，
 * B6 device read 同款）。
 */
@Controller(SystemRoutes.LOG_OPERATE)
@ApiTags('system/log/operate')
@UseGuards(JwtAccessGuard)
@RequireRealm(Realm.ADMIN)
export class SysLogOperateController {
  constructor(private readonly logOperateService: SysLogOperateService) {}

  @Get(':id/device')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(
    [SystemPermissions.LOG.OPERATE.READ, SystemPermissions.LOG.OPERATE.GET_DEVICE],
    'and',
  )
  @ApiParam({
    name: 'id',
    type: String,
    required: true,
    description: 'Log Operate ID',
  })
  @ApiWalnutOkResponse({
    description: 'get log operate device',
    DTO: SysDeviceDTOReadResponse,
  })
  async getDevice(@WalnutAdminDecoratorParamUuid() id: string) {
    const device = await this.logOperateService.getDeviceByLogOperateId(id)

    return plainToInstance(SysDeviceDTOReadResponse, device ? assembleSysDevice(device) : null)
  }

  @Get(':id/snapshot')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(
    [SystemPermissions.LOG.OPERATE.READ, SystemPermissions.LOG.OPERATE.GET_SNAPSHOT],
    'and',
  )
  @ApiParam({
    name: 'id',
    type: String,
    required: true,
    description: 'Log Operate ID',
  })
  @ApiWalnutOkResponse({
    description: 'get log operate snapshot after & before',
    DTO: SysLogOperateDTOSnapshotResponse,
  })
  async getSnapshot(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(
      SysLogOperateDTOSnapshotResponse,
      await this.logOperateService.getSnapshot(id),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.LOG.OPERATE.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysLogOperateDTOReadResponse, await this.logOperateService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.LOG.OPERATE.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: SysLogOperateDTOListRequest) {
    return plainToInstance(SysLogOperateDTOListResponse, await this.logOperateService.list(payload))
  }
}
