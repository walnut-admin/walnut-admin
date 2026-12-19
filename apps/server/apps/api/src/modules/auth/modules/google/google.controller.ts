import type { IWalnutAdminGoogleProfileResolution } from '@walnut-server/auth'
import { Controller, HttpCode, HttpStatus, Post, Request, UseGuards } from '@nestjs/common'
import { ApiBody, ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthGoogleLoginDTO,
  AuthGoogleService,
  AuthSuccessDTO,
  resolveClientTransportFacts,
  WalnutAdminGuardJwtFree,
} from '@walnut-server/auth'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'

import { IWalnutAdminConstAppSettingAuthOAuthGoogleKeys } from '@walnut-server/const/app/setting'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  AuthFlow,
  Public,
  RequireClientType,
  RequireRealm,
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
  @ApiBody({ type: AuthGoogleLoginDTO })
  @ApiWalnutOkResponse({
    description: 'Auth with google fed_cm',
    DTO: AuthSuccessDTO,
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.OAUTH_GOOGLE_FED_CM)
  @UseGuards(AuthGoogleGuard)
  // K2 登录入口元数据：Google FedCM 与 OPAQUE/OTP 同一份 admin 白名单。
  @Public({ reason: 'Google FedCM login: anonymous admin-realm entry' })
  @AuthFlow('login')
  @RequireRealm('admin')
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async login(
    @WalnutAdminDecoratorUser() resolution: IWalnutAdminGoogleProfileResolution,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Request() req: IWalnutAdminExpressRequest,
  ) {
    // 账号解析/建号/绑定 + 令牌签发在 service 自有事务里原子完成（失败整体回滚）；
    // 入口白名单已由 RealmGuard 执行，这里只提供传输事实。
    const clientContext = resolveClientTransportFacts(req)

    const { accessToken, refreshTokenJti, authSessionKey, sessionExportKey, accessPayload } =
      await this.authGoogleService.loginWithGoogle({
        ...resolution,
        language: req.language,
        deviceId,
        clientContext,
      })

    // AuthLog 审计从 req.user 读 userId / userName / realm：回填解析后的账号 payload
    // （旧策略在 guard 阶段返回 payload 的等价物，不改变审计口径）
    if (accessPayload !== undefined) {
      req.user = accessPayload
    }

    // set refresh token jti to cookie
    this.authCookieService.setRTJtiCookie(req, refreshTokenJti)

    return new AuthSuccessDTO({
      accessToken,
      sessionKey: authSessionKey,
      ...(sessionExportKey === undefined ? {} : { sessionExportKey }),
    })
  }
}
