import type { EntityManager } from 'typeorm'
import type { IWalnutAdminClientContext } from '../client/client-context'
import { Injectable, Logger } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { toSettingBoolean } from '@walnut-server/const/app/setting'
import {
  WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
  WalnutPGConnectionName,
  withWalnutRlsTransaction,
} from '@walnut-server/db'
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
import { AuthSharedService } from '../shared/shared.service'
import { SharedWelcomeService } from '../shared/welcome/welcome.service'

/** `sys_user_oauth.provider` 的 Google 取值（DB CHECK 的静态值集，契约侧同名常量） */
const GOOGLE_PROVIDER = 'google-one-tap'

/**
 * Google FedCM 登录：与 gitee/github 对齐，唯一有意差异是「同邮箱复用」。
 * 1. `(provider=google-one-tap, provider_id=sub)` 已绑定 → 直接复用该用户；
 * 2. 未绑定但邮箱身份存在 → 复用并补绑定。Google 已校验 `email_verified === true`，
 * 邮箱所有权成立；
 * 3. 都没有 → 按 `app.auth.google.newUserSignup` 决定是否建号，建号时写
 * `user_identity` + `sys_user_oauth` 绑定并发欢迎邮件；
 * 4. 全程单事务（登录链在 guard 阶段，早于请求事务拦截器，自管 RLS system 事务）。
 */
@Injectable()
export class AuthGoogleService {
  private readonly logger = new Logger(AuthGoogleService.name)

  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly pgDataSource: DataSource,
    private readonly sysUserSharedService: SysUserSharedService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly userIdentityRepoService: SysUserIdentityRepositoryService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
    private readonly sysUserOAuthRepoService: SysUserOAuthRepositoryService,
    private readonly welcomeService: SharedWelcomeService,
    private readonly authSharedService: AuthSharedService,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
  ) {}

  /**
   * @description resolve local user for a verified Google identity
   * @param googleUserId Google `sub` —— 稳定且不可变，作为 providerId（不要用 email）
   * @param email Google `email`（调用方已校验 `email_verified === true`）
   */
  async validateGoogle(
    googleUserId: string,
    email: string,
    language: LocaleType,
    deviceId: string,
    avatar?: string,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    return withWalnutRlsTransaction(
      this.pgDataSource,
      WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
      async (manager) => {
        // Step 1: 已绑定的 Google 账号 → 直接复用
        const existingBinding = await this.sysUserOAuthRepoService.findByProviderAndProviderId(
          GOOGLE_PROVIDER,
          googleUserId,
          manager,
        )

        if (existingBinding) {
          const user = await this.sysUserRepoService.findUserByUserId(
            existingBinding.userId,
            manager,
          )
          if (!user) {
            this.logger.error(
              `Google OAuth binding exists but user not found: ${existingBinding.userId}`,
            )
            throw new WalnutAdminExceptionSignupBanned()
          }
          return this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
            user,
            deviceId,
            manager,
          )
        }

        // Step 2: 未绑定 —— 同邮箱复用（Google 已证明邮箱所有权）复用的前提是这条邮箱身份**已验证且启用**。未验证的本地
        // 邮箱行只证明「有人填过这个地址」，不能作为「Google 已证明所有权」的等价物；
        // 停用行更不能被 OAuth 登录复活。两种情况都拒绝（同邮箱不能建第二行 identity）。
        const emailIdentity = await this.userIdentityRepoService.findByValueHash(
          WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
          WalnutAdminConstSysUserIdentityPurpose.LOGIN,
          this.userIdentitySharedService.generateValueHash(email),
          manager,
        )

        if (emailIdentity) {
          if (emailIdentity.verified !== true || emailIdentity.status !== true) {
            this.logger.warn(
              `Google email reuse rejected: identity not verified/enabled ` +
                `(userId=${emailIdentity.userId}, verified=${String(emailIdentity.verified)}, status=${String(emailIdentity.status)})`,
            )
            throw new WalnutAdminExceptionSignupBanned()
          }

          const user = await this.sysUserRepoService.findUserByUserId(emailIdentity.userId, manager)
          if (!user) {
            this.logger.error(
              `Google email identity exists but user not found: ${emailIdentity.userId}`,
            )
            throw new WalnutAdminExceptionSignupBanned()
          }

          await this.sysUserOAuthRepoService.bindOAuthForUser(
            user.id,
            GOOGLE_PROVIDER,
            googleUserId,
            manager,
          )

          return this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
            user,
            deviceId,
            manager,
          )
        }

        // Step 3: 新账号 —— 注册开关在**建号之前**判定
        const googleConfig = await this.cacheAppSettingsService.getAuthOAuthGoogleConfig()

        if (!toSettingBoolean(googleConfig.newUserSignup)) {
          throw new WalnutAdminExceptionSignupBanned()
        }

        return this.createNewUserWithGoogle(
          googleUserId,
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
   * @description create a local user with a verified email identity + Google binding
   */
  private async createNewUserWithGoogle(
    googleUserId: string,
    email: string,
    avatar: string | undefined,
    language: LocaleType,
    deviceId: string,
    em: EntityManager,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    const result =
      await this.sysUserSharedService.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
        { avatar: avatar ?? null },
        deviceId,
        em,
      )

    // Google 已校验 email_verified ⇒ 直接把邮箱身份落为 verified（OTP 登录还要再验一次）
    const identityValue = this.userIdentitySharedService.prepareIdentityValue(
      WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
      email,
    )

    await this.userIdentityRepoService.createIdentity(
      {
        userId: result.userId,
        type: WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
        purpose: WalnutAdminConstSysUserIdentityPurpose.LOGIN,
        ...identityValue,
        verified: true,
        verifiedAt: new Date(),
        metadata: {},
      },
      em,
    )

    await this.sysUserOAuthRepoService.bindOAuthForUser(
      result.userId,
      GOOGLE_PROVIDER,
      googleUserId,
      em,
    )

    fireAndForget(
      this.welcomeService.sendWelcomeByType('email', email, language),
      this.logger,
      'welcome message after oauth signup (google)',
    )

    return result
  }

  // 签名适配：refresh 写腿迁 PG —— dbSession → em
  async authWithGoogleFedCM(
    payload: IWalnutAdminAccessTokenPayload,
    deviceId: string,
    em?: EntityManager,
    clientContext?: IWalnutAdminClientContext,
  ) {
    // generate tokens
    return this.authSharedService.generateAuthTokens(
      payload,
      deviceId,
      em,
      undefined,
      clientContext,
    )
  }
}
