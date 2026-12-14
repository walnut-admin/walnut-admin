import { Controller, Get, HttpCode, HttpStatus, UseInterceptors } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstDecoratorRoleMode } from '@walnut-server/const/decorator/role'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorHasRole,
  WalnutAdminDecoratorVisitorDeny,
  WalnutAdminInterceptorResponseLooseSerializer,
} from '@walnut-server/guards'

import { AppPermissions, AppRoutes, Realm, Role } from '@walnut/contract'

import {
  AppMonitorServerDTOBattery,
  AppMonitorServerDTOCPU,
  AppMonitorServerDTODisk,
  AppMonitorServerDTOMem,
  AppMonitorServerDTONetwork,
  AppMonitorServerDTOOS,
  AppMonitorServerDTOSystem,
  AppMonitorServerDTOTime,
} from './server.dto'
import { AppMonitorServerService } from './server.service'

@Controller(AppRoutes.MONITOR_SERVER)
// F-48（DOC-12）：本 controller 此前**没有** @ApiTags，Scalar / openapi.json 里它的操作
// 落在无标签组 —— 按「标签 = 路由前缀」的全站口径补上（与 app/monitor/cache 等一致）。
@ApiTags('app/monitor/server')
@RequireRealm(Realm.ADMIN)
@WalnutAdminDecoratorHasRole([Role.ROOT, Role.DEVELOPER], WalnutAdminConstDecoratorRoleMode.OR)
// visitor 语义闸：宿主机 CPU / 内存 / OS / 磁盘 / 网卡属于运维隐私面，visitor 一律 40105。
// 装饰器按**自下而上**应用于类元数据，因此本行写在 @HasRole 之后（下方）才是「visitor
// 闸先于角色门」——否则 visitor 会先吃角色门的 40106，错误码与产品语义不一致。
@WalnutAdminDecoratorVisitorDeny()
@UseInterceptors(WalnutAdminInterceptorResponseLooseSerializer)
export class AppMonitorServerController {
  constructor(private readonly monitorServerService: AppMonitorServerService) {}

  @Get('cpu')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.SERVER.CPU)
  @ApiWalnutOkResponse({
    description: 'get server CPU info (systeminformation subset)',
    DTO: AppMonitorServerDTOCPU,
  })
  async getCpu() {
    return new AppMonitorServerDTOCPU(await this.monitorServerService.cpu())
  }

  @Get('mem')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.SERVER.MEMORY)
  @ApiWalnutOkResponse({
    description: 'get server memory info (systeminformation subset)',
    DTO: AppMonitorServerDTOMem,
  })
  async getMem() {
    return new AppMonitorServerDTOMem(await this.monitorServerService.memory())
  }

  @Get('os')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.SERVER.OS)
  @ApiWalnutOkResponse({
    description: 'get server OS info (systeminformation subset)',
    DTO: AppMonitorServerDTOOS,
  })
  async getOS() {
    return new AppMonitorServerDTOOS(await this.monitorServerService.os())
  }

  @Get('sys')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.SERVER.SYSTEM)
  @ApiWalnutOkResponse({
    description: 'get server system info (systeminformation subset)',
    DTO: AppMonitorServerDTOSystem,
  })
  async getSys() {
    return new AppMonitorServerDTOSystem(await this.monitorServerService.system())
  }

  @Get('disk')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.SERVER.DISK)
  @ApiWalnutOkResponse({
    description: 'get server disk layout (systeminformation subset)',
    DTO: AppMonitorServerDTODisk,
    isArray: true,
  })
  async getDisk() {
    return (await this.monitorServerService.disk()).map((i) => new AppMonitorServerDTODisk(i))
  }

  @Get('battery')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.SERVER.BATTERY)
  @ApiWalnutOkResponse({
    description: 'get server battery info (systeminformation subset)',
    DTO: AppMonitorServerDTOBattery,
  })
  async getBattery() {
    return new AppMonitorServerDTOBattery(await this.monitorServerService.battery())
  }

  @Get('time')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.SERVER.TIME)
  @ApiWalnutOkResponse({
    description: 'get server time info (systeminformation subset)',
    DTO: AppMonitorServerDTOTime,
  })
  async getTime() {
    return new AppMonitorServerDTOTime(await this.monitorServerService.time())
  }

  @Get('network')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.SERVER.NETWORK)
  @ApiWalnutOkResponse({
    description: 'get server network info (systeminformation subset)',
    DTO: AppMonitorServerDTONetwork,
  })
  async getNetwork() {
    return new AppMonitorServerDTONetwork(await this.monitorServerService.network())
  }
}
