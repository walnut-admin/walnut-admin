import type { WalnutTxContext } from '@walnut-server/db'
import { Body, Controller, Get, HttpCode, HttpStatus, Patch, Post, Req } from '@nestjs/common'
import { ApiParam, ApiTags } from '@nestjs/swagger'
import {
  WalnutAdminConstCookieKeys,
  WalnutAdminConstDeviceCookieMaxAge,
} from '@walnut-server/const/app/cookie'
import {
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateTitle,
  WalnutAdminConstDecoratorLogOperateType,
} from '@walnut-server/const/decorator/logOperate'
import { WalnutAdminConstDecoratorRoleMode } from '@walnut-server/const/decorator/role'
import { AppTechCookieService } from '@walnut-server/cookie'
import { WalnutCrudDecorators } from '@walnut-server/crud'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'

import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorHasRole,
  WalnutAdminDecoratorThrottle,
  WalnutAdminDecoratorUser,
  WalnutAdminDecoratorVisitorDeny,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardRequireSensitive,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security'
import {
  assembleSysDevice,
  SysDeviceDTOInitialRequest,
  SysDeviceDTOInitialResponse,
  SysDeviceDTOListRequest,
  SysDeviceDTOListResponse,
  SysDeviceDTOReadResponse,
  SysDeviceDTOResponse,
  SysDeviceService,
  SysDeviceSettingService,
} from '@walnut-server/system'
import { ClientType, Realm, Role, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'
import { WalnutAdminDecoratorOperateLog } from '@/decorators/walnut/log.operate.decorator'
import { SysUserDTOReadResponse } from '@/modules/system/user/dto/user.dto'
import { SysDeviceDTOHistoryUsersResponse } from './dto/device.history-users.dto'

const { WalnutAdminDecoratorRead, WalnutAdminDecoratorList } = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.DEVICE,
  // C2：read 的响应面 id 恒有 —— 用响应版 DTO 声明（Safe 继续只做请求派生基座）
  DTO: SysDeviceDTOResponse,
  // list 行不是完整 SysDeviceDTOResponse：controller 返回的 SysDeviceDTOListResponse 只 pick
  // id/active/banned/locked/deviceId/riskScore/deviceName/sr/hardwareInfo/deviceInfo/locationInfo
  // （收尾）。把真实响应类交给 list 装饰器，swagger 行 schema 才与 wire 一致。
  listResponseDTO: SysDeviceDTOListResponse,
})

/**
 * B6 迁移（controller 层，B1 同款）：路由参数 ParamMongoId → uuid 参数装饰器；
 * 事务句柄 `ctx.dbSession` → `ctx.em`；`.toObject()` 移除，出参统一 plainToInstance，
 * 实体经 assembleSysDevice 组装回 Mongo 版嵌套形态（sr/vp/geoLocation 拍平列还原）。
 */
@Controller(SystemRoutes.DEVICE)
@ApiTags('system/device')
export class SysDeviceController {
  constructor(
    private readonly deviceService: SysDeviceService,
    private readonly cookieService: AppTechCookieService,
  ) {}

