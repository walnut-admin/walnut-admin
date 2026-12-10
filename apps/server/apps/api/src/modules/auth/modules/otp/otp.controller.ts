import { Body, Controller, HttpCode, HttpStatus, Post, Request, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  assertEndpointClientAllowed,
  AuthCookieService,
  AuthSuccessDTO,
  OtpIdentityTypeMap,
  OtpSendDTO,
  OtpService,
  OtpSettingService,
  OtpVerifyDTO,
  resolveClientContext,
  WalnutAdminGuardJwtFree,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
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
  async sendOtp(@Request() req: IWalnutAdminExpressRequest, @Body() payload: OtpSendDTO) {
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
  async authWithOtp(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Request() req: IWalnutAdminExpressRequest,
    @Body() payload: OtpVerifyDTO,
  ) {
    // P1-2/P1-4：OTP 是登录通道；端上下文决定 realm 绑定、策略与 RT 通道
    const clientContext = resolveClientContext(req)

    // P1-3（安全复审）：在 app realm 端侧登录（P1-8）落地前，OTP 只服务 admin realm
    // 的浏览器/桌面壳。否则 admin 用户可自报 miniapp 选到另一端的策略。
    assertEndpointClientAllowed(clientContext, [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP])

    const { accessToken, refreshTokenJti, authSessionKey } = await this.otpService.authWithOtp(
      payload.identifier,
      user,
      deviceId,
      ctx.em,
      clientContext,
    )

    // Mark identity as verified after successful OTP validation
    await this.userIdentitySharedService.verifyIdentity(
      user.userId,
      OtpIdentityTypeMap[payload.type],
      'login',
      ctx.em,
    )

    // Set refresh token jti to cookie（Web/桌面壳）
    this.authCookieService.setRTJtiCookie(req, refreshTokenJti)

    // P1-4：非浏览器端额外把 jti 放响应体（端侧安全存储，刷新走 X-Refresh-Token）
    return new AuthSuccessDTO({
      accessToken,
      sessionKey: authSessionKey,
      clientType: clientContext.clientType,
      ...(clientContext.isBrowser ? {} : { refreshToken: refreshTokenJti }),
    })
  }
}
