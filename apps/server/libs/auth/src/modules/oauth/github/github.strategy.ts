import type { IWalnutAdminOAuthProfileResolution } from '../shared/oauth-login.types'
import { Injectable, Logger } from '@nestjs/common'

import { ConfigService } from '@nestjs/config'
import { PassportStrategy } from '@nestjs/passport'

import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'

import { digestLogIdentifier } from '@walnut-server/utils/mask'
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

  constructor(configService: ConfigService) {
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

  /**
   * guard 阶段只做外部 profile 的解析与日志脱敏，**不触碰数据库**：
   * 账号解析/建号/绑定与令牌签发统一交给 controller 在同一个请求事务里完成，
   * 避免 guard 阶段早提交导致后续签发失败留下孤儿账号 / 绑定。
   */
  async validate(
    request: IWalnutAdminExpressRequest,
    _accessToken: string,
    _refreshToken: string,
    profile: IWalnutAdminOAuthGitHubUserInfo,
  ): Promise<IWalnutAdminOAuthProfileResolution> {
    // profile 是 PII（email / login / avatar_url / 各家私有字段），整串 JSON 入日志
    // 等于把用户身份资料写进轮转日志。只打 provider 侧 id 与摘要邮箱（排障够用）。
    this.logger.log(`oauth github: id=${profile.id}, email=${digestLogIdentifier(profile.email)}`)

    const { id, login, email, avatar_url } = profile

    // Set identifier to request for later use
    request.identifier = email

    return {
      provider: 'github',
      providerUserId: String(id),
      userName: login,
      email,
      avatar: avatar_url,
    }
  }
}