  @Post('initial')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardCapFree()
  @WalnutAdminGuardDeviceFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'initialize current device (echo deviceId + derived geo ip fields)',
    DTO: SysDeviceDTOInitialResponse,
  })
  @WalnutAdminDecoratorThrottle(SysDeviceSettingService)
  @Public({ reason: 'device bootstrap: anonymous clients register a server-signed device cookie' })
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async initial(
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: SysDeviceDTOInitialRequest,
  ) {
    const { deviceId, locationInfo, issueDeviceCookie } = await this.deviceService.initial(
      req,
      payload,
      ctx.em,
    )

    // 有效期与「滑动续期」同源在 const/app/cookie；只有新签设备 / 已持签名 cookie 的浏览器重签
    // 才下发 DEVICE_ID cookie。非浏览器 header 复用（reuseExistingRow）只回显、不签 cookie ——
    // 否则匿名方拿既有 deviceId + 声明端 header 就能换到该设备的签名 cookie。
    if (issueDeviceCookie) {
      this.cookieService.setResponseCookie(req, [
        {
          key: WalnutAdminConstCookieKeys.DEVICE_ID,
          value: deviceId,
          options: {
            maxAge: WalnutAdminConstDeviceCookieMaxAge,
          },
        },
      ])
    }

    return new SysDeviceDTOInitialResponse({
      deviceId,
      latitude: locationInfo.latitude,
      longitude: locationInfo.longitude,
      countryCode: locationInfo.countryCode,
    })
  }

  @Get(':id/current-active-user')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(
    [SystemPermissions.DEVICE.READ, SystemPermissions.DEVICE.GET_CURRENT_USER],
    'and',
  )
  @WalnutAdminDecoratorHasRole(
    [Role.ROOT, Role.DEVELOPER, Role.ADMIN],
    WalnutAdminConstDecoratorRoleMode.OR,
  )
  @ApiParam({
    name: 'id',
    type: String,
    required: true,
    description: 'Device ID',
  })
  @ApiWalnutOkResponse({
    description: 'get current user of device',
    DTO: SysUserDTOReadResponse,
  })
  @WalnutAdminDecoratorVisitorDeny()
  @RequireRealm(Realm.ADMIN)
  async getCurrentUser(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysUserDTOReadResponse,
      (await this.deviceService.getCurrentActiveUser(id, user.userId)) ?? {},
    )
  }

  @Get(':id/history-users')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(
    [SystemPermissions.DEVICE.READ, SystemPermissions.DEVICE.GET_HISTORY_USERS],
    'and',
  )
  @WalnutAdminDecoratorHasRole(
    [Role.ROOT, Role.DEVELOPER, Role.ADMIN],
    WalnutAdminConstDecoratorRoleMode.OR,
  )
  @ApiParam({
    name: 'id',
    type: String,
    required: true,
    description: 'Device ID',
  })
  @ApiWalnutOkResponse({
    description: 'get history users of current device',
    DTO: SysDeviceDTOHistoryUsersResponse,
    // 处理器 plainToInstance 的是数组（历史活跃用户列表），装饰漏 isArray 会把
    // openapi data 写成单对象；wire 零变化（admin getDeviceHistoryUsersAPI 已按数组消费）
    isArray: true,
  })
  @WalnutAdminDecoratorVisitorDeny()
  @RequireRealm(Realm.ADMIN)
  async getHistoryUsers(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      SysDeviceDTOHistoryUsersResponse,
      await this.deviceService.getHistoryUsersByDeviceId(id, user.userId),
    )
  }

  @Patch(':id/lock')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(
    [SystemPermissions.DEVICE.READ, SystemPermissions.DEVICE.LOCK],
    'and',
  )
  // 破坏性 by-id 写与 list 同口径：设备行没有 user_id 列，数据权限只能按在线用户判定；
  // 角色门是「谁有资格管理设备」的第一道边界（自定义角色即便持有权限点也不放行）。
  @WalnutAdminDecoratorHasRole(
    [Role.ROOT, Role.DEVELOPER, Role.ADMIN],
    WalnutAdminConstDecoratorRoleMode.OR,
  )
  @WalnutTx()
  @ApiParam({
    name: 'id',
    type: String,
    required: true,
    description: 'Device ID',
  })
  @ApiWalnutOkResponse({
    description: 'lock current device',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.DEVICE,
    action: WalnutAdminConstDecoratorLogOperateAction.UPDATE,
    operateType: WalnutAdminConstDecoratorLogOperateType.DEVICE_LOCK,
  })
  @RequireRealm(Realm.ADMIN)
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    allowChoose: true,
  })
  async lock(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return this.deviceService.lock(id, user.userId, ctx.em)
  }

  @Patch(':id/unlock')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(
    [SystemPermissions.DEVICE.READ, SystemPermissions.DEVICE.UNLOCK],
    'and',
  )
  @WalnutAdminDecoratorHasRole(
    [Role.ROOT, Role.DEVELOPER, Role.ADMIN],
    WalnutAdminConstDecoratorRoleMode.OR,
  )
  @WalnutTx()
  @ApiParam({
    name: 'id',
    type: String,
    required: true,
    description: 'Device ID',
  })
  @ApiWalnutOkResponse({
    description: 'unlock current device',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.USER,
    action: WalnutAdminConstDecoratorLogOperateAction.UPDATE,
    operateType: WalnutAdminConstDecoratorLogOperateType.DEVICE_UNLOCK,
  })
  @RequireRealm(Realm.ADMIN)
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    allowChoose: true,
  })
  async unlock(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return this.deviceService.unlock(id, user.userId, ctx.em)
  }

  @Patch(':id/ban')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(
    [SystemPermissions.DEVICE.READ, SystemPermissions.DEVICE.BAN],
    'and',
  )
  @WalnutAdminDecoratorHasRole(
    [Role.ROOT, Role.DEVELOPER, Role.ADMIN],
    WalnutAdminConstDecoratorRoleMode.OR,
  )
  @WalnutTx()
  @ApiParam({
    name: 'id',
    type: String,
    required: true,
    description: 'Device ID',
  })
  @ApiWalnutOkResponse({
    description: 'ban current device',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.USER,
    action: WalnutAdminConstDecoratorLogOperateAction.UPDATE,
    operateType: WalnutAdminConstDecoratorLogOperateType.DEVICE_BAN,
  })
  @RequireRealm(Realm.ADMIN)
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    allowChoose: true,
  })
  async ban(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return this.deviceService.ban(id, user.userId, ctx.em)
  }

  @Patch(':id/unban')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(
    [SystemPermissions.DEVICE.READ, SystemPermissions.DEVICE.UNBAN],
    'and',
  )
  @WalnutAdminDecoratorHasRole(
    [Role.ROOT, Role.DEVELOPER, Role.ADMIN],
    WalnutAdminConstDecoratorRoleMode.OR,
  )
  @WalnutTx()
  @ApiParam({
    name: 'id',
    type: String,
    required: true,
    description: 'Device ID',
  })
  @ApiWalnutOkResponse({
    description: 'unban current device',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.USER,
    action: WalnutAdminConstDecoratorLogOperateAction.UPDATE,
    operateType: WalnutAdminConstDecoratorLogOperateType.DEVICE_UNBAN,
  })
  @RequireRealm(Realm.ADMIN)
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    allowChoose: true,
  })
  async unban(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return this.deviceService.unban(id, user.userId, ctx.em)
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DEVICE.READ)
  // 单台设备响应含 IP / 定位 / 硬件 PII，与 list / current-active-user / history-users 同口径：
  // visitor-only 一律 40105（visitor 白名单只放行 `:read` 权限串，permission guard 挡不住）；
  // 非 root/developer/admin 的自定义角色即便持有 read 权限也 40106。
  @WalnutAdminDecoratorHasRole(
    [Role.ROOT, Role.DEVELOPER, Role.ADMIN],
    WalnutAdminConstDecoratorRoleMode.OR,
  )
  @WalnutAdminDecoratorRead()
  @WalnutAdminDecoratorVisitorDeny()
  @RequireRealm(Realm.ADMIN)
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(
      SysDeviceDTOReadResponse,
      assembleSysDevice(await this.deviceService.read(id)),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.DEVICE.LIST)
  @WalnutAdminDecoratorHasRole(
    [Role.ROOT, Role.DEVELOPER, Role.ADMIN],
    WalnutAdminConstDecoratorRoleMode.OR,
  )
  @WalnutAdminDecoratorList()
  @WalnutAdminDecoratorVisitorDeny()
  @RequireRealm(Realm.ADMIN)
  async list(@Body() payload: SysDeviceDTOListRequest) {
    const result = await this.deviceService.list(payload)

    return plainToInstance(SysDeviceDTOListResponse, {
      ...result,
      data: result.data.map(assembleSysDevice),
    })
  }
}
