import { Injectable, Logger } from '@nestjs/common'
import { PassportStrategy } from '@nestjs/passport'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'
import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import { Realm } from '@walnut/contract'
import { Strategy } from 'passport-local'
import { resolveClientTransportFacts } from '../../client/client-context'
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
    // userName / finish 都是敏感标识（finish 是 OPAQUE 协议产物），
    // 日志只留摘要/长度，不打原文。
    this.logger.log(
      `validate: userName(${digestLogIdentifier(userName)}), finishLen=${finish.length}`,
    )

    request.identifier = userName

    const deviceId = getWalnutAdminDeviceId(request) ?? ''

    // 端只作为传输事实；入口白名单（admin realm 浏览器/桌面壳）由 RealmGuard
    // 在启动 OPAQUE 校验 / 读 identity 之前执行。
    const clientContext = resolveClientTransportFacts(request)

    // 旧 `/auth/opaque/user/login/*` 是 admin-web / admin-desktop 过渡兼容别名：
    // 只接受 admin realm 账号（跨域账号在口令证明通过后 40137；新客户端走统一
    // `/auth/opaque/login/*`）。
    return this.authOpaqueUserService.validateOpaqueUser(
      userName,
      finish,
      deviceId,
      clientContext.clientType,
      request.realIp,
      [Realm.ADMIN],
    )
  }
}
