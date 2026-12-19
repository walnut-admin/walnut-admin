import type { IWalnutAdminClientType, IWalnutAdminRealm, LocaleType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IWalnutAdminClientContext } from '../../client/client-context'
import type { IWalnutAdminOAuthLoginInput, IWalnutAdminOAuthLoginResult } from './oauth-login.types'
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
import { DefaultClientType, DefaultRealm, LoginChannel } from '@walnut/contract'
import { DataSource } from 'typeorm'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { digestLogIdentifier } from '../../shared/log-privacy'
import { AuthSharedService } from '../../shared/shared.service'
import { SharedWelcomeService } from '../../shared/welcome/welcome.service'

/** 统一 OAuth 身份输入（各 provider 把外部 profile 归一成此形状） */
export interface IWalnutOAuthIdentityInput {
  providerUserId: string
  email: string
  userName: string
  avatar: string
  language: LocaleType
  deviceId: string
  clientContext: IWalnutAdminClientContext
}

/**
 * OAuth provider 差异声明（唯一 provider 流程的参数化面）。
 * 账号解析/建号/绑定/令牌签发/补偿/日志/after-commit 欢迎信全部由
 * `OAuthLoginService` 单份实现；这里是各 provider 真正不同的规则：
 * - gitee / github：同邮箱占用直接拒绝；注册开关在邮箱检查之前；登录时补验邮箱身份；
 * - google：同邮箱已验证身份可复用并补绑；注册开关在建号之前；新邮箱身份直接落 verified。
 */
export interface IWalnutOAuthProviderSpec {
  /** `sys_user_oauth.provider` 取值 */
  provider: string
  /** 日志用展示名（GitHub / Gitee / Google） */
  displayName: string
  /** 欢迎信日志标签（github / gitee / google） */
  welcomeLabel: string
  /** 读取 `newUserSignup` 开关（0/1） */
  readNewUserSignup: (settings: AppTechCacheAppSettingsService) => Promise<number>
  /** 同邮箱既有身份是否复用（Google = true；gitee/github = false → 拒绝 emailAlreadyBound） */
  reuseExistingEmailIdentity: boolean
  /** 登录成功后是否将邮箱身份标记 verified（gitee/github = true；Google 已由 IdP 证明） */
  verifyEmailIdentityOnLogin: boolean
  /** 新账号的 `createForAuthUser` profile（realm 恒 admin） */
  buildSignupProfile: (input: IWalnutOAuthIdentityInput) => {
    realm: IWalnutAdminRealm
    userName?: string
    avatar?: string | null
  }
  /** 新邮箱身份直接落 verified（Google）还是走 shared.createIdentity 的默认未验证行 */
  presetVerifiedEmailIdentity: boolean
}

