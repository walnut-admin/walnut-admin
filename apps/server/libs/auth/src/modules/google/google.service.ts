import type { IWalnutAdminClientType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IWalnutAdminClientContext } from '../client/client-context'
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
import { AuthPolicyService } from '../admission/auth-policy.service'
import { runWithAfterCommitHooks } from '../oauth/shared/oauth-login-transaction'
import { AuthSharedService } from '../shared/shared.service'
import { SharedWelcomeService } from '../shared/welcome/welcome.service'

/** `sys_user_oauth.provider` 的 Google 取值（DB CHECK 的静态值集，契约侧同名常量） */
const GOOGLE_PROVIDER = 'google-one-tap'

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
  sessionId: string
  /** 解析后的账号 payload：controller 回填 `req.user` 供 AuthLog 审计记录 userId / userName / realm */
  accessPayload: IWalnutAdminAccessTokenPayload
}

/**
 * Google FedCM 登录：与 gitee/github 对齐，唯一有意差异是「同邮箱复用」。
 * 1. `(provider=google-one-tap, provider_id=sub)` 已绑定 → 直接复用该用户；
 * 2. 未绑定但邮箱身份存在 → 复用并补绑定。Google 已校验 `email_verified === true`，
 * 邮箱所有权成立；
 * 3. 都没有 → 按 `app.auth.google.newUserSignup` 决定是否建号，建号时写
 * `user_identity` + `sys_user_oauth` 绑定并发欢迎邮件；
 * 4. 账号解析/绑定与令牌签发在同一事务内（`loginWithGoogle` 显式 system RLS 事务，
 * 失败整体回滚并补偿删除 Redis 会话；guard 阶段 strategy 只做 id_token 验签）。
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
    private readonly authPolicyService: AuthPolicyService,
  ) {}

  /**
   * HTTP 登录入口：解析/建号/绑定 + 令牌签发在同一请求事务内完成；失败回滚全部 PG 写腿，
   * 并补偿删除 generateAuthTokens 已创建的 Redis 会话（覆盖事务提交失败等签发后错误）。
   */
  async loginWithGoogle(
    input: IWalnutAdminGoogleLoginInput,
  ): Promise<IWalnutAdminGoogleLoginResult> {
    let issued: { userId: string; sessionId: string } | null = null

    try {
      return await runWithAfterCommitHooks(
        async () =>
          withWalnutRlsTransaction(
            this.pgDataSource,
            WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
            async (manager) => {
              const payload = await this.resolveGoogleUserInTransaction(
                input.googleUserId,
                input.email,
                input.language,
                input.deviceId,
                input.picture,
                input.clientContext.clientType,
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
   * @description resolve local user for a verified Google identity
   * 保留独立解析入口（非 HTTP 调用方 / 集成用例）；HTTP 登录走 `loginWithGoogle`。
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
    return runWithAfterCommitHooks(
      async () =>
        withWalnutRlsTransaction(
          this.pgDataSource,
          WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
          async (manager) =>
            this.resolveGoogleUserInTransaction(
              googleUserId,
              email,
              language,
              deviceId,
              avatar,
              clientType,
              manager,
            ),
          { logger: this.logger },
        ),
      this.logger,
    )
  }

  private async resolveGoogleUserInTransaction(
    googleUserId: string,
    email: string,
    language: LocaleType,
    deviceId: string,
    avatar: string | undefined,
    clientType: IWalnutAdminClientType,
    manager: EntityManager,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    // Step 1: 已绑定的 Google 账号 → 直接复用
    const existingBinding = await this.sysUserOAuthRepoService.findByProviderAndProviderId(
      GOOGLE_PROVIDER,
      googleUserId,
      manager,
    )

    if (existingBinding) {
      const user = await this.sysUserRepoService.findUserByUserId(existingBinding.userId, manager)
      if (!user) {
        this.logger.error(
          `Google OAuth binding exists but user not found: ${existingBinding.userId}`,
        )
        throw new WalnutAdminExceptionSignupBanned()
      }

      // realm 主判定先于任何会话 / 绑定动作；OAuth 通道只服务 admin 账号域。
      await this.authPolicyService.assertLoginEntryAllowed({
        userRealm: user.realm ?? DefaultRealm,
        clientType,
        channel: LoginChannel.OAUTH,
        userId: user.id,
      })

      return this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(user, deviceId, manager)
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
      const user = await this.sysUserRepoService.findUserByUserId(emailIdentity.userId, manager)
      if (!user) {
        this.logger.error(
          `Google email identity exists but user not found: ${emailIdentity.userId}`,
        )
        throw new WalnutAdminExceptionSignupBanned()
      }

      // realm 必须在补绑 / 邮箱复用之前判定：app 账号的邮箱即使 verified，也不能被
      // Google 登录补写 oauth 绑定后才在签发层被 40137 拒绝（拒绝时零副作用）。
      await this.authPolicyService.assertLoginEntryAllowed({
        userRealm: user.realm ?? DefaultRealm,
        clientType,
        channel: LoginChannel.OAUTH,
        userId: user.id,
      })

      if (emailIdentity.verified !== true || emailIdentity.status !== true) {
        this.logger.warn(
          `Google email reuse rejected: identity not verified/enabled ` +
            `(userId=${emailIdentity.userId}, verified=${String(emailIdentity.verified)}, status=${String(emailIdentity.status)})`,
        )
        throw new WalnutAdminExceptionSignupBanned()
      }

      await this.sysUserOAuthRepoService.bindOAuthForUser(
        user.id,
        GOOGLE_PROVIDER,
        googleUserId,
        manager,
      )

      return this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(user, deviceId, manager)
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
      clientType,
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
    clientType: IWalnutAdminClientType = DefaultClientType,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    const result =
      await this.sysUserSharedService.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
        { realm: Realm.ADMIN, avatar: avatar ?? null },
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

    await runAfterCommit(async () => {
      fireAndForget(
        this.welcomeService.sendWelcomeByType('email', email, language),
        this.logger,
        'welcome message after oauth signup (google)',
      )
    })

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
