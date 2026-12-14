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

import { OtpSettingService } from '@walnut-server/auth'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  RequireRealm,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardRequireSensitive,
} from '@walnut-server/guards'
import { OtpDecoratorThrottle } from '@/modules/auth/modules/otp/guard/otp.decorator'

import type {
  IWalnutAdminConstSysUserIdentityPurpose,
  IWalnutAdminConstSysUserIdentityType,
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
} from '@walnut-server/identity'
import { WalnutAdminPipeParamEnum } from '@walnut-server/pipes'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security'
import { Realm, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'

import { SysUserIdentityListResponseDTO } from './dto/user_identity.dto'

@Controller(SystemRoutes.USER_IDENTITY)
@ApiTags('system/user/identity')
@RequireRealm(Realm.ADMIN)
export class SysUserIdentityController {
  constructor(private readonly userIdentityService: SysUserIdentityService) {}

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
  // 该端点会触发发码（任意未绑定邮箱/手机号）：与 OTP send 同一条动态限流
  // （tracker = identifier:ip，limit/ttl 取 email/sms 的 sendLimit/sendTtl）。
  // 修复前登录态用户可跨 IP 放大为短信/邮件轰炸。
  @OtpDecoratorThrottle(OtpSettingService)
  async check(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Request() req: IWalnutAdminExpressRequest,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    @Body() dto: SysUserIdentityCheckRequestDTO,
  ) {
    await this.userIdentityService.check(user.userId, type, purpose, dto, req.language)
    return true
  }

  @Post('bind/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Bind identity (step 2: verify code and create)',
    primitive: 'boolean',
  })
  async bind(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    @Body() dto: SysUserIdentityBindRequestDTO,
  ) {
    await this.userIdentityService.bind(user.userId, type, purpose, dto, ctx.em)
    return true
  }

  @Delete('unbind/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Unbind identity',
    primitive: 'boolean',
  })
  // unbind 没有 bind 的 OTP 码校验，旧实现可无验证地移除登录/安全
  // 身份（password 还跳过 keep-one 判据）。与 status 同级挂 account_critical 敏感守卫：
  // 已验证的安全邮箱/手机可完成验证，缺可用方式时受控 40000（noVerifyMethodAvailable）。
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
    allowChoose: true,
  })
  async unbind(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
  ) {
    await this.userIdentityService.unbind(user.userId, type, purpose, ctx.em)
    return true
  }

  @Put('update/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Update identity (rebind)',
    primitive: 'boolean',
  })
  // update 的 DTO 含 status —— 旧实现可绕过 status 端点的敏感守卫
  // 直接关闭登录/安全身份。rebind 与 status 同属身份管理面，统一挂 account_critical。
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
    allowChoose: true,
  })
  async update(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    @Body() dto: SysUserIdentityUpdateDTO,
  ) {
    await this.userIdentityService.update(user.userId, type, purpose, dto, ctx.em)
    return true
  }

  @Post('send-code/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Send verification code to existing unverified identity',
    primitive: 'boolean',
  })
  async sendCode(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Request() req: IWalnutAdminExpressRequest,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
  ) {
    await this.userIdentityService.sendCode(user.userId, type, purpose, req.language)
    return true
  }

  @Post('verify/:type/:purpose')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Verify identity',
    primitive: 'boolean',
  })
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
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.EMAIL_STATUS_TOGGLE,
    allowChoose: true,
  })
  async updateStatus(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('type', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityType))
    type: IWalnutAdminConstSysUserIdentityType,
    @Param('purpose', new WalnutAdminPipeParamEnum(WalnutAdminConstSysUserIdentityPurpose))
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    @Body() dto: SysUserIdentityStatusRequestDTO,
  ) {
    await this.userIdentityService.updateStatus(user.userId, type, purpose, dto, ctx.em)
    return true
  }
}
