import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthMfaService,
  AuthMfaStatusDTO,
  AuthMfaVerifyDTO,
  AuthRefreshEntryGuard,
  AuthSuccessDTO,
  resolveClientContext,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorJti,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
} from '@walnut-server/guards'
import { AuthRoutes } from '@walnut/contract'

@Controller(AuthRoutes.MFA)
@ApiTags('auth/mfa')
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
    DTO: AuthSuccessDTO,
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
    // P2 收口（2026-12-11）：端上下文必须在**任何写腿之前**解析 —— 非法 `x-client-type`
    // 走 40099，若放到轮换之后，RT 已撤销 + 新 jti 已回种 cookie，客户端却收到失败响应
    // （cookie 指向新行、body 没有新 jti），原生端将永久丢失轮换后的令牌。
    const clientContext = resolveClientContext(req)

    // F-28：`sid` 是共享契约里的可选字段（IWalnutAdminAccessTokenPayload.sid?），但本端点
    // 必须换发 RT —— revoke-and-insert 轮换要把新行绑到同一个会话（sessionId 进 RT 载荷）。
    // 缺失 sid 说明手里的 AT 不是登录链签出的（或契约被改坏），不能把 undefined 传下去：
    // 受控 40101 让客户端走 refresh 拿一个带 sid 的新 AT，再回来验证 MFA。
    const sessionId = user.sid

    if (sessionId === undefined || sessionId === '') {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    // B7b 归一：mfa 状态读腿 / user.mfaSetup 写腿 / post verification 全为 PG —— 单 em
    // revoke-and-insert（2026-10-27）：verify 链轮换 RT —— 新 jti 必须回种 cookie
    // （原地换锁时代旧 jti 恒有效所以本端点从不需要设 cookie，该侥幸随行级撤销终止）
    const { accessToken, jti: newJti } = await this.authMfaService.verifyMfaStatus(
      jti,
      dto,
      user.userId,
      sessionId,
      deviceId,
      ctx.em,
    )
    this.authCookieService.setRTJtiCookie(req, newJti)

    // P1-2：非浏览器端轮换后的新 jti 必须回 body（端侧没有 cookie jar，否则存的
    // 是已撤销旧 jti）。与 OTP / refresh 同形。
    return new AuthSuccessDTO({
      accessToken,
      clientType: clientContext.clientType,
      ...(clientContext.isBrowser ? {} : { refreshToken: newJti }),
    })
  }
}
