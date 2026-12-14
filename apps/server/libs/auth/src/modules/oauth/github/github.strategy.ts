import { Injectable, Logger } from '@nestjs/common'

import { ConfigService } from '@nestjs/config'
import { PassportStrategy } from '@nestjs/passport'

import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'

import { getWalnutAdminCookie } from '@walnut-server/cookie'
import { digestLogIdentifier } from '@walnut-server/utils/mask'
import { OAuthGitHubService } from './github.service'
import { Strategy } from './strategy'
// profile 的归一化全局类型：libs/auth/src/modules/oauth/types.d.ts（IWalnutAdminOAuthGitHubUserInfo）

// https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps#available-scopes
export const OAuthGitHubScope = ['read:user', 'user:email']

@Injectable()
export class OAuthGitHubStrategy extends PassportStrategy(
  Strategy,
  WalnutAdminConstAppAuthStrategy.OAUTH_GITHUB,
) {
  private readonly logger = new Logger(OAuthGitHubStrategy.name)

  constructor(
    configService: ConfigService,
    private readonly oauthGitHubService: OAuthGitHubService,
  ) {
    super({
      passReqToCallback: true,
      // getOrThrow：这两个 env 在 validation.ts 声明为必填字符串，配置校验在
      // ConfigModule 启动阶段已拦住缺失值；getOrThrow 让类型与「必填」口径一致
      // （get<string> 只回 string | undefined，而 oauth2 构造时缺 clientID 同样会抛错）。
      clientID: configService.getOrThrow<string>('auth.github.clientId'),
      clientSecret: configService.getOrThrow<string>('auth.github.clientSecret'),
      callbackURL: configService.get<string>('auth.github.callbackURL'),
      scope: OAuthGitHubScope,
    })
  }

  async validate(
    request: IWalnutAdminExpressRequest,
    _accessToken: string,
    _refreshToken: string,
    profile: IWalnutAdminOAuthGitHubUserInfo,
  ) {
    // profile 是 PII（email / login / avatar_url / 各家私有字段），整串 JSON 入日志
    // 等于把用户身份资料写进轮转日志。只打 provider 侧 id 与摘要邮箱（排障够用）。
    this.logger.log(`oauth github: id=${profile.id}, email=${digestLogIdentifier(profile.email)}`)

    const { id, login, email, avatar_url } = profile

    // Set identifier to request for later use
    request.identifier = email

    // Get device id from cookie
    const deviceId = getWalnutAdminCookie(request, WalnutAdminConstCookieKeys.DEVICE_ID)

    // Validate user identity
    return this.oauthGitHubService.validateIdentity(
      id,
      login,
      email,
      avatar_url,
      request.language,
      deviceId,
    )
  }
}
