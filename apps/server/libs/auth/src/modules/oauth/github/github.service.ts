import type { EntityManager } from 'typeorm'
import type {
  IWalnutAdminOAuthLoginInput,
  IWalnutAdminOAuthLoginResult,
} from '../shared/oauth-login.types'
import { Injectable, Logger } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { toSettingBoolean } from '@walnut-server/const/app/setting'
import {
  runAfterCommit,
  WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
  WalnutPGConnectionName,
  withWalnutRlsTransaction,
} from '@walnut-server/db'

import type { IWalnutAdminClientType } from '@walnut/contract'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionSignupBanned } from '@walnut-server/exceptions/business/auth'
import {
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserOAuthRepositoryService,
  SysUserRepositoryService,
  SysUserSharedService,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut-server/identity'
import { fireAndForget } from '@walnut-server/utils/fire-and-forget'
import { DefaultClientType, DefaultRealm, LocaleType, LoginChannel, Realm } from '@walnut/contract'
import { DataSource } from 'typeorm'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { digestLogIdentifier } from '../../shared/log-privacy'
import { AuthSharedService } from '../../shared/shared.service'
import { SharedWelcomeService } from '../../shared/welcome/welcome.service'
import { runWithAfterCommitHooks } from '../shared/oauth-login-transaction'

export type {
  IWalnutAdminOAuthLoginInput,
  IWalnutAdminOAuthLoginResult,
  IWalnutAdminOAuthProfileResolution,
} from '../shared/oauth-login.types'

@Injectable()
export class OAuthGitHubService {
  private readonly logger = new Logger(OAuthGitHubService.name)

  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly pgDataSource: DataSource,
    private readonly sysUserSharedService: SysUserSharedService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly userIdentityRepoService: SysUserIdentityRepositoryService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
    private readonly sysUserOAuthRepoService: SysUserOAuthRepositoryService,
    private readonly welcomeService: SharedWelcomeService,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly authSharedService: AuthSharedService,
    private readonly authPolicyService: AuthPolicyService,
  ) {}

  /**
   * OAuth 回调登录：**账号解析/建号/绑定 + 邮箱身份校验 + 令牌签发**在同一请求事务内完成。
   * 失败时 PG 整体回滚，随后补偿删除已创建的 Redis 会话（generateAuthTokens 内部失败已自带补偿，
   * 这里覆盖事务提交失败等签发之后才暴露的错误），调用方在事务外投递 SSE / 返回结果页。
   */
  async loginWithOAuth(input: IWalnutAdminOAuthLoginInput): Promise<IWalnutAdminOAuthLoginResult> {
    let issued: { userId: string; sessionId: string } | null = null

    try {
      return await runWithAfterCommitHooks(
        async () =>
          withWalnutRlsTransaction(
            this.pgDataSource,
            WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
            async (manager) => {
              const payload = await this.resolveIdentityInTransaction(input, manager)

              // Mark email identity as verified after successful OAuth validation
              await this.userIdentitySharedService.verifyIdentity(
                payload.userId,
                WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
                'login',
                manager,
              )

              const tokens = await this.authSharedService.generateAuthTokens(
                payload,
                input.deviceId,
                manager,
                undefined,
                input.clientContext,
              )

              issued = { userId: payload.userId, sessionId: tokens.sessionId }

              return { userId: payload.userId, ...tokens, accessPayload: payload }
            },
            { logger: this.logger },
          ),
        this.logger,
      )
    } catch (error) {
      // TS 不跟踪回调内的赋值控制流：显式收窄，避免把 issued 误判为恒 null
      const issuedSnapshot = issued as { userId: string; sessionId: string } | null
      if (issuedSnapshot !== null) {
        await this.authSharedService.compensateIssuedSession(
          issuedSnapshot.userId,
          input.deviceId,
          issuedSnapshot.sessionId,
        )
      }
      throw error
    }
  }

  /**
   * Validate user identity from github：已绑定 → 复用；否则查邮箱身份，邮箱已存在则拒绝
   * （email already used），无邮箱身份且允许自动注册时建号并绑定。
   * 保留为独立解析入口（非 HTTP 调用方 / 集成用例）；HTTP 登录走 `loginWithOAuth` 的单事务链路。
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
    return runWithAfterCommitHooks(
      async () =>
        withWalnutRlsTransaction(
          this.pgDataSource,
          WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
          async (manager) =>
            this.resolveIdentityInTransaction(
              {
                provider: 'github',
                providerUserId: githubUserId,
                userName,
                email,
                avatar,
                language,
                deviceId,
                clientContext: {
                  clientType,
                  isBrowser: true,
                  declared: false,
                },
              },
              manager,
            ),
          { logger: this.logger },
        ),
      this.logger,
    )
  }

  private async resolveIdentityInTransaction(
    input: IWalnutAdminOAuthLoginInput,
    manager: EntityManager,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    const { providerUserId, userName, email, avatar, language, deviceId } = input
    const clientType = input.clientContext.clientType

    // Step 1: Check if this github account is already bound
    const existingBinding = await this.sysUserOAuthRepoService.findByProviderAndProviderId(
      'github',
      providerUserId,
      manager,
    )

    if (existingBinding) {
      this.logger.log(
        `GitHub user ${digestLogIdentifier(providerUserId)} login with existing binding`,
      )

      // GitHub account already bound, return the associated user
      const user = await this.sysUserRepoService.findUserByUserId(existingBinding.userId, manager)
      if (!user) {
        this.logger.error(`OAuth binding exists but user not found: ${existingBinding.userId}`)
        throw new WalnutAdminExceptionSignupBanned()
      }

      // realm 主判定先于任何绑定 / 会话动作；OAuth 通道只服务 admin 账号域。
      await this.authPolicyService.assertLoginEntryAllowed({
        userRealm: user.realm ?? DefaultRealm,
        clientType,
        channel: LoginChannel.OAUTH,
        userId: user.id,
      })

      return this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(user, deviceId, manager)
    }

    // Step 2: Not bound - check if new user signup is allowed early
    const githubConfig = await this.cacheAppSettingsService.getAuthOAuthGitHubConfig()

    if (!toSettingBoolean(githubConfig.newUserSignup)) {
      throw new WalnutAdminExceptionSignupBanned()
    }

    // Step 3: Check email
    const emailHash = this.userIdentitySharedService.generateValueHash(email)

    const emailIdentity = await this.userIdentityRepoService.findByValueHash(
      WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      emailHash,
      manager,
    )

    if (emailIdentity) {
      // Email identity exists - this email is already used by another user
      // Reject with specific error to inform frontend
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.emailAlreadyBound',
      })
    }

    // Email identity not exists - new user signup
    return this.createNewUserWithOAuth(
      providerUserId,
      userName,
      email,
      avatar,
      language,
      deviceId,
      manager,
      clientType,
    )
  }

  /**
   * @description Create new user with email identity and OAuth binding
   */
  private async createNewUserWithOAuth(
    githubUserId: string,
    userName: string,
    email: string,
    avatar: string,
    language: LocaleType,
    deviceId: string,
    em: EntityManager,
    clientType: IWalnutAdminClientType = DefaultClientType,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    this.logger.log(`Creating new user from GitHub: ${digestLogIdentifier(email)}`)

    // Create new user
    const result =
      await this.sysUserSharedService.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
        { realm: Realm.ADMIN, userName, avatar },
        deviceId,
        em,
      )

    // 新账号同样过入口 realm 判定（失败随事务回滚，不留下孤儿账号 / identity / 绑定）
    await this.authPolicyService.assertLoginEntryAllowed({
      userRealm: result.realm ?? DefaultRealm,
      clientType,
      channel: LoginChannel.OAUTH,
      userId: result.userId,
    })

    // Create email identity in user_identity table
    await this.userIdentitySharedService.createIdentity(
      result.userId,
      WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      email,
      em,
    )

    // Bind github OAuth info
    await this.sysUserOAuthRepoService.bindOAuthForUser(result.userId, 'github', githubUserId, em)

    // Send welcome email only after the login transaction commits
    await runAfterCommit(async () => {
      fireAndForget(
        this.welcomeService.sendWelcomeByType('email', email, language),
        this.logger,
        'welcome message after oauth signup (github)',
      )
    })

    return result
  }
}
