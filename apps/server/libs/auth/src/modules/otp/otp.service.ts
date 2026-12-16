import type { IWalnutAdminClientType, IWalnutAdminRealm, LocaleType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IWalnutAdminClientContext } from '../client/client-context'
import type { IOtpType } from './const/otp.const'
import { Injectable, Logger } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import {
  WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
  WalnutPGConnectionName,
  withWalnutRlsTransaction,
} from '@walnut-server/db'
import { WalnutAdminExceptionDatabaseError } from '@walnut-server/exceptions/app/database'
import {
  WalnutAdminExceptionSignupBanned,
  WalnutAdminExceptionUserBannedToSignin,
} from '@walnut-server/exceptions/business/auth'
import {
  isLoginIdentityUsable,
  SysUserIdentitySharedService,
  SysUserRepositoryService,
  SysUserSharedService,
} from '@walnut-server/identity'
import { fireAndForget } from '@walnut-server/utils/fire-and-forget'
import {
  DefaultClientType,
  DefaultRealm,
  getClientProfile,
  LoginChannel,
  Realm,
} from '@walnut/contract'
import { DataSource } from 'typeorm'
import { AuthPolicyService } from '../admission/auth-policy.service'
import { AuthSharedService } from '../shared/shared.service'
import { SharedWelcomeService } from '../shared/welcome/welcome.service'
import { OtpIdentityTypeMap } from './const/otp.const'
import { OtpSettingService } from './otp.setting.service'
import { OtpAbuseService } from './shared/otp-abuse.service'
import { OtpSharedService } from './shared/otp.shared.service'

/**
 * 自动注册分支遇到「identity 已被并发写入」时的内部信号：抛出即回滚整个事务
 * （不留下刚建的孤儿 user），由 `validateIdentity` 在新事务里重试一次。
 * 不是对外错误码。
 */
class OtpIdentityRaceError extends Error {
  constructor() {
    super('otp identity insert raced with a concurrent writer')
    this.name = 'OtpIdentityRaceError'
  }
}

