import { Controller, Get, Header, HttpCode, HttpStatus, UseInterceptors } from '@nestjs/common'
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
import { AppMonitorOpsOverviewDTO } from './ops.dto'
import { AppMonitorOpsService } from './ops.service'

/**
 * 只读运维总览（Round12 / task-97，MVP A：折进服务监控页、零 seed）。
 * - 权限同 `app/monitor/server`：admin realm + root/developer OR + VisitorDeny + 复用
 *   `app:monitor:server:system`（不新增权限 / 菜单 / 文案）。
 * - 唯一路由 GET /app/monitor/ops/overview（无 query / body / 写方法 / 清理 / 踢人）。
 * - 走正常成功壳，不挂 @FreeResponse；不在响应签白名单 → 不签 X-Response-Sign。
 * - `Cache-Control: no-store`（服务端自己的 10s 内存缓存另算）。
 */
@Controller(AppRoutes.MONITOR_OPS)
@ApiTags('app/monitor/ops')
@RequireRealm(Realm.ADMIN)
@WalnutAdminDecoratorHasRole([Role.ROOT, Role.DEVELOPER], WalnutAdminConstDecoratorRoleMode.OR)
// visitor 语义闸：运维总览属运维隐私面，visitor 一律 40105（@VisitorDeny 写在 @HasRole 之后，
// 与 AppMonitorServerController 同序；Authorization guard 在角色/权限门前先判 visitor）。
@WalnutAdminDecoratorVisitorDeny()
@UseInterceptors(WalnutAdminInterceptorResponseLooseSerializer)
export class AppMonitorOpsController {
  constructor(private readonly monitorOpsService: AppMonitorOpsService) {}

  @Get('overview')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.SERVER.SYSTEM)
  @ApiWalnutOkResponse({
    description:
      'read-only ops overview: dependency health, auth metric signals (fixed whitelist) and process info',
    DTO: AppMonitorOpsOverviewDTO,
  })
  @Header('Cache-Control', 'no-store')
  async getOverview() {
    return this.monitorOpsService.getOverview()
  }
}
