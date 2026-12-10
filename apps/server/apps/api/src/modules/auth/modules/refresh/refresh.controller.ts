import { Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common'
import { ApiHeader, ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthRefreshSharedService,
  AuthSuccessDTO,
  resolveClientContext,
  WalnutAdminGuardJwtFree,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  WalnutAdminDecoratorDataScopeSystemChannel,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorJti,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthRoutes } from '@walnut/contract'
import { JwtRefreshGuard } from './refresh.guard'

@Controller(AuthRoutes.REFRESH)
@ApiTags('auth/refresh')
// 数据权限三期：刷新链系统通道（无 AT，按 refresh token 读 sys_user）
@WalnutAdminDecoratorDataScopeSystemChannel()
export class AuthRefreshController {
  constructor(
    private readonly authRefreshSharedService: AuthRefreshSharedService,
    private readonly authCookieService: AuthCookieService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardLockFree()
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardMFAFree()
  @WalnutAdminGuardJwtFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Use jti to get new accessToken & refresh token',
    DTO: AuthSuccessDTO,
  })
  @UseGuards(JwtRefreshGuard)
  @ApiHeader({
    name: 'x-refresh-token',
    required: false,
    description: 'Refresh token jti for non-browser clients (alternative to RT_JTI cookie)',
  })
  @ApiHeader({
    name: 'x-device-id',
    required: false,
    description:
      'Server-issued device id for non-browser clients (alternative to DEVICE_ID cookie)',
  })
  @ApiHeader({
    name: 'x-client-type',
    required: false,
    description: 'Client type declaration (admin-web / admin-desktop / miniapp / mobile-app)',
  })
  async refreshAccessTokenByRefreshToken(
    @WalnutAdminDecoratorJti() jti: string,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
  ) {
    // B7b 归一：refresh 表写腿迁 PG —— 双句柄收成单 em（轮换事务全 PG）
    // revoke-and-insert（2026-10-27）：旧 jti 行已撤销、INSERT 新行 —— jti 必须用
    // 返回的新 jti 回种 cookie，客户端下次 refresh 才拿得到现役行
    // P1-2/P1-4：端上下文参与 RT 行一致性校验；非浏览器端从响应体拿新 jti
    const clientContext = resolveClientContext(req)

    const { accessToken, jti: newJti } = await this.authRefreshSharedService.getNewAccessToken(
      jti,
      deviceId,
      req.RT.sid,
      ctx.em,
      { clientType: clientContext.clientType },
    )

    // set refresh token jti to cookie
    this.authCookieService.setRTJtiCookie(req, newJti)

    return new AuthSuccessDTO({
      accessToken,
      clientType: clientContext.clientType,
      ...(clientContext.isBrowser ? {} : { refreshToken: newJti }),
    })
  }
}
