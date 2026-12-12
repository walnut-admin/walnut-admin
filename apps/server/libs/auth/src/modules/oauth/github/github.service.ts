import type { EntityManager } from 'typeorm'
import { Injectable, Logger } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { toSettingBoolean } from '@walnut-server/const/app/setting'
import {
  WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
  WalnutPGConnectionName,
  withWalnutRlsTransaction,
} from '@walnut-server/db'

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
import { LocaleType } from '@walnut/contract'
import { DataSource } from 'typeorm'
import { digestLogIdentifier } from '../../shared/log-privacy'
import { SharedWelcomeService } from '../../shared/welcome/welcome.service'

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
  ) {}

  /**
   * Validate user identity from github：已绑定 → 复用；否则查邮箱身份，邮箱已存在则拒绝
   * （email already used），无邮箱身份且允许自动注册时建号并绑定。
   * 本流程在 passport strategy（guard 阶段）发起，早于请求事务 —— 自管 PG 事务：
   * `withWalnutRlsTransaction` 负责 connect / start / RLS(system) / 回滚与释放。
   */
  async validateIdentity(
    githubUserId: string,
    userName: string,
    email: string,
    avatar: string,
    language: LocaleType,
    deviceId: string,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    return withWalnutRlsTransaction(
      this.pgDataSource,
      WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
      async (manager) => {
        // Step 1: Check if this github account is already bound
        const existingBinding = await this.sysUserOAuthRepoService.findByProviderAndProviderId(
          'github',
          githubUserId,
          manager,
        )

        if (existingBinding) {
          this.logger.log(
            `GitHub user ${digestLogIdentifier(githubUserId)} login with existing binding`,
          )

          // GitHub account already bound, return the associated user
          const user = await this.sysUserRepoService.findUserByUserId(
            existingBinding.userId,
            manager,
          )
          if (!user) {
            this.logger.error(`OAuth binding exists but user not found: ${existingBinding.userId}`)
            throw new WalnutAdminExceptionSignupBanned()
          }
          return this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
            user,
            deviceId,
            manager,
          )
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
          githubUserId,
          userName,
          email,
          avatar,
          language,
          deviceId,
          manager,
        )
      },
      { logger: this.logger },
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
  ): Promise<IWalnutAdminAccessTokenPayload> {
    this.logger.log(`Creating new user from GitHub: ${digestLogIdentifier(email)}`)

    // Create new user
    const result =
      await this.sysUserSharedService.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
        { userName, avatar },
        deviceId,
        em,
      )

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

    // Send welcome email
    fireAndForget(
      this.welcomeService.sendWelcomeByType('email', email, language),
      this.logger,
      'welcome message after oauth signup (github)',
    )

    return result
  }
}
