import type { IWalnutAdminClientType, LocaleType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IOtpType } from './const/otp.const'

import type { IWalnutAdminClientContext } from '../client/client-context'
import { Injectable, Logger } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import {
  WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
  WalnutPGConnectionName,
  withWalnutRlsTransaction,
} from '@walnut-server/db'
import { WalnutAdminExceptionSignupBanned } from '@walnut-server/exceptions/business/auth'
import {
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserRepositoryService,
  SysUserSharedService,
  WalnutAdminConstSysUserIdentityPurpose,
} from '@walnut-server/identity'
import { fireAndForget } from '@walnut-server/utils/fire-and-forget'
import { DefaultClientType, DefaultRealm, getRealmByClientType } from '@walnut/contract'
import { DataSource } from 'typeorm'
import { AuthPolicyService } from '../admission/auth-policy.service'
import { AuthSharedService } from '../shared/shared.service'
import { SharedWelcomeService } from '../shared/welcome/welcome.service'
import { OtpIdentityTypeMap } from './const/otp.const'
import { OtpSettingService } from './otp.setting.service'
import { OtpSharedService } from './shared/otp.shared.service'

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name)

  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly pgDataSource: DataSource,
    private readonly sysUserSharedService: SysUserSharedService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly userIdentityRepoService: SysUserIdentityRepositoryService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
    private readonly welcomeService: SharedWelcomeService,
    private readonly settingService: OtpSettingService,
    private readonly authSharedService: AuthSharedService,
    private readonly otpSharedService: OtpSharedService,
    // 登录身份解析点：用户行 realm × 入口 realm（B2 前 40121，40137 落地后换码）
    private readonly authPolicyService: AuthPolicyService,
  ) {}

  /**
   * Validate user identity (email or phone) with transaction Creates new user if not exists and auto-signup is enabled
   * 签名适配：user/identity 两条数据腿全部迁 PG。本流程从 passport strategy （guard 阶段）发起，早于拦截器事务 —— `request.txContext` 尚不存在，故沿用
   * Mongo 版「自管事务」的形态换成 PG QueryRunner（签名不变，strategy 零改动）；refresh 写腿在 authWithOtp 的 generateAuthTokens（ctx.em，PG）。
   * 事务生命周期交给 `withWalnutRlsTransaction`：guard 阶段没有拦截器兜底，connect / startTransaction / RLS 设置（数据权限三期：登录链无请求用户，必须显式 system，否则 sys_user 的 fail-closed 策略会拒绝写入）任一失败都必须回滚并释放连接。
   */
  async validateIdentity(
    type: IOtpType,
    identifier: string,
    language: LocaleType,
    deviceId: string,
    clientType?: IWalnutAdminClientType,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    return withWalnutRlsTransaction(
      this.pgDataSource,
      WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
      async (manager) => {
        // Generate hash for lookup
        const valueHash = this.userIdentitySharedService.generateValueHash(identifier)
        const identityType = OtpIdentityTypeMap[type]
        const entryRealm = getRealmByClientType(clientType ?? DefaultClientType)

        // Check if identity exists in user_identity table
        const identity = await this.userIdentityRepoService.findByValueHash(
          identityType,
          'login',
          valueHash,
          manager,
        )

        // User existed
        if (identity) {
          const user = await this.sysUserRepoService.findUserByUserId(identity.userId, manager)
          if (!user) {
            this.logger.error(`${type} identity exists but user not found: ${identity.userId}`)
            throw new WalnutAdminExceptionSignupBanned()
          }

          // 身份解析点（自动注册之前）：用户行 realm 必须与入口 realm 一致；
          // 40121 owner 在这里（generateAuthTokens 的同名断言只是纵深）。
          this.authPolicyService.assertLoginIdentity({
            userRealm: user.realm ?? DefaultRealm,
            entryRealm,
            userId: user.id,
            clientType,
          })

          return this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
            user,
            deviceId,
            manager,
            clientType,
          )
        }

        // New user：先确认允许自动注册，再落 user + identity（同一事务）
        const allowNewUserSignUp = await this.settingService.getNewUserSignup(type)

        if (!allowNewUserSignUp) {
          throw new WalnutAdminExceptionSignupBanned()
        }

        // Auto signup for new user (sensitive fields stored in user_identity, not user table)
        const result =
          await this.sysUserSharedService.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
            {},
            deviceId,
            manager,
            clientType,
          )

        // 自动注册后同样校验（入口 realm 由声明决定，用户行 realm 由建号选择决定）：
        // 不一致时拒绝，避免在错误入口落出跨域用户。
        this.authPolicyService.assertLoginIdentity({
          userRealm: result.realm ?? DefaultRealm,
          entryRealm,
          userId: result.userId,
          clientType,
        })

        // Create identity in user_identity table
        await this.userIdentitySharedService.createIdentity(
          result.userId,
          identityType,
          'login',
          identifier,
          manager,
        )

        // Send welcome message
        fireAndForget(
          this.welcomeService.sendWelcomeByType(type, identifier, language),
          this.logger,
          'welcome message after otp signup',
        )

        return result
      },
      { logger: this.logger },
    )
  }

  /**
   * Send OTP verification code（发送前补「注册校验」）登录链的发送端点在 是无条件发码：即使 `newUserSignup` 关闭，未知
   * identifier 也会收到一封「登录」验证码，随后在 verify 阶段才 40108 —— 既浪费通道，也把「这个地址能否注册」暴露成一个可观测的服务端行为。现在发送前先查登录身份：- 身份存在（无论账号当前状态）→ 照常发送。状态判断留给 verify 的
   * `checkUserAndRoleStatus`，**不**在发送阶段泄露「账号已停用」；- 身份不存在且 `newUserSignup=false` → **静默返回 true、不发码**。与
   * `AuthPasswordService.sendResetCode` 同口径：响应形状不区分「已发」与「按策略不发送」，避免匿名端点变成账号枚举器。频率限制仍由 controller 的 OtpThrottleGuard 在 handler 之前执行，静默分支不绕过它。
   */
  async sendVerifyCode(type: IOtpType, identifier: string, language: LocaleType) {
    const identity = await this.userIdentityRepoService.findByValueHash(
      OtpIdentityTypeMap[type],
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      this.userIdentitySharedService.generateValueHash(identifier),
    )

    if (identity === null) {
      const allowNewUserSignUp = await this.settingService.getNewUserSignup(type)

      if (!allowNewUserSignUp) {
        this.logger.warn(
          `OTP send skipped: identifier is not registered and newUserSignup is off (type: ${type})`,
        )
        return true
      }
    }

    return this.otpSharedService.sendVerifyCode(type, identifier, language)
  }

  /**
   * Authenticate with OTP and generate tokens（签名适配：refresh 写腿迁 PG —— dbSession → em）
   */
  async authWithOtp(
    identifier: string,
    payload: IWalnutAdminAccessTokenPayload,
    deviceId: string,
    em?: EntityManager,
    clientContext?: IWalnutAdminClientContext,
  ) {
    try {
      return await this.authSharedService.generateAuthTokens(
        payload,
        deviceId,
        em,
        undefined,
        clientContext,
      )
    } finally {
      // Remove verify code（同时清 visitor 与 user 作用域、全部 purpose）
      await this.otpSharedService.removeVerifyCode(identifier, payload.userId)
    }
  }
}
