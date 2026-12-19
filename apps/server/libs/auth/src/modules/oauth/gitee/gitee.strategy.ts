import type { IWalnutAdminOAuthProfileResolution } from '../shared/oauth-login.types'
import { Injectable, Logger } from '@nestjs/common'

import { ConfigService } from '@nestjs/config'
import { PassportStrategy } from '@nestjs/passport'

import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'

import { digestLogIdentifier } from '@walnut-server/utils/mask'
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

  constructor(configService: ConfigService) {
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

  /**
   * guard 阶段只做外部 profile 的解析与日志脱敏，**不触碰数据库**：
   * 账号解析/建号/绑定与令牌签发统一交给 controller 在同一个请求事务里完成，
   * 避免 guard 阶段早提交导致后续签发失败留下孤儿账号 / 绑定。
   */
  async validate(
    request: IWalnutAdminExpressRequest,
    _accessToken: string,
    _refreshToken: string,
    profile: IWalnutAdminOAuthGiteeUserInfo,
  ): Promise<IWalnutAdminOAuthProfileResolution> {
    // （与 github.strategy 同款漏点，清单外补齐）：profile 是 PII，整串 JSON 不入日志；
    // 只打 provider 侧 id 与摘要邮箱。
    this.logger.log(`oauth gitee: id=${profile.id}, email=${digestLogIdentifier(profile.email)}`)

    const { id, name, email, avatar_url } = profile

    // Set identifier to request for later use
    request.identifier = email

    return {
      provider: 'gitee',
      providerUserId: String(id),
      userName: name,
      email,
      avatar: avatar_url,
    }
  }
}
