import { Injectable, Logger } from '@nestjs/common'

import { ConfigService } from '@nestjs/config'
import { PassportStrategy } from '@nestjs/passport'

import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'

import { getWalnutAdminCookie } from '@walnut-server/cookie'
import { digestLogIdentifier } from '@walnut-server/utils/mask'
import { OAuthGiteeService } from './gitee.service'
import { Strategy } from './strategy'
// profile 的归一化全局类型：libs/auth/src/modules/oauth/types.d.ts（IWalnutAdminOAuthGiteeUserInfo）

// https://gitee.com/oauth/applications
export const OAuthGiteeScope = ['user_info', 'emails']

@Injectable()
export class OAuthGiteeStrategy extends PassportStrategy(
  Strategy,
  WalnutAdminConstAppAuthStrategy.OAUTH_GITEE,
) {
  private readonly logger = new Logger(OAuthGiteeStrategy.name)

  constructor(
    configService: ConfigService,
    private readonly oauthGiteeService: OAuthGiteeService,
  ) {
    super({
      passReqToCallback: true,
      // getOrThrow：这两个 env 在 validation.ts 声明为必填字符串，配置校验在
      // ConfigModule 启动阶段已拦住缺失值；getOrThrow 让类型与「必填」口径一致
      // （get<string> 只回 string | undefined，而 oauth2 构造时缺 clientID 同样会抛错）。
      clientID: configService.getOrThrow<string>('auth.gitee.clientId'),
      clientSecret: configService.getOrThrow<string>('auth.gitee.clientSecret'),
      callbackURL: configService.get<string>('auth.gitee.callbackURL'),
      scope: OAuthGiteeScope,
    })
  }

  async validate(
    request: IWalnutAdminExpressRequest,
    _accessToken: string,
    _refreshToken: string,
    profile: IWalnutAdminOAuthGiteeUserInfo,
  ) {
    // （与 github.strategy 同款漏点，清单外补齐）：profile 是 PII，整串 JSON 不入日志；
    // 只打 provider 侧 id 与摘要邮箱。
    this.logger.log(`oauth gitee: id=${profile.id}, email=${digestLogIdentifier(profile.email)}`)

    const { id, name, email, avatar_url } = profile

    // Set identifier to request for later use
    request.identifier = email

    // Get device id from cookie
    const deviceId = getWalnutAdminCookie(request, WalnutAdminConstCookieKeys.DEVICE_ID)

    // Validate user identity
    return this.oauthGiteeService.validateIdentity(
      id,
      name,
      email,
      avatar_url,
      request.language,
      deviceId,
    )
  }
}
