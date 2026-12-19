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
import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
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
  WalnutAdminDecoratorNativePreAuth,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'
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
  // admin / app 共用同一端点（不新增 miniapp 专用端点）；原生端无 cookie →
  // `@NativePreAuth` 让 policy 模式 SignGuard 在 pre-auth 免签，Risk/CAP/设备仍执行。
  @Public({ reason: 'OTP send: anonymous login entry (code delivery before authentication)' })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  @WalnutAdminDecoratorNativePreAuth()
  async sendOtp(@Request() req: IWalnutAdminExpressRequest, @Body() payload: OtpSendDTO) {
    // 入口白名单（realm × clientType）由 RealmGuard 在发码前执行；
    // 这里只提供传输事实（realm 用于 app 侧多维限流；发送端不做 realm 比较）。
    return this.otpService.sendVerifyCode(payload.type, payload.identifier, req.language, {
      clientContext: resolveClientTransportFacts(req),
      ip: req.realIp,
      deviceId: getWalnutAdminDeviceId(req),
    })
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
  // 原生端 pre-auth 免签由 `@NativePreAuth` 表达（policy 模式）；admin 浏览器仍验签。
  @Public({ reason: 'OTP verify: anonymous login entry (issues AT/RT after code verification)' })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  @WalnutAdminDecoratorNativePreAuth()
  async authWithOtp(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Request() req: IWalnutAdminExpressRequest,
    @Body() payload: OtpVerifyDTO,
  ) {
    // OTP 是登录通道；端上下文只作为传输事实（realm 绑定 / 策略 / RT 通道）。
    const clientContext = resolveClientTransportFacts(req)

    // 与 strategy 的验码口径一致：缓存清理 / 签发都使用规范化后的标识（原文会留下未删的码）
    const normalizedIdentifier = this.otpService.normalizeIdentifier(
      payload.type,
      payload.identifier,
    )

    let issued: { userId: string; sessionId: string } | null = null

    try {
      const tokens = await this.otpService.authWithOtp(
        normalizedIdentifier,
        user,
        deviceId,
        ctx.em,
        clientContext,
      )
      issued = { userId: user.userId, sessionId: tokens.sessionId }

      // Mark identity as verified after successful OTP validation
      await this.userIdentitySharedService.verifyIdentity(
        user.userId,
        OtpIdentityTypeMap[payload.type],
        'login',
        ctx.em,
      )

      const {
        accessToken,
        refreshTokenJti,
        clientType: rowClientType,
        authSessionKey,
        sessionExportKey,
      } = tokens

      // Set refresh token jti to cookie（Web/桌面壳）
      this.authCookieService.setRTJtiCookie(req, refreshTokenJti)

      // 是否回 body 只看 RT 行的 client_type（与轮换端点同一条 helper；浏览器一律不回）
      return new AuthSuccessDTO({
        accessToken,
        sessionKey: authSessionKey,
        ...(sessionExportKey === undefined ? {} : { sessionExportKey }),
        clientType: rowClientType,
        ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: refreshTokenJti } : {}),
      })
    } catch (error) {
      // BE-18：verifyIdentity 等事务内后续写腿失败会回滚 PG（RT 行 / 设备绑定），
      // Redis 会话不在事务内 —— 补偿删除本次新建的会话，避免孤儿键。
      if (issued !== null) {
        await this.otpService.compensateIssuedSession(issued.userId, deviceId, issued.sessionId)
      }
      throw error
    }
  }
}
