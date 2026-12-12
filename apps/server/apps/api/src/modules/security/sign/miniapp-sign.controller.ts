import { Controller, HttpCode, HttpStatus, Post } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AdminMobileSignService,
  AuthClientPolicyService,
  MiniAppSignService,
  WechatSettingService,
} from '@walnut-server/auth'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionClientNotAllowed,
} from '@walnut-server/exceptions/business/auth'
import {
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorThrottle,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AppTokenService } from '@walnut-server/token'
import { ClientType, getRealmByClientType, Realm, SecurityRoutes } from '@walnut/contract'
import { AuthMiniAppSignKeyResponseDTO } from '@/modules/auth/modules/wechat/dto/wechat.dto'

/**
 * native per-session 签名密钥重发端点。
 * 必须 JWT + Device（密钥只发已认证会话），只 SignFree（还没有 signKey 时也要能签发）。
 * M0b：通道由 AT `ct` 选择（miniapp / admin-mobile），声明头不能越权选通道。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
 */
@Controller(SecurityRoutes.SIGN_MINIAPP)
@ApiTags('security/sign')
@WalnutAdminGuardSignFree()
@WalnutAdminGuardCapFree()
// K3.5：签名密钥只发给已认证会话；M0b 追加 admin-mobile（admin realm）。
@RequireRealm(Realm.APP, Realm.ADMIN)
@RequireClientType(ClientType.MINIAPP, ClientType.ADMIN_MOBILE)
export class SecuritySignMiniAppController {
  constructor(
    private readonly miniAppSignService: MiniAppSignService,
    private readonly adminMobileSignService: AdminMobileSignService,
    private readonly clientPolicyService: AuthClientPolicyService,
    private readonly tokenService: AppTokenService,
  ) {}

  @Post('key')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description:
      'Issue (or re-issue) a per-session native signKey for the current AT/session (miniapp / admin-mobile); 40101/40122/50302',
    DTO: AuthMiniAppSignKeyResponseDTO,
  })
  @WalnutAdminDecoratorThrottle(WechatSettingService)
  async issueKey(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
  ) {
    // 只有 native AT 能拿 per-session 签名密钥（其它端调到这里 → 40122）
    const clientType = user.ct

    if (clientType !== ClientType.MINIAPP && clientType !== ClientType.ADMIN_MOBILE) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    if (user.sid === undefined || user.sid === '') {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    const signService =
      clientType === ClientType.MINIAPP ? this.miniAppSignService : this.adminMobileSignService

    const policy = await this.clientPolicyService.resolve(
      getRealmByClientType(clientType),
      clientType,
    )
    const absoluteTtlSeconds = await this.clientPolicyService.resolveAbsoluteTtlSeconds(policy)
    const ttlSeconds = Math.min(
      this.tokenService.getRefreshTokenExpireSeconds(),
      absoluteTtlSeconds,
    )

    const issued = await signService.issue({
      userId: user.userId,
      deviceId,
      sessionId: user.sid,
      ttlSeconds,
    })

    return new AuthMiniAppSignKeyResponseDTO(issued)
  }
}
