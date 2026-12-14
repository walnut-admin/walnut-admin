import type { IWalnutAdminClientType } from '@walnut/contract'
import { Controller, HttpCode, HttpStatus, Post } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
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
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AppTokenService } from '@walnut-server/token'
import { ClientType, Realm, SecurityRoutes } from '@walnut/contract'
import { AuthMiniAppSignKeyResponseDTO } from '@/modules/auth/modules/wechat/dto/wechat.dto'

/**
 * native per-session 签名密钥重发端点。
 * 必须 JWT + Device（密钥只发已认证会话），只 SignFree（还没有 signKey 时也要能签发）。
 * MFAFree：signKey 只绑定已认证的 user / device / sid，是管理员在原生端完成第二因子
 * （签名访问 `/auth/mfa/status`、TOTP / WebAuthn verify）所必需的通道；它**不豁免业务
 * 端点** —— 那些端点仍由 MFA guard 按账号 realm 返回 40114 / 40115。
 * K7c：miniapp / mobile-app 的 admin 与 app 会话共用同一通道（UA / 算法 / Redis 前缀），
 * 通道由 AT `ct` 选择，声明头不能越权选通道。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
 */
@Controller(SecurityRoutes.SIGN_MINIAPP)
@ApiTags('security/sign')
@WalnutAdminGuardSignFree()
@WalnutAdminGuardCapFree()
@WalnutAdminGuardMFAFree()
// K3.5：签名密钥只发给已认证会话；K7c 后原生载体只有 miniapp / mobile-app（两个账号域）。
@RequireRealm(Realm.APP, Realm.ADMIN)
@RequireClientType(ClientType.MINIAPP, ClientType.MOBILE_APP)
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
      'Issue (or re-issue) a per-session native signKey for the current AT/session (miniapp / mobile-app, admin or app realm); 40101/40122/50302',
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

    // miniapp 与 mobile-app 共用同一通道（UA / 算法 / Redis 前缀）；admin / app 会话同通道。
    const signService = this.miniAppSignService

    // 会话 realm 只取 AT（账号 user.realm 的签发快照）：admin 会话不能读 app 档位的 TTL。
    const realm = user.realm === Realm.APP ? Realm.APP : Realm.ADMIN
    const policy = await this.clientPolicyService.resolve(realm, clientType)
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
