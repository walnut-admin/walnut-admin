import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common'
import { ApiQuery, ApiTags } from '@nestjs/swagger'
import {
  AuthSessionListDTO,
  AuthSessionManagementService,
  AuthSessionRevokeAllDTO,
  AuthSessionRevokeAllPayloadDTO,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger'
import {
  AuthenticatedOnly,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import { WalnutAdminPipeParamEnum } from '@walnut-server/pipes'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'

/**
 * 会话管理：当前用户自己的在线会话（list / revoke / revoke-all，按 RT 行自助操作）。
 * K3.5：明确两端共用的自助面（不区分 admin / app），所以类级 @AuthenticatedOnly；
 * 每条 handler 在同一份 registry 登记 owner / reason / expiresAt。
 */
@Controller(AuthRoutes.SESSIONS)
@ApiTags('auth/sessions')
@AuthenticatedOnly()
export class AuthSessionController {
  constructor(private readonly sessionManagementService: AuthSessionManagementService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiQuery({ name: 'realm', required: false, enum: Realm })
  @ApiQuery({ name: 'clientType', required: false, enum: ClientType })
  @ApiQuery({
    name: 'deviceId',
    required: false,
    description: 'server-issued device id (d1_...)',
  })
  @ApiWalnutOkResponse({
    description: 'List own active sessions',
    DTO: AuthSessionListDTO,
  })
  async list(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Query('realm', new WalnutAdminPipeParamEnum(Realm, { required: false }))
    realm?: IWalnutAdminRealm,
    @Query('clientType', new WalnutAdminPipeParamEnum(ClientType, { required: false }))
    clientType?: IWalnutAdminClientType,
    @Query('deviceId') deviceId?: string,
  ) {
    const items = await this.sessionManagementService.listSessions(user.userId, {
      realm,
      clientType,
      deviceId,
      currentSid: user.sid,
    })

    return new AuthSessionListDTO({ items })
  }

  @Delete(':sid')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Revoke one of own sessions by sid (old AT fails on next request)',
    primitive: 'boolean',
  })
  async revoke(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('sid') sid: string,
  ) {
    await this.sessionManagementService.revokeSessionBySid(user.userId, sid, ctx.em)
    return true
  }

  @Post('revoke-all')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Revoke all own sessions (optionally keep the current one)',
    DTO: AuthSessionRevokeAllDTO,
  })
  async revokeAll(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() payload: AuthSessionRevokeAllPayloadDTO,
  ) {
    const result = await this.sessionManagementService.revokeAllSessions(
      user.userId,
      {
        keepCurrent: payload?.keepCurrent === true,
        currentSid: user.sid,
        currentDeviceId: deviceId,
      },
      ctx.em,
    )

    return new AuthSessionRevokeAllDTO(result)
  }
}
