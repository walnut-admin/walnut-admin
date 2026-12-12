import { Body, Controller, HttpCode, HttpStatus, Post, Request, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthSuccessDTO,
  OtpIdentityTypeMap,
  OtpSendDTO,
  OtpService,
  OtpSettingService,
  OtpVerifyDTO,
  resolveClientTransportFacts,
  shouldExposeRefreshTokenInBody,
  WalnutAdminGuardJwtFree,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  AuthFlow,
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorAuthLog,
  WalnutAdminDecoratorDataScopeSystemChannel,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { AuthRoutes, ClientType } from '@walnut/contract'
import {
  OtpDecoratorFunctionalGuard,
  OtpDecoratorSendFunctionalGuard,
  OtpDecoratorThrottle,
} from './guard/otp.decorator'
import { OtpGuard } from './otp.guard'

@Controller(AuthRoutes.OTP)
@ApiTags('auth/otp')
@WalnutAdminGuardJwtFree()
@OtpDecoratorFunctionalGuard()
// 数据权限三期：登录链系统通道（匿名进入，按用户名/凭据读 sys_user）
@WalnutAdminDecoratorDataScopeSystemChannel()
export class OtpController {
  constructor(
    private readonly otpService: OtpService,
    private readonly authCookieService: AuthCookieService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
  ) {}

  @Post('send')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Send OTP verification code',
    primitive: 'boolean',
  })
  @OtpDecoratorSendFunctionalGuard()
  @OtpDecoratorThrottle(OtpSettingService)
  // K2 登录入口元数据：entry 模式下由 RealmGuard enforce；admin realm 浏览器/桌面壳。
  @Public({ reason: 'OTP send: anonymous login entry (code delivery before authentication)' })
  @AuthFlow('login')
  @RequireRealm('admin')
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async sendOtp(@Request() req: IWalnutAdminExpressRequest, @Body() payload: OtpSendDTO) {
    // 入口白名单（admin realm 浏览器/桌面壳）由 RealmGuard 在发码前执行；
    // 这里不再手写端解析 / 40122。
    return this.otpService.sendVerifyCode(payload.type, payload.identifier, req.language)
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Auth with OTP (email or SMS) and verify code',
    DTO: AuthSuccessDTO,
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.OTP)
  @UseGuards(OtpGuard)
  // K2 登录入口元数据（与 send 同一条白名单）：entry 模式下 RealmGuard 先拒绝错误端。
  @Public({ reason: 'OTP verify: anonymous login entry (issues AT/RT after code verification)' })
  @AuthFlow('login')
  @RequireRealm('admin')
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async authWithOtp(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Request() req: IWalnutAdminExpressRequest,
    @Body() payload: OtpVerifyDTO,
  ) {
    // OTP 是登录通道；端上下文只作为传输事实（realm 绑定 / 策略 / RT 通道）。
    const clientContext = resolveClientTransportFacts(req)

    const {
      accessToken,
      refreshTokenJti,
      clientType: rowClientType,
      authSessionKey,
    } = await this.otpService.authWithOtp(payload.identifier, user, deviceId, ctx.em, clientContext)

    // Mark identity as verified after successful OTP validation
    await this.userIdentitySharedService.verifyIdentity(
      user.userId,
      OtpIdentityTypeMap[payload.type],
      'login',
      ctx.em,
    )

    // Set refresh token jti to cookie（Web/桌面壳）
    this.authCookieService.setRTJtiCookie(req, refreshTokenJti)

    // 是否回 body 只看 RT 行的 client_type（与轮换端点同一条 helper；浏览器一律不回）
    return new AuthSuccessDTO({
      accessToken,
      sessionKey: authSessionKey,
      clientType: rowClientType,
      ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: refreshTokenJti } : {}),
    })
  }
}
