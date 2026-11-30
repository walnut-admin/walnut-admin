import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { WalnutAdminGuardJwtFree } from '@walnut-server/auth'

import {
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateTitle,
  WalnutAdminConstDecoratorLogOperateType,
} from '@walnut-server/const/decorator/logOperate'
import { WalnutAdminDecoratorOperateLog, WalnutCrudDecorators } from '@walnut-server/crud'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'

import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'

import {
  WalnutAdminDecoratorHasPermission,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AppPermissions, AppRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'
import {
  AppSettingDTOCreateRequest,
  AppSettingDTOCreateResponse,
  AppSettingDTOListRequest,
  AppSettingDTOListResponse,
  AppSettingDTOPrivateResponse,
  AppSettingDTOPublicResponse,
  AppSettingDTOReadResponse,
  AppSettingDTOResponse,
  AppSettingDTOUpdateRequest,
  AppSettingDTOUpdateResponse,
} from './dto/setting.dto'
import { AppSettingRepositoryService } from './repo/setting.repo.service'
import { AppSettingService } from './setting.service'

const {
  WalnutAdminDecoratorCreate,
  WalnutAdminDecoratorRead,
  WalnutAdminDecoratorUpdate,
  WalnutAdminDecoratorList,
} = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.APP_SETTING,
  // C2 / D5：create/read/update 的响应面 id 恒有 —— 用响应版 DTO 声明
  // （Safe 继续只做请求派生基座，list 过滤面不受影响）
  DTO: AppSettingDTOResponse,
  // list 行是 RealPartialType(AppSettingDTOSafe)：字段集一致、全部可选 + 主键 id 必填（P2-6 收尾）。
  listResponseDTO: AppSettingDTOListResponse,
})

@Controller(AppRoutes.SETTING)
@ApiTags('app/setting')
export class AppSettingController {
  constructor(
    private readonly settingService: AppSettingService,
    private readonly settingRepo: AppSettingRepositoryService,
  ) {}

  @Get('public')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardLockFree()
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardJwtFree()
  @WalnutAdminGuardCapFree()
  @WalnutAdminGuardDeviceFree()
  @ApiWalnutOkResponse({
    description: 'Get public app settings',
    DTO: AppSettingDTOPublicResponse,
  })
  async getPublicSettings() {
    const authSettings = await this.settingService.getAuthSettings()
    const frontendSettings = await this.settingService.getFrontendSettings()

    return new AppSettingDTOPublicResponse({
      auth: authSettings,
      frontend: frontendSettings,
    })
  }

  @Get('private')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardLockFree()
  // F-18（DOC-07）：登录态功能开关此前 200 无 schema（DOC-19 记录为「保留 admin store 形态」，
  // 这里只补文档形状，handler 仍返回 service 的普通对象，wire 零变化）。
  @ApiWalnutOkResponse({
    description:
      'Get private (authenticated) functional switches: maskUrl / hijackRefresh / watermark / transition',
    DTO: AppSettingDTOPrivateResponse,
  })
  async getPrivateSettings() {
    return this.settingService.getPrivateSettings()
  }

  @WalnutAdminDecoratorHasPermission(AppPermissions.SETTING.CREATE)
  @WalnutAdminDecoratorCreate()
  async create(@Body() payload: AppSettingDTOCreateRequest) {
    return plainToInstance(AppSettingDTOCreateResponse, await this.settingService.create(payload))
  }

  @WalnutAdminDecoratorHasPermission(AppPermissions.SETTING.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(AppSettingDTOReadResponse, await this.settingService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(AppPermissions.SETTING.UPDATE)
  @WalnutAdminDecoratorUpdate()
  async update(
    @Body() payload: AppSettingDTOUpdateRequest,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    return plainToInstance(
      AppSettingDTOUpdateResponse,
      await this.settingService.update(id, payload),
    )
  }

  @WalnutAdminDecoratorHasPermission(AppPermissions.SETTING.LIST)
  @WalnutAdminDecoratorList()
  async list(@Body() payload: AppSettingDTOListRequest) {
    return plainToInstance(AppSettingDTOListResponse, await this.settingService.list(payload))
  }

  @Post('cache/refresh')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.SETTING.CACHE_REFRESH)
  @ApiWalnutOkResponse({
    description: 'refresh the app setting cache from app_setting table',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.APP_SETTING,
    action: WalnutAdminConstDecoratorLogOperateAction.REFRESH,
    operateType: WalnutAdminConstDecoratorLogOperateType.APP_SETTING_REFRESH_CACHE,
  })
  async refreshCache() {
    await this.settingRepo.extractAppSettingIntoCache()
    return true
  }
}
