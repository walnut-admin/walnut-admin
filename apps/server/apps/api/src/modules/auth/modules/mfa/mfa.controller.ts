import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthMfaService,
  AuthMfaStatusDTO,
  AuthMfaVerifyDTO,
  AuthRefreshEntryGuard,
  AuthTokenRotationDTO,
  resolveClientContext,
  shouldExposeRefreshTokenInBody,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import {
  RequireRealm,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorJti,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
} from '@walnut-server/guards'
import { AuthRoutes, Realm } from '@walnut/contract'

@Controller(AuthRoutes.MFA)
@ApiTags('auth/mfa')
@RequireRealm(Realm.ADMIN)
@WalnutAdminGuardMFAFree()
@WalnutAdminGuardLockFree()
export class AuthMfaController {
  constructor(
    private readonly authMfaService: AuthMfaService,
    private readonly authCookieService: AuthCookieService,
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
    // 端上下文必须在任何写腿之前解析：非法 x-client-type 若在轮换后才 40099，
    // RT 已撤销 + cookie 已回种而 body 没有新 jti，原生端会永久丢失轮换后的令牌。
    // 响应体是否回 jti 不看自报端，只看 RT 行的 client_type（轮换返回值）。
    resolveClientContext(req)

    // 新签发 AT 必带 sid（`IWalnutAdminIssuedAccessTokenPayload`）；基础 payload 的 `sid?`
    // 只为滚动升级旧 AT 保留。换发 RT 要把新行绑到同一会话；缺失 sid → 40101 让客户端
    // 走 refresh 拿新 AT，不能把 undefined 传下去。
    const sessionId = user.sid

    if (sessionId === undefined || sessionId === '') {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    // mfa 状态读腿 / user.mfaSetup 写腿 / post verification 全为 PG —— 单 em
    // revoke-and-insert：verify 链轮换 RT —— 新 jti 必须回种 cookie
    // （原地换锁时代旧 jti 恒有效所以本端点从不需要设 cookie，该侥幸随行级撤销终止）
    const {
      accessToken,
      jti: newJti,
      clientType: rowClientType,
    } = await this.authMfaService.verifyMfaStatus(
      jti,
      dto,
      user.userId,
      sessionId,
      deviceId,
      ctx.em,
    )
    this.authCookieService.setRTJtiCookie(req, newJti)

    // 是否回 body 只看 RT 行的 client_type（浏览器一律不回，即使自报原生端）。
    return new AuthTokenRotationDTO({
      accessToken,
      clientType: rowClientType,
      ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: newJti } : {}),
    })
  }
}
