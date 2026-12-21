import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthMfaService,
  AuthMfaStatusDTO,
  AuthMfaVerifyDTO,
  AuthRefreshEntryGuard,
  AuthTokenRotationDTO,
  shouldExposeRefreshTokenInBody,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import {
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorJti,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthMetricsService } from '@walnut-server/observability'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'

@Controller(AuthRoutes.MFA)
@ApiTags('auth/mfa')
// 双域自助：admin / app 账号都可用同一条 MFA 通道（app MFA 由 (realm, clientType)
// 策略行的 require_mfa / require_mfa_setup 驱动；本端点只承载状态与首次绑定收尾）。
@RequireRealm(Realm.ADMIN, Realm.APP)
@RequireClientType(
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.MINIAPP,
  ClientType.MOBILE_APP,
)
@WalnutAdminGuardMFAFree()
@WalnutAdminGuardLockFree()
// SignFree（v3-only）：原生端 / 未登记 sk1 的 MFA-pending 会话没有可用的 v3 key（native 无 pk1），
// MFA 收尾端点必须可调；身份仍由 AT + MFA / Lock guard 强制，MFA 通过后才登记 sk1。
@WalnutAdminGuardSignFree()
export class AuthMfaController {
  constructor(
    private readonly authMfaService: AuthMfaService,
    private readonly authCookieService: AuthCookieService,
    // @Optional：纯单测只构造前两个参数，不装观测模块时静默跳过。
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {}

  @Get('status')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'get available mfa methods and status',
    DTO: AuthMfaStatusDTO,
    isArray: true,
  })
  async getAvailableMethods(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
  ) {
    const res = await this.authMfaService.getMfaStatus(user.userId, deviceId, ctx.em)
    return res.map((item) => new AuthMfaStatusDTO(item))
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'verify mfa status and return new accessToken when setup mfa',
    DTO: AuthTokenRotationDTO,
  })
  @UseGuards(AuthRefreshEntryGuard)
  async verify(
    @WalnutAdminDecoratorJti() jti: string,
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AuthMfaVerifyDTO,
  ) {
    // 端上下文由 RealmGuard 判定；是否回 jti 只看 RT 行 client_type。
    // 新签发 AT 必带 sid；缺失 → 40101 让客户端走 refresh，不能传 undefined。
    const sessionId = user.sid

    if (sessionId === undefined || sessionId === '') {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    // mfa 状态读腿 / user.mfaSetup 写腿 / post verification 全为 PG —— 单 em
    // revoke-and-insert：verify 链轮换 RT —— 新 jti 必须回种 cookie
    // （原地换锁时代旧 jti 恒有效所以本端点从不需要设 cookie，该侥幸随行级撤销终止）
    const metricRealm = req.auth?.subject?.realm ?? user.realm ?? 'unknown'
    const metricClientType = req.auth?.subject?.clientType ?? user.ct ?? 'unknown'

    let verification: Awaited<ReturnType<AuthMfaService['verifyMfaStatus']>>
    try {
      verification = await this.authMfaService.verifyMfaStatus(
        jti,
        dto,
        user.userId,
        sessionId,
        deviceId,
        ctx.em,
      )
    } catch (error) {
      this.authMetrics?.recordMfaVerify({
        realm: metricRealm,
        clientType: metricClientType,
        factor: 'unknown',
        success: false,
      })
      throw error
    }

    this.authMetrics?.recordMfaVerify({
      realm: metricRealm,
      clientType: metricClientType,
      factor: 'unknown',
      success: true,
    })

    const { accessToken, jti: newJti, clientType: rowClientType } = verification
    this.authCookieService.setRTJtiCookie(req, newJti)

    // 是否回 body 只看 RT 行的 client_type（浏览器一律不回，即使自报原生端）。
    return new AuthTokenRotationDTO({
      accessToken,
      clientType: rowClientType,
      ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: newJti } : {}),
    })
  }
}
