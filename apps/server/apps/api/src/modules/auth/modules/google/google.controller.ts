import { Controller, HttpCode, HttpStatus, Post, Request, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  assertEndpointClientAllowed,
  AuthCookieService,
  AuthGoogleService,
  AuthSuccessDTO,
  resolveClientContext,
  WalnutAdminGuardJwtFree,
} from '@walnut-server/auth'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'

import type { WalnutTxContext } from '@walnut-server/db'
import { IWalnutAdminConstAppSettingAuthOAuthGoogleKeys } from '@walnut-server/const/app/setting'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  WalnutAdminDecoratorAuthLog,
  WalnutAdminDecoratorDataScopeSystemChannel,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorFunctionalGuard,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthRoutes, ClientType } from '@walnut/contract'
import { AuthGoogleGuard } from './google.guard'

@Controller(AuthRoutes.GOOGLE)
@ApiTags('auth/google')
@WalnutAdminGuardJwtFree()
@WalnutAdminGuardSignFree()
// 补全同邮箱复用 + user_identity / user_oauth 绑定后，端点不再 `defaultClosed`。开放由 `app.auth.google.authEnable` 决定；新账号另看
// `newUserSignup`（服务层在建号前判定）。零配置（settings 缺失）仍是 50301，因为
// functional guard 对「缓存无此键」按关闭处理 —— 与 gitee/github 同口径。
@WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOAuthGoogleKeys>(
  WalnutAdminConstAppSettingKeys.APP_AUTH_GOOGLE,
  'authEnable',
)
// 数据权限三期：登录链系统通道（匿名进入，按 provider/邮箱绑定读写 sys_user）
@WalnutAdminDecoratorDataScopeSystemChannel()
export class AuthGoogleController {
  constructor(
    private readonly authGoogleService: AuthGoogleService,
    private readonly authCookieService: AuthCookieService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Auth with google fed_cm',
    DTO: AuthSuccessDTO,
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.OAUTH_GOOGLE_FED_CM)
  @UseGuards(AuthGoogleGuard)
  async login(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Request() req: IWalnutAdminExpressRequest,
  ) {
    // OAuth（Google）只服务 admin realm 的浏览器/桌面壳；策略与 realm 绑定
    // 依赖入口声明的 clientType（与 OPAQUE/OTP 入口同一份白名单）。
    const clientContext = resolveClientContext(req)
    assertEndpointClientAllowed(clientContext, [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP])

    // refresh 写腿迁 PG —— 单 em
    const { accessToken, refreshTokenJti, authSessionKey } =
      await this.authGoogleService.authWithGoogleFedCM(user, deviceId, ctx.em, clientContext)

    // set refresh token jti to cookie
    this.authCookieService.setRTJtiCookie(req, refreshTokenJti)

    return new AuthSuccessDTO({ accessToken, sessionKey: authSessionKey })
  }
}
