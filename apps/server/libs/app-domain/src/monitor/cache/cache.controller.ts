import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Logger, Param } from '@nestjs/common'
import { ApiParam, ApiTags } from '@nestjs/swagger'

import { AppTechCacheAppSettingsService, AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateTitle,
} from '@walnut-server/const/decorator/logOperate'
import { WalnutAdminConstDecoratorRoleMode } from '@walnut-server/const/decorator/role'
import { WalnutAdminDecoratorOperateLog, WalnutCrudDecorators } from '@walnut-server/crud'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorHasRole,
} from '@walnut-server/guards'
import { WalnutAdminPipeCacheKey } from '@walnut-server/pipes'
import { fireAndForget } from '@walnut-server/utils/fire-and-forget'
import { AppPermissions, AppRoutes, Realm, Role } from '@walnut/contract'
import {
  AppMonitorCacheDTO,
  AppMonitorCacheDTOListRequest,
  AppMonitorCacheDTOListResponse,
  AppMonitorCacheReadResponseDTO,
} from './dto/cache.dto'

const { WalnutAdminDecoratorList, WalnutAdminDecoratorDelete } = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.APP_CACHE,
  DTO: AppMonitorCacheDTO,
  // list 行是 RealPartialType(AppMonitorCacheDTO)：字段集一致、全部可选（收尾）。
  listResponseDTO: AppMonitorCacheDTOListResponse,
})

@Controller(AppRoutes.MONITOR_CACHE)
@ApiTags('app/monitor/cache')
@RequireRealm(Realm.ADMIN)
@WalnutAdminDecoratorHasRole([Role.ROOT, Role.DEVELOPER], WalnutAdminConstDecoratorRoleMode.OR)
export class AppMonitorCacheController {
  private readonly logger = new Logger(AppMonitorCacheController.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
  ) {}

  @Get(':key')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.CACHE.READ)
  @ApiParam({
    name: 'key',
    type: String,
    required: true,
    description: '应用缓存 key',
  })
  @ApiWalnutOkResponse({
    description: '根据 key 查询 应用缓存',
    DTO: AppMonitorCacheReadResponseDTO,
  })
  // key 形态闸（长度上限 + 字符白名单，写入方形态见 @walnut-server/const/app/cache）：
  // 缓存键原样进 Redis 命令语义面，拦任意串（受控 40099）。read 响应是 `{ value }`（非 list 行），CRUD read 装饰器会复用行 DTO，
  // 这里改为显式 Get + 专用响应 DTO（同 logger read 手法），wire 零变化。
  async read(@Param('key', new WalnutAdminPipeCacheKey()) key: string) {
    // 旧实现 `{ value: void await get(key) }` 把 await 的结果 void 掉 → 恒 undefined，
    // 响应体永远是 `{}`。补 await 后 value 即缓存真实值（缺失键为 null）。
    return {
      value: await this.cacheService.get<unknown>(key),
    }
  }

  // need to define before `WalnutAdminDecoratorDelete`
  @Delete('/clear')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.CACHE.CLEAR)
  // F-18（DOC-07）：clear 此前 200 无 schema（handler 返回 boolean）。
  @ApiWalnutOkResponse({
    description: 'clear the whole app cache',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.APP_CACHE,
    action: WalnutAdminConstDecoratorLogOperateAction.CLEAR,
  })
  async clearCache() {
    await this.cacheService.clear()
    // 防御性失效：全量清缓存不走 setAppSettings；若 APP:SETTING 被清/未来类型变动，
    // 进程内 memo 必须同步失效并广播其他实例（与 deleteCache 同口径）。
    this.cacheAppSettingsService.invalidateMemoForExternalCacheRemoval()
    return true
  }

  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.CACHE.DELETE)
  @WalnutAdminDecoratorDelete('key')
  async deleteCache(@Param('key', new WalnutAdminPipeCacheKey()) key: string) {
    /*
     * 契约：delete 是 **fire-and-forget** —— 响应先于 Redis DEL 落盘，data 恒为空（`void` 表达式值为 undefined，序列化后无 data）。客户端不得把 20000 当作「键已消失」的同步保证；需要确认删除请随后 GET read（键缺失回 value: null）。该语义由 monitor.api-spec 的「响应后键消失（轮询）」用例钉住。
     * C7 review 跟进（防呆）：单条删除与 clear 共用保护集 —— built-in / auth / system 是运行时状态（直调 API 删 AUTH:SESSIONS 会踢人、删 SECURITY:LOCK 绕锁定）。检查必须在 fire-and-forget 之前 await 完：拒绝时抛受控 40099，键保持原样、不做任何删除。
     */
    await this.cacheService.assertDeletable(key)

    // 异常兜底统一走 fireAndForget：rejection 记日志不外泄（Redis 抖动不再是进程级
    // unhandledRejection），即便如此，返回的 res 仍是 void → 响应 data 恒为空（契约不变）。
    const res = fireAndForget(this.cacheService.del(key), this.logger, 'monitor cache delete')

    // L3 防御性失效：这里绕过 setAppSettings 直删 Redis，若删的恰是 APP:SETTING，
    // appSettings 的进程内 memo 不会自愈 —— 无条件清一次（重建只是一次 Redis GET）
    this.cacheAppSettingsService.invalidateMemoForExternalCacheRemoval()

    return res
  }

  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.CACHE.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: AppMonitorCacheDTOListRequest) {
    const res = await this.cacheService.list(payload)

    return new AppMonitorCacheDTOListResponse(res)
  }
}
