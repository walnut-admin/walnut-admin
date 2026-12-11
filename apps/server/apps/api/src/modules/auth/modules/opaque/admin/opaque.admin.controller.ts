import type { WalnutTxContext } from '@walnut-server/db'
import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { AuthOpaqueAdminService } from '@walnut-server/auth'
import {
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateTitle,
  WalnutAdminConstDecoratorLogOperateType,
} from '@walnut-server/const/decorator/logOperate'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'

import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import { WalnutAdminDecoratorHasPermission, WalnutAdminDecoratorUser } from '@walnut-server/guards'
import { AuthRoutes, SystemPermissions } from '@walnut/contract'
import { WalnutAdminDecoratorOperateLog } from '@/decorators/walnut/log.operate.decorator'
import {
  AuthOpaqueClearPasswordForAdminDTO,
  AuthOpaqueFinishChangePasswordForAdminDTO,
  AuthOpaqueStartChangePasswordForAdminDTO,
} from '../dto/opaque.dto'

@Controller(AuthRoutes.OPAQUE_ADMIN)
@ApiTags('auth/opaque/admin')
export class AuthOpaqueAdminController {
  constructor(private readonly authOpaqueAdminService: AuthOpaqueAdminService) {}

  @Post('password/update/start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.PASS.UPDATE)
  @ApiWalnutOkResponse({
    description: 'Start password change with registration request',
    primitive: 'string',
  })
  async changePasswordStart(
    @WalnutAdminDecoratorUser() actor: IWalnutAdminAccessTokenPayload,
    @Body() dto: AuthOpaqueStartChangePasswordForAdminDTO,
  ) {
    return this.authOpaqueAdminService.startChangePassword(dto, actor.userId)
  }

  @Post('password/update/finish')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.PASS.UPDATE)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Finish password change with new registration record',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.AUTH_OPAQUE,
    action: WalnutAdminConstDecoratorLogOperateAction.AUTH,
    operateType: WalnutAdminConstDecoratorLogOperateType.USER_UPDATE_PASSWORD,
  })
  async changePasswordFinish(
    @WalnutAdminDecoratorUser() actor: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueFinishChangePasswordForAdminDTO,
  ) {
    // B7b 归一：signout 的 refresh 写腿迁 PG —— 单 em
    return this.authOpaqueAdminService.finishChangePassword(dto, ctx.em, actor.userId)
  }

  @Post('password/clear')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.PASS.CLEAR)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Clear password for user',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.AUTH_OPAQUE,
    action: WalnutAdminConstDecoratorLogOperateAction.AUTH,
    operateType: WalnutAdminConstDecoratorLogOperateType.USER_CLEAR_PASSWORD,
  })
  async clearPasswordFinish(
    @WalnutAdminDecoratorUser() actor: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueClearPasswordForAdminDTO,
  ) {
    // B7a 签名适配：identity 腿迁 PG —— 传 ctx.em
    return this.authOpaqueAdminService.clearPassword(dto.id, ctx.em, actor.userId)
  }
}
