import { Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common'
import { ApiBody, ApiHeader, ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthRefreshDTO,
  AuthRefreshSharedService,
  AuthTokenRotationDTO,
  resolveClientTransportFacts,
  shouldExposeRefreshTokenInBody,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  AuthFlow,
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorDataScopeSystemChannel,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorJti,
  WalnutAdminDecoratorNativePreAuth,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthRoutes, ClientType } from '@walnut/contract'
import { AuthRequestOriginGuard } from '../../auth-request-origin.guard'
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
  @WalnutTx()
  @ApiBody({ type: AuthRefreshDTO, required: false })
  @ApiWalnutOkResponse({
    description: 'Use jti to get new accessToken & refresh token',
    DTO: AuthTokenRotationDTO,
  })
  // Origin 校验先于 RT 轮换：跨站页面即使能让浏览器带上 cookie，也在轮换前 40000。
  @UseGuards(AuthRequestOriginGuard, JwtRefreshGuard)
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
  // K2：刷新入口只声明 `@AuthFlow('refresh')` 元数据；消费者是
  // AuthRefreshEntryGuard / AuthPolicyService.evaluateRefresh（K3+），RealmGuard entry
  // **不**据此 enforce。允许集是全端（RT 行是权威绑定，不按请求声明收窄）。
  @Public({ reason: 'Token refresh: anonymous RT rotation entry (RT row is authoritative)' })
  @AuthFlow('refresh')
  // 原生刷新是无 AT 的 pre-auth 入口：`@NativePreAuth` 让 CapGuard 在无 AT 的
  // mobile-app 刷新请求上按 `@NativePreAuth` + DeviceGuard verified header 解析
  // `x-device-id`，从而接受 `X-Cap-Token` 回落（ADR 0044）。SignGuard 本就 SignFree。
  @WalnutAdminDecoratorNativePreAuth()
  @RequireRealm('admin', 'app')
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async refreshAccessTokenByRefreshToken(
    @WalnutAdminDecoratorJti() jti: string,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
  ) {
    // 刷新一致性由 AuthPolicyService.evaluateRefresh + RT 行权威判定；
    // 只有**显式声明**的 clientType 才参与比较（未声明 = 以 RT 行为准，不回落
    // admin-web 误伤 admin-desktop / native 刷新）。不再在 controller 手写比较。
    const clientContext = resolveClientTransportFacts(req)

    // 响应体是否回 jti 只看 **RT 行的 client_type**（服务端权威值）—— 浏览器即使
    // 自报 `x-client-type: miniapp` 也只拿 HttpOnly cookie，body 里不出现 jti。
    const {
      accessToken,
      jti: newJti,
      clientType: rowClientType,
    } = await this.authRefreshSharedService.getNewAccessToken(jti, deviceId, req.RT.sid, ctx.em, {
      clientType: clientContext.declared ? clientContext.clientType : undefined,
    })

    // set refresh token jti to cookie
    this.authCookieService.setRTJtiCookie(req, newJti)

    return new AuthTokenRotationDTO({
      accessToken,
      clientType: rowClientType,
      ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: newJti } : {}),
    })
  }
}