@Injectable()
export class OAuthLoginService {
  private readonly logger = new Logger(OAuthLoginService.name)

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
   * 现代登录入口：账号解析/建号/绑定 + 邮箱身份校验 + 令牌签发在同一自管 system RLS
   * 事务内完成（`afterCommitHooks: true` 让欢迎信等副作用随提交后执行）；失败 PG 回滚并
   * 补偿删除已创建的 Redis 会话。
   */
  async loginWithOAuth(
    spec: IWalnutOAuthProviderSpec,
    input: OAuthInput,
  ): Promise<IWalnutAdminOAuthLoginResult> {
    let issued: { userId: string; sessionId: string } | null = null

    try {
      return await withWalnutRlsTransaction(
        this.pgDataSource,
        WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
        async (manager) => {
          const payload = await this.resolveIdentityInTransaction(spec, input, manager)

          if (spec.verifyEmailIdentityOnLogin) {
            await this.userIdentitySharedService.verifyIdentity(
              payload.userId,
              WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
              'login',
              manager,
            )
          }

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
        { logger: this.logger, afterCommitHooks: true },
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

  /** 令牌签发适配（Google facade 的既有签名 `authWithGoogleFedCM` 委托到此） */
  async generateAuthTokens(
    payload: IWalnutAdminAccessTokenPayload,
    deviceId: string,
    em?: EntityManager,
    clientContext?: IWalnutAdminClientContext,
  ) {
    return this.authSharedService.generateAuthTokens(
      payload,
      deviceId,
      em,
      undefined,
      clientContext,
    )
  }

  /**
   * 兼容入口（非 HTTP 调用方 / 集成用例）：只解析/建号/绑定并返回账号 payload，不签发令牌。
   * 与 `loginWithOAuth` 共用同一解析流程与自管事务/after-commit 语义 —— 只是省掉令牌签发。
   */
  async validateIdentity(
    spec: IWalnutOAuthProviderSpec,
    input: OAuthInput,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    return withWalnutRlsTransaction(
      this.pgDataSource,
      WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
      async (manager) => this.resolveIdentityInTransaction(spec, input, manager),
      { logger: this.logger, afterCommitHooks: true },
    )
  }

  private async resolveIdentityInTransaction(
    spec: IWalnutOAuthProviderSpec,
    input: OAuthInput,
    manager: EntityManager,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    const { providerUserId, email, deviceId } = input
    const clientType = input.clientContext.clientType

    // Step 1: 已绑定 provider 账号 → 复用关联用户（必须仍过入口 realm 策略）
    const existingBinding = await this.sysUserOAuthRepoService.findByProviderAndProviderId(
      spec.provider,
      providerUserId,
      manager,
    )

    if (existingBinding) {
      this.logger.log(
        `${spec.displayName} user ${digestLogIdentifier(providerUserId)} login with existing binding`,
      )

      const user = await this.sysUserRepoService.findUserByUserId(existingBinding.userId, manager)
      if (!user) {
        this.logger.error(`OAuth binding exists but user not found: ${existingBinding.userId}`)
        throw new WalnutAdminExceptionSignupBanned()
      }

      await this.authPolicyService.assertLoginEntryAllowed({
        userRealm: user.realm ?? DefaultRealm,
        clientType,
        channel: LoginChannel.OAUTH,
        userId: user.id,
      })

      return this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(user, deviceId, manager)
    }

    // Step 2: 未绑定。非 Google 渠道先判注册开关（保持既有错误优先级）；
    // Google 先查同邮箱身份（已存在且 verified+status 时允许复用，不受注册关闭影响）。
    if (!spec.reuseExistingEmailIdentity && !(await this.isNewUserSignupAllowed(spec))) {
      throw new WalnutAdminExceptionSignupBanned()
    }

    const emailIdentity = await this.userIdentityRepoService.findByValueHash(
      WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      this.userIdentitySharedService.generateValueHash(email),
      manager,
    )

    if (emailIdentity) {
      if (spec.reuseExistingEmailIdentity) {
        return this.reuseExistingEmailIdentity(spec, input, emailIdentity, manager)
      }

      // 非 Google 渠道：同邮箱已被占用，拒绝（提示具体错误以避免用户困惑）
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.emailAlreadyBound',
      })
    }

    if (spec.reuseExistingEmailIdentity && !(await this.isNewUserSignupAllowed(spec))) {
      throw new WalnutAdminExceptionSignupBanned()
    }

    return this.createNewUserWithOAuth(spec, input, manager)
  }

  private async isNewUserSignupAllowed(spec: IWalnutOAuthProviderSpec): Promise<boolean> {
    const newUserSignup = await spec.readNewUserSignup(this.cacheAppSettingsService)
    return toSettingBoolean(newUserSignup)
  }

  /** Google 特有：同邮箱身份复用并补 OAuth 绑定（必须 verified + status 且过 realm 判定） */
  private async reuseExistingEmailIdentity(
    spec: IWalnutOAuthProviderSpec,
    input: OAuthInput,
    emailIdentity: { userId: string; verified?: boolean; status?: boolean },
    manager: EntityManager,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    const user = await this.sysUserRepoService.findUserByUserId(emailIdentity.userId, manager)
    if (!user) {
      this.logger.error(
        `${spec.displayName} email identity exists but user not found: ${emailIdentity.userId}`,
      )
      throw new WalnutAdminExceptionSignupBanned()
    }

    // realm 必须在补绑 / 邮箱复用之前判定：跨域账号的邮箱即使 verified 也不能借 OAuth 补绑
    await this.authPolicyService.assertLoginEntryAllowed({
      userRealm: user.realm ?? DefaultRealm,
      clientType: input.clientContext.clientType,
      channel: LoginChannel.OAUTH,
      userId: user.id,
    })

    if (emailIdentity.verified !== true || emailIdentity.status !== true) {
      this.logger.warn(
        `${spec.displayName} email reuse rejected: identity not verified/enabled ` +
          `(userId=${emailIdentity.userId}, verified=${String(emailIdentity.verified)}, status=${String(emailIdentity.status)})`,
      )
      throw new WalnutAdminExceptionSignupBanned()
    }

    await this.sysUserOAuthRepoService.bindOAuthForUser(
      user.id,
      spec.provider,
      input.providerUserId,
      manager,
    )

    return this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
      user,
      input.deviceId,
      manager,
    )
  }

  private async createNewUserWithOAuth(
    spec: IWalnutOAuthProviderSpec,
    input: OAuthInput,
    em: EntityManager,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    const { providerUserId, email, language, deviceId } = input

    this.logger.log(`Creating new user from ${spec.displayName}: ${digestLogIdentifier(email)}`)

    const result =
      await this.sysUserSharedService.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
        spec.buildSignupProfile(input),
        deviceId,
        em,
      )

    // 新账号同样过入口 realm 判定（失败随事务回滚，不留下孤儿账号 / identity / 绑定）
    await this.authPolicyService.assertLoginEntryAllowed({
      userRealm: result.realm ?? DefaultRealm,
      clientType: input.clientContext.clientType,
      channel: LoginChannel.OAUTH,
      userId: result.userId,
    })

    await this.createEmailIdentity(spec, result.userId, email, em)
    await this.sysUserOAuthRepoService.bindOAuthForUser(
      result.userId,
      spec.provider,
      providerUserId,
      em,
    )

    // 欢迎信只在登录事务提交后投递
    await runAfterCommit(async () => {
      fireAndForget(
        this.welcomeService.sendWelcomeByType('email', email, language),
        this.logger,
        `welcome message after oauth signup (${spec.welcomeLabel})`,
      )
    })

    return result
  }

