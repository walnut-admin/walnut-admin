import type { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import type { IWalnutAdminClientType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IWalnutAdminClientContext } from '../client/client-context'
import type {
  IWalnutOAuthIdentityInput,
  IWalnutOAuthProviderSpec,
} from '../oauth/shared/oauth-login.service'
import { Injectable } from '@nestjs/common'
import { DefaultClientType, LocaleType, Realm } from '@walnut/contract'
import { createOAuthClientContext, OAuthLoginService } from '../oauth/shared/oauth-login.service'

/** `sys_user_oauth.provider` 的 Google 取值（DB CHECK 的静态值集，契约侧同名常量） */
export const GOOGLE_PROVIDER = 'google-one-tap'

/** Google FedCM strategy 在 guard 阶段产出的纯解析数据（不触发任何 DB 写入） */
export interface IWalnutAdminGoogleProfileResolution {
  googleUserId: string
  email: string
  name?: string
  picture?: string
}

/** Google 登录服务入参：解析数据 + 传输事实（端 / 设备 / 语言） */
export interface IWalnutAdminGoogleLoginInput extends IWalnutAdminGoogleProfileResolution {
  language: LocaleType
  deviceId: string
  clientContext: IWalnutAdminClientContext
}

/** Google 登录服务返回值（与 generateAuthTokens 对齐，外加登录用户 payload 供审计 / 补偿定位） */
export interface IWalnutAdminGoogleLoginResult {
  userId: string
  accessToken: string
  refreshTokenJti: string
  clientType: IWalnutAdminClientType
  authSessionKey: string
  /** 所有登录方式统一返回的 per-session 加密 key（与 authSessionKey 用途分离；见 AuthSuccessDTO） */
  sessionExportKey?: string
  sessionId: string
  /** 解析后的账号 payload：controller 回填 `req.user` 供 AuthLog 审计记录 userId / userName / realm */
  accessPayload: IWalnutAdminAccessTokenPayload
}

/**
 * Google FedCM 的差异规则：与 gitee/github 一致处全部复用 `OAuthLoginService`；
 * 唯一有意差异是「同邮箱复用」—— Google 已校验 `email_verified === true`，未绑定但
 * 邮箱身份存在且 verified+status 时复用原用户并补 OAuth 绑定；新邮箱身份直接落 verified。
 */
export const AuthGoogleProvider: IWalnutOAuthProviderSpec = {
  provider: GOOGLE_PROVIDER,
  displayName: 'Google',
  welcomeLabel: 'google',
  readNewUserSignup: async (settings: AppTechCacheAppSettingsService) =>
    (await settings.getAuthOAuthGoogleConfig()).newUserSignup,
  reuseExistingEmailIdentity: true,
  verifyEmailIdentityOnLogin: false,
  presetVerifiedEmailIdentity: true,
  buildSignupProfile: (input: IWalnutOAuthIdentityInput) => ({
    realm: Realm.ADMIN,
    avatar: input.avatar === '' ? null : input.avatar,
  }),
}

@Injectable()
export class AuthGoogleService {
  constructor(private readonly oauthLoginService: OAuthLoginService) {}

  /**
   * HTTP 登录入口：解析/建号/绑定 + 令牌签发在同一请求事务内完成；失败回滚全部 PG 写腿，
   * 并补偿删除 generateAuthTokens 已创建的 Redis 会话（覆盖事务提交失败等签发后错误）。
   */
  async loginWithGoogle(
    input: IWalnutAdminGoogleLoginInput,
  ): Promise<IWalnutAdminGoogleLoginResult> {
    return this.oauthLoginService.loginWithOAuth(AuthGoogleProvider, {
      providerUserId: input.googleUserId,
      email: input.email,
      userName: input.name ?? '',
      avatar: input.picture ?? '',
      language: input.language,
      deviceId: input.deviceId,
      clientContext: input.clientContext,
    })
  }

  /**
   * @description resolve local user for a verified Google identity
   * 保留独立解析入口（非 HTTP 调用方 / 集成用例）；与 `loginWithGoogle` 共用同一流程。
   * @param googleUserId Google `sub` —— 稳定且不可变，作为 providerId（不要用 email）
   * @param email Google `email`（调用方已校验 `email_verified === true`）
   */
  async validateGoogle(
    googleUserId: string,
    email: string,
    language: LocaleType,
    deviceId: string,
    avatar?: string,
    clientType: IWalnutAdminClientType = DefaultClientType,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    return this.oauthLoginService.validateIdentity(AuthGoogleProvider, {
      providerUserId: googleUserId,
      email,
      userName: '',
      avatar: avatar ?? '',
      language,
      deviceId,
      clientContext: createOAuthClientContext(clientType),
    })
  }

  // 签名适配：refresh 写腿迁 PG —— dbSession → em
  async authWithGoogleFedCM(
    payload: IWalnutAdminAccessTokenPayload,
    deviceId: string,
    em?: EntityManager,
    clientContext?: IWalnutAdminClientContext,
  ) {
    return this.oauthLoginService.generateAuthTokens(payload, deviceId, em, clientContext)
  }
}
