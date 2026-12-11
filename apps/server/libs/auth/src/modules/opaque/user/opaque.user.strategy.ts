import { Injectable, Logger } from '@nestjs/common'
import { PassportStrategy } from '@nestjs/passport'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'
import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import { ClientType } from '@walnut/contract'
import { Strategy } from 'passport-local'
import { assertEndpointClientAllowed, resolveClientContext } from '../../client/client-context'
import { digestLogIdentifier } from '../../shared/log-privacy'
import { AuthOpaqueUserService } from './opaque.user.service'

@Injectable()
export class AuthOpaqueUserStrategy extends PassportStrategy(
  Strategy,
  WalnutAdminConstAppAuthStrategy.AUTH_OPAQUE,
) {
  private readonly logger = new Logger(AuthOpaqueUserStrategy.name)

  constructor(private readonly authOpaqueUserService: AuthOpaqueUserService) {
    super({
      usernameField: 'userName',
      passwordField: 'finish',
      passReqToCallback: true,
    })
  }

  async validate(request: IWalnutAdminExpressRequest, userName: string, finish: string) {
    // P3（安全复审）：userName / finish 都是敏感标识（finish 是 OPAQUE 协议产物），
    // 日志只留摘要/长度，不打原文。
    this.logger.log(
      `validate: userName(${digestLogIdentifier(userName)}), finishLen=${finish.length}`,
    )

    request.identifier = userName

    const deviceId = getWalnutAdminDeviceId(request) ?? ''

    // P1-2：OPAQUE 口令登录只服务 admin realm 的浏览器/桌面壳
    const clientContext = resolveClientContext(request)

    // P1-3（第三轮复审）：与 OTP 同口径，在启动 OPAQUE 校验/读 identity 之前拒绝
    assertEndpointClientAllowed(clientContext, [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP])

    return this.authOpaqueUserService.validateOpaqueUser(
      userName,
      finish,
      deviceId,
      clientContext.clientType,
    )
  }
}
