import { Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { AuthCorePermissionsDTO, AuthSecretKeysResponseDTO, AuthService } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutAdminConstDecoratorRoleMode } from '@walnut-server/const/decorator/role'
import { AppTechCookieService } from '@walnut-server/cookie'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger'
import {
  AuthenticatedOnly,
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorEncryptResponse,
  WalnutAdminDecoratorHasRole,
  WalnutAdminDecoratorJti,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthRoutes, ClientType, Realm, Role } from '@walnut/contract'
import { AuthRequestOriginGuard } from './auth-request-origin.guard'
import { JwtRefreshGuard } from './modules/refresh/refresh.guard'

@Controller(AuthRoutes.BASE)
@ApiTags('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly cookieService: AppTechCookieService,
  ) {}

  @Get('permissions')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Get current user permission menus',
    DTO: AuthCorePermissionsDTO,
  })
  // B2：miniapp / mobile-app 登录后也要拿权限菜单；服务只读当前 user.userId，跨 realm 自助。
  @AuthenticatedOnly()
  async getPermission(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
  ) {
    const res = await this.authService.getAuthPermissions(user, deviceId)
    return new AuthCorePermissionsDTO(res)
  }

  @Post('signout')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardSignFree()
  // 仅服务端核实的原生会话免 CAP（活跃 RT 行 clientType + 设备匹配），浏览器必须 CAP
  @WalnutAdminGuardCapFree('native')
  @WalnutAdminGuardDeviceFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Signout, remove refresh token in db',
    primitive: 'boolean',
  })
  @UseGuards(AuthRequestOriginGuard, JwtRefreshGuard)
  @Public({
    reason: 'refresh-token signout: identity comes from the RT row, works for every realm',
  })
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async signout(
    @WalnutAdminDecoratorJti() jti: string,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
  ) {
    // signout 的 refresh 写腿迁 PG —— 单 em；身份从 RT 认
    await this.authService.signoutByRefreshToken(
      { jti, sid: req.RT.sid, deviceId, ip: req.realIp },
      ctx.em,
    )
    // clear refresh token in cookie
    this.cookieService.clearCookie(req, [{ key: WalnutAdminConstCookieKeys.RT_JTI }])
    return true
  }

  // vendor key 是服务端配置，不是「登录即可见」的前端配置。
  // 旧实现无任何权限/角色元数据（permission.guard 无元数据即放行），visitor / OTP
  // 自助注册用户都能拿到百度 AK。这里限制到 root / developer。
  @Get('keys')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasRole([Role.ROOT, Role.DEVELOPER], WalnutAdminConstDecoratorRoleMode.OR)
  @ApiWalnutOkResponse({
    description: 'get secret keys (B is an RSA envelope payload string)',
    DTO: AuthSecretKeysResponseDTO,
  })
  @RequireRealm(Realm.ADMIN)
  @WalnutAdminDecoratorEncryptResponse('B')
  async getSecretKeys() {
    return this.authService.getSecretKeys()
  }
}