  private async createEmailIdentity(
    spec: IWalnutOAuthProviderSpec,
    userId: string,
    email: string,
    em: EntityManager,
  ): Promise<void> {
    if (!spec.presetVerifiedEmailIdentity) {
      await this.userIdentitySharedService.createIdentity(
        userId,
        WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
        WalnutAdminConstSysUserIdentityPurpose.LOGIN,
        email,
        em,
      )
      return
    }

    // Google 已校验 email_verified ⇒ 身份直接落 verified（OTP 登录还要再验一次）
    const identityValue = this.userIdentitySharedService.prepareIdentityValue(
      WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
      email,
    )

    await this.userIdentityRepoService.createIdentity(
      {
        userId,
        type: WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS,
        purpose: WalnutAdminConstSysUserIdentityPurpose.LOGIN,
        ...identityValue,
        verified: true,
        verifiedAt: new Date(),
        metadata: {},
      },
      em,
    )
  }
}

/** 流程入参：gitee/github 的登录入参已具备全部字段；Google 在 facade 侧映射 */
export type OAuthInput = Pick<
  IWalnutAdminOAuthLoginInput,
  'providerUserId' | 'email' | 'userName' | 'avatar' | 'language' | 'deviceId' | 'clientContext'
>

/** Google facade 映射出来的默认 clientContext（无 state 绑定时的浏览器/声明兜底） */
export function createOAuthClientContext(
  clientType: IWalnutAdminClientType = DefaultClientType,
): IWalnutAdminClientContext {
  return { clientType, isBrowser: true, declared: false }
}

export type { IWalnutAdminOAuthLoginInput, IWalnutAdminOAuthLoginResult }
