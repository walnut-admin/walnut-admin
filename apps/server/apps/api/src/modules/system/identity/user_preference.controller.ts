import { Body, Controller, Get, HttpCode, HttpStatus, Patch } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'

import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  AuthenticatedOnly,
  Public,
  RequireClientType,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import {
  SysUserPreferenceDTOAccessibilityRequest,
  SysUserPreferenceDTOBasicRequest,
  SysUserPreferenceDTOLayoutRequest,
  SysUserPreferenceDTOThemeRequest,
  SysUserPreferenceResponseDTO,
  SysUserPreferenceService,
} from '@walnut-server/identity'
import { ClientType, SystemEndpointRoutes } from '@walnut/contract'

@Controller(SystemEndpointRoutes.USER_PREFERENCE)
@ApiTags('system/user/preference')
export class SysUserPreferenceController {
  constructor(private readonly preferenceService: SysUserPreferenceService) {}

  @Get('read')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardLockFree()
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardMFAFree()
  @WalnutAdminGuardDeviceFree()
  @ApiWalnutOkResponse({
    description: 'Get current user preference',
    DTO: SysUserPreferenceResponseDTO,
  })
  @Public({
    reason: 'user preference read: anonymous callers get defaults (JwtOptional)',
    auth: 'optional',
  })
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async get(@WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload) {
    const res = await this.preferenceService.getPreferenceForUser(user?.userId)
    return new SysUserPreferenceResponseDTO(res)
  }

  // 偏好属于账号自助面（app / admin 双域、仅当前 userId）；不挂管理权限点。
  @Patch('basic')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Update current user basic preference',
    primitive: 'boolean',
  })
  @AuthenticatedOnly()
  async basic(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Body() payload: SysUserPreferenceDTOBasicRequest,
  ) {
    return this.preferenceService.updateBasic(user.userId, payload)
  }

  @Patch('accessibility')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Update current user accessibility preference',
    primitive: 'boolean',
  })
  @AuthenticatedOnly()
  async accessibility(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Body() payload: SysUserPreferenceDTOAccessibilityRequest,
  ) {
    return this.preferenceService.updateAccessibility(user.userId, payload)
  }

  @Patch('theme')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Update current user theme preference',
    primitive: 'boolean',
  })
  @AuthenticatedOnly()
  async theme(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Body() payload: SysUserPreferenceDTOThemeRequest,
  ) {
    return this.preferenceService.updateTheme(user.userId, payload)
  }

  @Patch('layout')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Update current user layout preference',
    primitive: 'boolean',
  })
  @AuthenticatedOnly()
  async layout(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Body() payload: SysUserPreferenceDTOLayoutRequest,
  ) {
    return this.preferenceService.updateLayout(user.userId, payload)
  }
}
