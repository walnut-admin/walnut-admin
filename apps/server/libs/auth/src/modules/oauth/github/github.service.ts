import type { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import type { IWalnutAdminClientType, LocaleType } from '@walnut/contract'
import type {
  IWalnutOAuthIdentityInput,
  IWalnutOAuthProviderSpec,
} from '../shared/oauth-login.service'
import type {
  IWalnutAdminOAuthLoginInput,
  IWalnutAdminOAuthLoginResult,
} from '../shared/oauth-login.types'
import { Injectable } from '@nestjs/common'
import { DefaultClientType, Realm } from '@walnut/contract'
import { createOAuthClientContext, OAuthLoginService } from '../shared/oauth-login.service'

export type {
  IWalnutAdminOAuthLoginInput,
  IWalnutAdminOAuthLoginResult,
  IWalnutAdminOAuthProfileResolution,
} from '../shared/oauth-login.types'

/** GitHub provider 的差异规则（统一流程见 OAuthLoginService） */
export const OAuthGitHubProvider: IWalnutOAuthProviderSpec = {
  provider: 'github',
  displayName: 'GitHub',
  welcomeLabel: 'github',
  readNewUserSignup: async (settings: AppTechCacheAppSettingsService) =>
    (await settings.getAuthOAuthGitHubConfig()).newUserSignup,
  reuseExistingEmailIdentity: false,
  verifyEmailIdentityOnLogin: true,
  presetVerifiedEmailIdentity: false,
  buildSignupProfile: (input: IWalnutOAuthIdentityInput) => ({
    realm: Realm.ADMIN,
    userName: input.userName,
    avatar: input.avatar,
  }),
}

/**
 * GitHub OAuth 兼容门面：HTTP 登录与旧 `validateIdentity` 入口都委托统一
 * `OAuthLoginService`（同一事务/解析/绑定/签发/补偿流程），这里只保留 provider 入参形状。
 */
@Injectable()
export class OAuthGitHubService {
  constructor(private readonly oauthLoginService: OAuthLoginService) {}

  async loginWithOAuth(input: IWalnutAdminOAuthLoginInput): Promise<IWalnutAdminOAuthLoginResult> {
    return this.oauthLoginService.loginWithOAuth(OAuthGitHubProvider, input)
  }

  /**
   * 兼容解析入口（非 HTTP 调用方 / 集成用例）：与 `loginWithOAuth` 共用统一流程，
   * 只解析/建号/绑定并返回账号 payload，不签发令牌。
   */
  async validateIdentity(
    githubUserId: string,
    userName: string,
    email: string,
    avatar: string,
    language: LocaleType,
    deviceId: string,
    clientType: IWalnutAdminClientType = DefaultClientType,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    return this.oauthLoginService.validateIdentity(OAuthGitHubProvider, {
      providerUserId: githubUserId,
      userName,
      email,
      avatar,
      language,
      deviceId,
      clientContext: createOAuthClientContext(clientType),
    })
  }
}
