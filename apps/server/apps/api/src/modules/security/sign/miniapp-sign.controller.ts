import { Controller, HttpCode, HttpStatus, Post } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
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
import { ClientType, Realm, SecurityRoutes } from '@walnut/contract'
import { AuthMiniAppSignKeyResponseDTO } from '@/modules/auth/modules/wechat/dto/wechat.dto'

/**
 * 小程序 per-session 签名密钥重发端点。
 *
 * 与 `SecuritySignController` 分开一个 controller：后者类级 `JwtFree` / `DeviceFree`
 * （RSA 握手引导端点），metadata 无法在方法级「反解除」；而本端点**必须** JWT + Device
 * （签名密钥只能发给已认证会话），只 SignFree（还没有 signKey 时也要能签发）。
 * 路径前缀 `SecurityRoutes.SIGN_MINIAPP` 与 contract 常量逐字对应。
 */
@Controller(SecurityRoutes.SIGN_MINIAPP)
@ApiTags('security/sign')
@WalnutAdminGuardSignFree()
@WalnutAdminGuardCapFree()
// K3.5：签名密钥只发给 app realm 的 miniapp 会话（handler 另有 AT.ct 断言）。
@RequireRealm(Realm.APP)
@RequireClientType(ClientType.MINIAPP)
export class SecuritySignMiniAppController {
  constructor(
    private readonly miniAppSignService: MiniAppSignService,
    private readonly clientPolicyService: AuthClientPolicyService,
    private readonly tokenService: AppTokenService,
  ) {}

  @Post('key')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description:
      'Issue (or re-issue) a per-session miniapp signKey for the current AT/session; 40101/40122/50302',
    DTO: AuthMiniAppSignKeyResponseDTO,
  })
  @WalnutAdminDecoratorThrottle(WechatSettingService)
  async issueKey(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
  ) {
    // 只有 miniapp AT 能拿小程序签名密钥（admin AT 调到这里 → 40122）
    if (user.ct !== ClientType.MINIAPP) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    if (user.sid === undefined || user.sid === '') {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    const policy = await this.clientPolicyService.resolve(Realm.APP, ClientType.MINIAPP)
    const absoluteTtlSeconds = await this.clientPolicyService.resolveAbsoluteTtlSeconds(policy)
    const ttlSeconds = Math.min(
      this.tokenService.getRefreshTokenExpireSeconds(),
      absoluteTtlSeconds,
    )

    const issued = await this.miniAppSignService.issue({
      userId: user.userId,
      deviceId,
      sessionId: user.sid,
      ttlSeconds,
    })

    return new AuthMiniAppSignKeyResponseDTO(issued)
  }
}
