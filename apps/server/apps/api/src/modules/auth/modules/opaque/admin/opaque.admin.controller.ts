import type { WalnutTxContext } from '@walnut-server/db'
import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { AuthOpaqueAdminService } from '@walnut-server/auth'
import {
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateTitle,
  WalnutAdminConstDecoratorLogOperateType,
} from '@walnut-server/const/decorator/logOperate'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'

import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardRequireSensitiveForTarget,
} from '@walnut-server/guards'
import {
  AuthRoutes,
  Realm,
  SystemPermissions,
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut/contract'
import { WalnutAdminDecoratorOperateLog } from '@/decorators/walnut/log.operate.decorator'
import {
  AuthOpaqueClearPasswordForAdminDTO,
  AuthOpaqueFinishChangePasswordForAdminDTO,
  AuthOpaqueStartChangePasswordForAdminDTO,
} from '../dto/opaque.dto'
import { AuthOpaqueClientTypeGuard } from '../opaque.client-type.guard'

/**
 * 2B：管理端按目标用户操作的口令面（改密 / 清密）。
 * 目标命中 root / developer / safe user 且操作者是 root 时要求 step-up；
 * 非 root 操作者仍由 `DataScopeService.assertTargetUserProtected` 抛 40105。
 */
const ADMIN_SENSITIVE_TARGET_OPTIONS = {
  level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
  type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
} as const

@Controller(AuthRoutes.OPAQUE_ADMIN)
@ApiTags('auth/opaque/admin')
@UseGuards(AuthOpaqueClientTypeGuard)
@RequireRealm(Realm.ADMIN)
export class AuthOpaqueAdminController {
  constructor(private readonly authOpaqueAdminService: AuthOpaqueAdminService) {}

  @Post('password/update/start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.PASS.UPDATE)
  @ApiWalnutOkResponse({
    description: 'Start password change with registration request',
    primitive: 'string',
  })
  @WalnutAdminGuardRequireSensitiveForTarget(ADMIN_SENSITIVE_TARGET_OPTIONS)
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
  @WalnutAdminGuardRequireSensitiveForTarget(ADMIN_SENSITIVE_TARGET_OPTIONS)
  async changePasswordFinish(
    @WalnutAdminDecoratorUser() actor: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueFinishChangePasswordForAdminDTO,
  ) {
    // 归一：signout 的 refresh 写腿迁 PG —— 单 em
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
  @WalnutAdminGuardRequireSensitiveForTarget(ADMIN_SENSITIVE_TARGET_OPTIONS)
  async clearPasswordFinish(
    @WalnutAdminDecoratorUser() actor: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueClearPasswordForAdminDTO,
  ) {
    // 签名适配：identity 腿迁 PG —— 传 ctx.em；reason 只进审计（2B）
    return this.authOpaqueAdminService.clearPassword(dto.id, ctx.em, actor.userId, dto.reason)
  }
}
