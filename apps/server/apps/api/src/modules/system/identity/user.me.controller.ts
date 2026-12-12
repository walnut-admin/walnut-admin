import type { IWalnutAdminConstRoleMode } from '@walnut-server/const/role'
import type { WalnutTxContext } from '@walnut-server/db'
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Put } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  AuthenticatedOnly,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import { SysUserMeService } from '@walnut-server/identity'

import { WalnutAdminPipeParamEnum } from '@walnut-server/pipes'
import { SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'
import { SysUserDTOResponse } from '@/modules/system/user/dto/user.dto'
import {
  SysUserMeDTOUpdateProfileRequest,
  SysUserMeMfaStatusResponseDTO,
} from '@/modules/system/user/dto/user.me.dto'

@Controller(SystemRoutes.USER_ME)
@ApiTags('system/user/me')
// B2：profile / mfa-status / role switch / roleMode switch 都是当前 userId 自助；
// app realm（miniapp / mobile-app）登录后必须可用，服务层一律按 user.userId 限定。
@AuthenticatedOnly()
export class SysUserMeController {
  constructor(private readonly userMeService: SysUserMeService) {}

  @Put('profile')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.UPDATE_PROFILE)
  @ApiWalnutOkResponse({
    description: 'update profile',
    DTO: SysUserDTOResponse,
  })
  async updateProfile(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Body() payload: SysUserMeDTOUpdateProfileRequest,
  ) {
    const profile = await this.userMeService.updateProfile(user.userId, payload)
    return plainToInstance(SysUserDTOResponse, profile)
  }

  @Get('mfa-status')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'get current user MFA factor status',
    DTO: SysUserMeMfaStatusResponseDTO,
  })
  async getMfaStatus(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
  ) {
    // B7b 归一：mfa 状态读腿迁 PG —— 单 em
    return this.userMeService.getMfaStatus(user.userId, ctx.em)
  }

  @Get('profile')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Get current user profile',
    DTO: SysUserDTOResponse,
  })
  async getProfile(@WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload) {
    const res = await this.userMeService.getUserProfile(user.userId)
    return plainToInstance(SysUserDTOResponse, res)
  }

  @Patch('role/switch/:roleId')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description:
      'switch role, notice that front end need to get new access token after this operation',
    primitive: 'boolean',
  })
  async switchRole(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorParamUuid('roleId') roleId: string,
  ) {
    await this.userMeService.switchRole(user.userId, roleId)
    return true
  }

  @Patch('roleMode/switch/:roleMode')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description:
      'switch role mode, notice that front end need to get new access token after this operation',
    primitive: 'boolean',
  })
  async switchRoleMode(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Param('roleMode', new WalnutAdminPipeParamEnum(WalnutAdminConstRoleMode))
    roleMode: IWalnutAdminConstRoleMode,
  ) {
    await this.userMeService.switchRoleMode(user.userId, roleMode)
    return true
  }
}
