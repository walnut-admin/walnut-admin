import type { IWalnutAdminClientType } from '@walnut/contract'
import { Controller, HttpCode, HttpStatus, Post } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AdminMobileSignService,
  AuthClientPolicyService,
  MiniAppSignService,
  WechatSettingService,
} from '@walnut-server/auth'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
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
 * M1：C 端 APP（mobile-app）与 miniapp 共用同一通道（UA / 算法 / Redis 前缀）。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
 */
@Controller(SecurityRoutes.SIGN_MINIAPP)
@ApiTags('security/sign')
@WalnutAdminGuardSignFree()
@WalnutAdminGuardCapFree()
// K3.5：签名密钥只发给已认证会话；M0b 追加 admin-mobile（admin realm）；
// M1 追加 mobile-app（app realm，与 miniapp 同通道）。
@RequireRealm(Realm.APP, Realm.ADMIN)
@RequireClientType(ClientType.MINIAPP, ClientType.MOBILE_APP, ClientType.ADMIN_MOBILE)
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
      'Issue (or re-issue) a per-session native signKey for the current AT/session (miniapp / mobile-app / admin-mobile); 40101/40122/50302',
    DTO: AuthMiniAppSignKeyResponseDTO,
  })
  @WalnutAdminDecoratorThrottle(WechatSettingService)
  async issueKey(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
  ) {
    // 只有 native AT 能拿 per-session 签名密钥（其它端调到这里 → 40122）。
    // 白名单**不再手写**：直接读 `@RequireClientType` metadata（方法级优先、类级兜底），
    // 缺失 / 空集合 → 40122（fail-closed）。改装饰器即改运行期行为，不会漂移。
    const clientType = user.ct

    if (clientType === undefined || !readDeclaredSignKeyClientTypes().includes(clientType)) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    if (user.sid === undefined || user.sid === '') {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    // mobile-app 与 miniapp 共用同一通道（UA / 算法 / Redis 前缀），只有 admin-mobile 独立
    const signService =
      clientType === ClientType.ADMIN_MOBILE ? this.adminMobileSignService : this.miniAppSignService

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

/**
 * 运行期白名单的唯一真源 = `@RequireClientType` metadata（Nest `getAllAndOverride` 语义：
 * 方法级优先、类级兜底）。metadata 缺失 / 为空 → 空集合，调用方 fail-closed 40122。
 * 这样「改装饰器忘了改手写白名单」的 drift 在结构上不可能发生。
 */
function readDeclaredSignKeyClientTypes(): readonly IWalnutAdminClientType[] {
  const fromMethod = Reflect.getMetadata(
    WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE,
    signKeyHandlerOf(),
  ) as readonly IWalnutAdminClientType[] | undefined

  if (fromMethod !== undefined) {
    return fromMethod
  }

  const fromController = Reflect.getMetadata(
    WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE,
    SecuritySignMiniAppController,
  ) as readonly IWalnutAdminClientType[] | undefined

  return fromController ?? []
}

/** 从原型上取 issueKey 函数（方法级 metadata 挂在 descriptor.value 上；避免 unbound-method） */
function signKeyHandlerOf(): object {
  const descriptor = Object.getOwnPropertyDescriptor(
    SecuritySignMiniAppController.prototype,
    'issueKey',
  )

  if (typeof descriptor?.value !== 'function') {
    throw new TypeError('issueKey method not found')
  }

  return descriptor.value as object
}
