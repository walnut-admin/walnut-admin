import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AppPasswordChangeDTO,
  AppPasswordLoginDTO,
  AppPasswordReauthOtpSendDTO,
  AppPasswordReauthOtpVerifyDTO,
  AppPasswordService,
  AppPasswordSetDTO,
  AuthCookieService,
  AuthSharedService,
  AuthSuccessDTO,
  OtpSettingService,
  resolveClientTransportFacts,
  shouldExposeRefreshTokenInBody,
} from '@walnut-server/auth'

import type { IWalnutAdminConstAppSettingAuthPasswordKeys } from '@walnut-server/const/app/setting'
import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import {
  AuthFlow,
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorAuthLog,
  WalnutAdminDecoratorDataScopeSystemChannel,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorFunctionalGuard,
  WalnutAdminDecoratorNativePreAuth,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import { SysUserRepositoryService, SysUserSharedService } from '@walnut-server/identity'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'
import { AuthOpaqueReauthTicketDTO } from '../opaque/dto/opaque.dto'
import {
  OtpDecoratorFunctionalGuard,
  OtpDecoratorSendFunctionalGuard,
  OtpDecoratorThrottle,
} from '../otp/guard/otp.decorator'
import { AppPasswordGuard } from './app-password.guard'

/**
 * app realm 账号密码（B4，无 WASM）：登录 / 设置 / 修改 + reauth OTP。
 * 端点独立于 B3 的 OTP/微信入口与 admin OPAQUE controller（避免并行批次冲突）：
 * - login：匿名登录入口（`@Public` + `@AuthFlow('login')`），native 预认证免签
 *   （`@NativePreAuth`），Device 必须；会话级限流在 service（KDF 之前）。
 * - set/change/reauth：JWT + Device + miniapp signKey；reauth OTP 两个端点必须挂
 *   OTP 通道自己的 send/auth 开关与动态限流（与 OPAQUE reauth 对齐）。
 * - 所有端点受 `app.auth.password.authEnable` 约束：关闭 / 设置缺失 → 50301。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §4.4 / §4.7
 */
@Controller(AuthRoutes.APP_PASSWORD)
@ApiTags('auth/app/password')
@WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthPasswordKeys>(
  WalnutAdminConstAppSettingKeys.APP_AUTH_PASSWORD,
  'authEnable',
  { defaultClosed: true },
)
@RequireRealm(Realm.APP)
@RequireClientType(ClientType.MINIAPP, ClientType.MOBILE_APP)
export class AppPasswordController {
  constructor(
    private readonly appPasswordService: AppPasswordService,
    private readonly authCookieService: AuthCookieService,
    private readonly authSharedService: AuthSharedService,
    private readonly sysUserRepo: SysUserRepositoryService,
    private readonly sysUserSharedService: SysUserSharedService,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Sign in app realm with phone/email + password (issues AT/RT/sessionKey)',
    DTO: AuthSuccessDTO,
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.APP_PASSWORD)
  @UseGuards(AppPasswordGuard)
  @WalnutAdminDecoratorDataScopeSystemChannel()
  @Public({
    reason: 'app password login: anonymous login entry (credential verified before tokens)',
  })
  @AuthFlow('login')
  @WalnutAdminDecoratorNativePreAuth()
  async login(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    // 只用于 OpenAPI 请求体 schema（凭据由 passport strategy 在 guard 阶段读取）
    @Body() _dto: AppPasswordLoginDTO,
  ) {
    const clientContext = resolveClientTransportFacts(req)

    // strategy 只返回 { userId }：事务内重新读 user / 组装 payload（状态 / 角色 / av 都是最新值）
    const dbUser = await this.sysUserRepo.findUserByUserId(user.userId, ctx.em)

    if (dbUser === null) {
      throw new WalnutAdminExceptionInvalidCredential()
    }

    const payload = await this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
      dbUser,
      deviceId,
      ctx.em,
      clientContext.clientType,
    )

    const {
      accessToken,
      refreshTokenJti,
      clientType: rowClientType,
      authSessionKey,
    } = await this.authSharedService.generateAuthTokens(
      payload,
      deviceId,
      ctx.em,
      undefined,
      clientContext,
    )

    this.authCookieService.setRTJtiCookie(req, refreshTokenJti)

    return new AuthSuccessDTO({
      accessToken,
      sessionKey: authSessionKey,
      clientType: rowClientType,
      ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: refreshTokenJti } : {}),
    })
  }

  @Post('set')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Set app password for the first time (requires a reauth ticket from OTP)',
    primitive: 'boolean',
  })
  async setPassword(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AppPasswordSetDTO,
  ) {
    return this.appPasswordService.setPassword({
      userId: user.userId,
      deviceId,
      sessionId: user.sid ?? '',
      password: dto.password,
      reauthToken: dto.reauthToken,
      em: ctx.em,
    })
  }

  @Post('change')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Change app password with the current password proof',
    primitive: 'boolean',
  })
  async changePassword(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AppPasswordChangeDTO,
  ) {
    return this.appPasswordService.changePassword({
      userId: user.userId,
      deviceId,
      sessionId: user.sid ?? '',
      currentPassword: dto.currentPassword,
      newPassword: dto.newPassword,
      ip: req.realIp,
      em: ctx.em,
    })
  }

  @Post('reauth/otp/send')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Send re-auth OTP to the verified login email/phone on file',
    primitive: 'boolean',
  })
  @OtpDecoratorSendFunctionalGuard()
  @OtpDecoratorThrottle(OtpSettingService)
  async reauthOtpSend(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AppPasswordReauthOtpSendDTO,
  ) {
    return this.appPasswordService.sendReauthOtp(user.userId, dto.type, req.language)
  }

  @Post('reauth/otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Verify re-auth OTP and return a one-time ticket for password set',
    DTO: AuthOpaqueReauthTicketDTO,
  })
  @OtpDecoratorFunctionalGuard()
  @OtpDecoratorThrottle(OtpSettingService)
  async reauthOtpVerify(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Body() dto: AppPasswordReauthOtpVerifyDTO,
  ) {
    return this.appPasswordService.verifyReauthOtp({
      userId: user.userId,
      type: dto.type,
      verifyCode: dto.verifyCode,
      deviceId,
      sessionId: user.sid ?? '',
    })
  }
}
