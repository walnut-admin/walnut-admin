import type { WalnutTxContext } from '@walnut-server/db'
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Request,
} from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'

import type { IWalnutAdminAuthAuditEventType } from '@walnut-server/auth'
import { AuthAuditService, OtpSettingService, WalnutAdminAuthAuditEvent } from '@walnut-server/auth'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  RequireRealm,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorUser,
  WalnutAdminDecoratorVisitorDeny,
  WalnutAdminGuardRequireSensitive,
} from '@walnut-server/guards'
import {
  OtpDecoratorSendFunctionalGuard,
  OtpDecoratorThrottle,
} from '@/modules/auth/modules/otp/guard/otp.decorator'

import type {
  IWalnutAdminConstSysUserIdentityPurpose,
  IWalnutAdminConstSysUserIdentityType,
  IWalnutAdminConstSysUserOAuthProvider,
} from '@walnut-server/identity'
import {
  SysUserIdentityBindRequestDTO,
  SysUserIdentityCheckRequestDTO,
  SysUserIdentityListDTO,
  SysUserIdentityService,
  SysUserIdentityStatusRequestDTO,
  SysUserIdentityStatusResponseDTO,
  SysUserIdentityUpdateDTO,
  SysUserIdentityVerifyRequestDTO,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
  WalnutAdminConstSysUserOAuthProvider,
} from '@walnut-server/identity'
import { WalnutAdminPipeParamEnum } from '@walnut-server/pipes'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security'
import { Realm, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'

import {
  SysUserIdentityListResponseDTO,
  SysUserIdentityOAuthListResponseDTO,
} from './dto/user_identity.dto'

@Controller(SystemRoutes.USER_IDENTITY)
@ApiTags('system/user/identity')
// 双域自助（AU-19）：app / admin 账号都可绑定 / 解绑 / 改绑自己的已验证身份；
// 所有方法只消费 AT 的 userId（不接受目标用户参数），管理面仍由各管理 controller 的
// @RequireRealm(Realm.ADMIN) 单独把关。
@RequireRealm(Realm.ADMIN, Realm.APP)
export class SysUserIdentityController {
  constructor(
    private readonly userIdentityService: SysUserIdentityService,
    private readonly authAuditService: AuthAuditService,
  ) {}

  /** 身份自助变更审计：只记枚举与操作者标识，不写邮箱 / 手机号 / providerId 原文 */
  private emitIdentityAudit(
    type: IWalnutAdminAuthAuditEventType,
    user: IWalnutAdminAccessTokenPayload,
    deviceId: string,
    reason: string,
    meta: Record<string, unknown>,
  ): void {
    this.authAuditService.emit({
      type,
      outcome: 'success',
      userId: user.userId,
      realm: user.realm ?? null,
      clientType: user.ct ?? null,
      deviceId: deviceId === '' ? null : deviceId,
      sessionId: user.sid ?? null,
      reason,
      meta,
    })
  }

  // B7a 迁移：事务句柄统一取 ctx.em（WalnutTxContext 双引擎上下文，已迁侧取 em）

  @Post('list')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'List user identities',
    DTO: SysUserIdentityListResponseDTO,
  })
  async list(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    // 保留 @Body 参数只为走全局 ValidationPipe 的白名单（空 DTO：带任何键即 40099）
    @Body() _dto: SysUserIdentityListDTO,
  ) {
    // F-03：行实体无 @Expose，直返曾被全局 ClassSerializer（excludeExtraneousValues）
    // 在出站剥成 `[{}]`。plainToInstance 挂专用 list DTO 的 Expose 元数据（AppMonitorUserController.list
    // 同款手法），行 = RealPickType 安全字段子集 —— value（AES 密文）/ valueHash（HMAC 查找键）不进 wire。该端点不分页/不过滤，service 只消费 userId（不再把空 DTO 展开进入参）。
    return plainToInstance(
      SysUserIdentityListResponseDTO,
      await this.userIdentityService.list(user.userId),
    )
  }

  @Get('status/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Get current user identity status',
    DTO: SysUserIdentityStatusResponseDTO,
  })
  async getStatus(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
  ) {
    return new SysUserIdentityStatusResponseDTO(
      await this.userIdentityService.getStatus(user.userId, purpose, ctx.em),
    )
  }

  @Post('check/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Pre-bind check: validate uniqueness and send verification code',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorVisitorDeny()
  @OtpDecoratorSendFunctionalGuard()
  @OtpDecoratorThrottle(OtpSettingService)
  async check(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Request() req: IWalnutAdminExpressRequest,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    @Body() dto: SysUserIdentityCheckRequestDTO,
  ) {
    await this.userIdentityService.check(user.userId, type, purpose, dto, req.language, {
      ip: req.realIp,
      deviceId,
      realm: user.realm ?? 'admin',
    })
    return true
  }

  @Post('bind/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Bind identity (step 2: verify code and create)',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorVisitorDeny()
  async bind(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    @Body() dto: SysUserIdentityBindRequestDTO,
  ) {
    await this.userIdentityService.bind(user.userId, type, purpose, dto, ctx.em)
    this.emitIdentityAudit(
      WalnutAdminAuthAuditEvent.IDENTITY_LINK,
      user,
      deviceId,
      'identity-bind',
      {
        identityType: type,
        purpose,
        setAsSecurity: dto.setAsSecurity === true,
      },
    )
    return true
  }

  @Delete('unbind/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Unbind identity',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorVisitorDeny()
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
    allowChoose: true,
  })
  async unbind(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
  ) {
    await this.userIdentityService.unbind(user.userId, type, purpose, ctx.em)
    this.emitIdentityAudit(
      WalnutAdminAuthAuditEvent.IDENTITY_UNLINK,
      user,
      deviceId,
      'identity-unbind',
      { identityType: type, purpose },
    )
    return true
  }

  @Put('update/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Update identity (rebind)',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorVisitorDeny()
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
    allowChoose: true,
  })
  async update(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    @Body() dto: SysUserIdentityUpdateDTO,
  ) {
    await this.userIdentityService.update(user.userId, type, purpose, dto, ctx.em)
    this.emitIdentityAudit(
      WalnutAdminAuthAuditEvent.IDENTITY_UPDATE,
      user,
      deviceId,
      'identity-rebind',
      { identityType: type, purpose, statusChanged: dto.status != null },
    )
    return true
  }

  @Post('send-code/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Send verification code to existing unverified identity',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorVisitorDeny()
  @OtpDecoratorSendFunctionalGuard()
  @OtpDecoratorThrottle(OtpSettingService)
  async sendCode(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Request() req: IWalnutAdminExpressRequest,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
  ) {
    await this.userIdentityService.sendCode(user.userId, type, purpose, req.language, {
      ip: req.realIp,
      deviceId,
      realm: user.realm ?? 'admin',
    })
    return true
  }

  @Post('verify/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Verify identity',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorVisitorDeny()
  async verify(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    @Body() dto: SysUserIdentityVerifyRequestDTO,
  ) {
    await this.userIdentityService.verify(user.userId, type, purpose, dto, ctx.em)
    return true
  }

  @Put('status/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Update identity status (enable/disable)',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorVisitorDeny()
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.EMAIL_STATUS_TOGGLE,
    allowChoose: true,
  })
  async updateStatus(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    @Body() dto: SysUserIdentityStatusRequestDTO,
  ) {
    await this.userIdentityService.updateStatus(user.userId, type, purpose, dto, ctx.em)
    this.emitIdentityAudit(
      WalnutAdminAuthAuditEvent.IDENTITY_STATUS,
      user,
      deviceId,
      'identity-status',
      { identityType: type, purpose, status: dto.status },
    )
    return true
  }

  // ─── 第三方 OAuth 身份（app / admin 双域自助；只读列表 + 解绑） ─────────────

  @Get('oauth/list')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'List current user linked OAuth identities (providerId masked)',
    DTO: SysUserIdentityOAuthListResponseDTO,
  })
  async listOAuth(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
  ) {
    return plainToInstance(
      SysUserIdentityOAuthListResponseDTO,
      await this.userIdentityService.listOAuthBindings(user.userId, ctx.em),
    )
  }

  @Delete('oauth/unbind/:provider')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Unlink one current user OAuth identity',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorVisitorDeny()
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
    allowChoose: true,
  })
  async unbindOAuth(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('provider', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserOAuthProvider))
    provider: IWalnutAdminConstSysUserOAuthProvider,
  ) {
    await this.userIdentityService.unbindOAuth(user.userId, provider, ctx.em)
    this.emitIdentityAudit(
      WalnutAdminAuthAuditEvent.IDENTITY_UNLINK,
      user,
      deviceId,
      'oauth-unbind',
      { provider },
    )
    return true
  }
}