/** PG 唯一冲突（23505）判定：驱动/版本差异下仍可能从 `save` 包装里冒出来 */
function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }

  const code = (error as { code?: unknown }).code
  return code === '23505'
}

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name)

  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly pgDataSource: DataSource,
    private readonly sysUserSharedService: SysUserSharedService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
    private readonly welcomeService: SharedWelcomeService,
    private readonly settingService: OtpSettingService,
    private readonly authSharedService: AuthSharedService,
    private readonly otpSharedService: OtpSharedService,
    // 登录身份解析点：用户行 realm × 入口 realm（40137 owner）
    private readonly authPolicyService: AuthPolicyService,
    // OTP 防滥用 / 成本控制（冷却 / 多维限流 / 日预算）
    private readonly otpAbuseService: OtpAbuseService,
  ) {}

  /** 标识规范化（server adapter）：非法 → 40099，永不返回空串 / 原串 */
  normalizeIdentifier(type: IOtpType, identifier: string): string {
    return this.userIdentitySharedService.normalizeLoginValue(OtpIdentityTypeMap[type], identifier)
  }

  /**
   * 自动注册目标域（BE-02）：`clientType` 自报不可信，不能直接切高权限域。
   * 原生载体新账号恒为 app；admin 载体须显式 `adminSignup` 且端策略允许。
   */
  private resolveRegistrationRealm(clientType: IWalnutAdminClientType): IWalnutAdminRealm {
    const profile = getClientProfile(clientType)
    return profile.registrationRealm === Realm.APP ? Realm.APP : Realm.ADMIN
  }

  /** 入口策略是否允许该端承载 admin 登录（用于 admin realm 自动注册前的策略闸） */
  private async isAdminSignupPolicyAllowed(clientType: IWalnutAdminClientType) {
    // 走单 realm 入口策略闸：载体允许 admin 域 + admin 端策略启用（读失败 fail-closed），
    // 不再伪造一份 evaluateEntry 的端点 metadata。
    const decision = await this.authPolicyService.evaluateRealmEntry({
      realm: Realm.ADMIN,
      clientType,
    })

    return decision.allow
  }

  /** 发送端 / 验证端共用的「是否允许新账号自动注册」判据 */
  private async isRegistrationAllowed(
    type: IOtpType,
    clientType: IWalnutAdminClientType,
  ): Promise<boolean> {
    if (!(await this.settingService.getNewUserSignup(type))) {
      return false
    }

    if (this.resolveRegistrationRealm(clientType) !== Realm.ADMIN) {
      return true
    }

    if (!(await this.settingService.getAdminSignupEnabled(type))) {
      return false
    }

    return this.isAdminSignupPolicyAllowed(clientType)
  }

  /**
   * 登录身份解析（guard 阶段，自管 system 事务）：realm 判定 / 自动注册 / 并发收口。
   * 同一标识首登取 advisory xact lock 串行化；identity 用 `ON CONFLICT DO NOTHING`，
   * 自动注册分支 0 行 = 并发抢先 → 回滚（不留孤儿 user）后新事务重试一次。
   * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §3.3
   */
  async validateIdentity(
    type: IOtpType,
    identifier: string,
    language: LocaleType,
    deviceId: string,
    clientType?: IWalnutAdminClientType,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    const normalized = this.normalizeIdentifier(type, identifier)

    for (let attempt = 0; ; attempt++) {
      try {
        return await this.validateIdentityInTransaction(
          type,
          normalized,
          language,
          deviceId,
          clientType,
        )
      } catch (error) {
        // 只重试一次：并发首登的输家重试时 identity 已提交，走「已有用户」分支。
        const retryable = error instanceof OtpIdentityRaceError || isUniqueViolation(error)

        if (retryable && attempt === 0) {
          this.logger.warn(
            `[OtpIdentity] concurrent first-login detected (type=${type}), retrying once in a new transaction`,
          )
          continue
        }

        throw error
      }
    }
  }

  private async validateIdentityInTransaction(
    type: IOtpType,
    normalized: string,
    language: LocaleType,
    deviceId: string,
    clientType?: IWalnutAdminClientType,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    return withWalnutRlsTransaction(
      this.pgDataSource,
      WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS,
      async (manager) => {
        const identityType = OtpIdentityTypeMap[type]
        // K7a：已有账号的 realm 权威是 user.realm；新账号的注册域来自服务端
        // profile + 显式 adminSignup 开关（不能由自报 clientType 直接切到 admin）。
        const carrierClientType = clientType ?? DefaultClientType
        const registrationRealm = this.resolveRegistrationRealm(carrierClientType)
        const { canonicalHash } = this.userIdentitySharedService.generateLoginValueHashes(
          identityType,
          normalized,
        )

        // 同一 canonical 标识的首登串行化：并发首登只有一个事务能创建 user + identity，
        // 另一个在拿到锁后命中已提交的 identity（不再依赖 23505 回滚）。
        await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          canonicalHash,
        ])

        // canonical → 过渡期 alias → 存量原文兼容（admin 老行的大小写 / +86 / 空格）
        const found = await this.userIdentitySharedService.findLoginIdentity(
          identityType,
          normalized,
          manager,
        )

        if (found !== null) {
          // BE-06：`status=true` 是所有登录通道的统一硬条件；OTP 通道由验证码本身
          // 再次证明标识控制权（成功登录后 verifyIdentity 回写 verified=true），
          // 因此允许 verified=false 的存量 identity 在此通道完成首次验证。
          if (!isLoginIdentityUsable(found.identity, { requireVerified: false })) {
            this.logger.warn(
              `OTP login blocked: identity disabled (type=${identityType}, identityId=${found.identity.id})`,
            )
            throw new WalnutAdminExceptionUserBannedToSignin()
          }

          const user = await this.sysUserRepoService.findUserByUserId(
            found.identity.userId,
            manager,
          )

          if (!user) {
            // 数据完整性：identity 存在但 user 缺失 —— 50001（不是 40108，不要误导客户端重试注册）
            this.logger.error(
              `OTP identity exists but user not found: type=${identityType}, identityId=${found.identity.id}`,
            )
            throw new WalnutAdminExceptionDatabaseError()
          }

          // 身份解析点主判定（自动注册之前）：载体允许该账号域 且 OTP 通道服务该域
          // → 否则 40137。无条件执行；generateAuthTokens 里的 40121 只是纵深。
          this.authPolicyService.assertLoginEntryRealm({
            userRealm: user.realm ?? DefaultRealm,
            clientType: carrierClientType,
            channel: LoginChannel.OTP,
            userId: user.id,
          })

          return this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
            user,
            deviceId,
            manager,
            clientType,
          )
        }

        // New user：先确认允许自动注册，再落 user + identity（同一事务）。
        // 发送端 / 验证端共用 isRegistrationAllowed：app 域看 `newUserSignup`；
        // admin 域须显式 `adminSignup` 且端策略允许（BE-02 防自报端切域）。
        if (!(await this.isRegistrationAllowed(type, carrierClientType))) {
          throw new WalnutAdminExceptionSignupBanned()
        }

        // Admin signup for new user (sensitive fields stored in user_identity, not user table)
        // 显式传 realm，避免依赖 user.shared 再按自报 clientType 二次推导。
        const result =
          await this.sysUserSharedService.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
            { realm: registrationRealm },
            deviceId,
            manager,
            clientType,
          )

        // 自动注册后同样校验：新账号按载体注册域建号，载体 / 通道都必须允许它。
        this.authPolicyService.assertLoginEntryRealm({
          userRealm: result.realm ?? registrationRealm,
          clientType: carrierClientType,
          channel: LoginChannel.OTP,
          userId: result.userId,
        })

        // Create identity in user_identity table —— ON CONFLICT DO NOTHING；0 行说明并发
        // 抢先，回滚整个事务（含刚建的 user）后由外层重试（不留孤儿账号）。
        const inserted = await this.userIdentitySharedService.createLoginIdentityIfAbsent(
          result.userId,
          identityType,
          normalized,
          registrationRealm === Realm.APP
            ? { source: 'app-otp', channel: type === 'sms' ? 'sms' : 'email' }
            : undefined,
          manager,
        )

        if (!inserted) {
          throw new OtpIdentityRaceError()
        }

        // Send welcome message
        fireAndForget(
          this.welcomeService.sendWelcomeByType(type, normalized, language),
          this.logger,
          'welcome message after otp signup',
        )

        return result
      },
      { logger: this.logger },
    )
  }

  /**
   * 发送前注册校验：未知标识且不允许注册 → 静默 true 不发码（防枚举）；限流全 realm
   * 统一生效（静默 no-op 也计入，BE-02）；真正发码前扣日预算。
   * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §7
   */
  async sendVerifyCode(
    type: IOtpType,
    identifier: string,
    language: LocaleType,
    context?: {
      clientContext?: IWalnutAdminClientContext
      ip?: string
      deviceId?: string
    },
  ) {
    const normalized = this.normalizeIdentifier(type, identifier)
    const carrierClientType = context?.clientContext?.clientType ?? DefaultClientType
    // 仅用于限流输入元数据 / 审计，不再作为「是否限流」的门控。
    const realm = this.resolveRegistrationRealm(carrierClientType)

    await this.otpAbuseService.assertSendAllowed({
      type,
      canonicalIdentifier: normalized,
      realm,
      ip: context?.ip,
      deviceId: context?.deviceId,
    })

    const identity = await this.userIdentitySharedService.findLoginIdentity(
      OtpIdentityTypeMap[type],
      normalized,
    )

    if (identity !== null) {
      // 被禁用的 identity 不发码（静默 no-op；响应形状不变）
      if (!isLoginIdentityUsable(identity.identity, { requireVerified: false })) {
        this.logger.warn(`OTP send skipped: identifier identity is disabled (type: ${type})`)
        return true
      }
    } else if (!(await this.isRegistrationAllowed(type, carrierClientType))) {
      this.logger.warn(
        `OTP send skipped: identifier is not registered and signup is not allowed in this carrier (type: ${type})`,
      )
      return true
    }

    // 只在真正发码时消耗预算（静默 no-op 不产生通道成本）
    await this.otpAbuseService.consumeDailyBudget(type)

    return this.otpSharedService.sendVerifyCode(type, normalized, language)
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

  /** BE-18：登录事务后续写腿失败（如 verifyIdentity）时的 Redis 会话补偿删除 */
  async compensateIssuedSession(userId: string, deviceId: string, sessionId: string) {
    await this.authSharedService.compensateIssuedSession(userId, deviceId, sessionId)
  }
}
