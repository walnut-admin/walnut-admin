import type { IWalnutAdminClientType, LocaleType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IOtpType } from '../otp/const/otp.const'
import { Injectable, Logger } from '@nestjs/common'
import {
  AppTechCacheAppSettingsService,
  AppTechCacheAuthzService,
  AppTechCacheService,
} from '@walnut-server/cache'
import { WalnutAdminConstRevokeRTType } from '@walnut-server/const/app/setting'
import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import {
  isLoginIdentityUsable,
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserRepositoryService,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut-server/identity'
import { DefaultRealm, LoginChannel } from '@walnut/contract'
import { AuthPolicyService } from '../admission/auth-policy.service'
import { OtpIdentityTypeMap } from '../otp/const/otp.const'
import { AUTH_REAUTH_OPERATION, AuthPasswordService } from '../password/auth-password.service'
import { AuthRefreshRepositoryService } from '../refresh/repo/refresh.repo.service'
import { digestLogIdentifier } from '../shared/log-privacy'
import {
  APP_PASSWORD_FAILURE_KEY_PREFIX,
  APP_PASSWORD_FAILURE_LIMIT,
  APP_PASSWORD_FAILURE_WINDOW_SECONDS,
  APP_PASSWORD_IDENTITY_FORMAT,
  digestAppPasswordFailureIdentifier,
} from './app-password.const'
import {
  assertAppPasswordPolicy,
  fakeVerifyAppPassword,
  hashAppPassword,
  verifyAppPassword,
} from './app-password.hash'

const PASSWORD = WalnutAdminConstSysUserIdentityType.PASSWORD
const LOGIN = WalnutAdminConstSysUserIdentityPurpose.LOGIN

/** 登录校验入参（strategy 层解析出规范化标识后传入） */
export interface IAppPasswordLoginInput {
  type: IOtpType
  /** 已规范化（canonical）的手机号 / 邮箱 */
  identifier: string
  password: string
  deviceId: string
  ip: string
  clientType: IWalnutAdminClientType
}

interface IFailureScope {
  identifier: string
  deviceId: string
  ip: string
}

/**
 * app realm 账号密码（B4，无 WASM）。与 admin OPAQUE 完全隔离：
 * password identity 用 `metadata.format='app-password-v1'` 标记；读现有行格式不匹配
 * （OPAQUE registration record）一律 40103，绝不覆盖。
 * 读取路径按计划 §9.3：先用手机/邮箱 canonical（+ alias）找到 user，再按
 * `(userId, 'password', 'login')` 走 `getValueByUserIdTypeAndPurpose` 的 addSelect
 * 通道 —— `findByUserIdTypeAndPurpose` 拿不到密文。
 * 失败限流在 KDF 之前：标识 + IP / 设备 / 标识全局三档，10 次 / 15 分钟锁 15 分钟，成功清零。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §4.4 / §9
 */
@Injectable()
export class AppPasswordService {
  private readonly logger = new Logger(AppPasswordService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    private readonly appSettingsService: AppTechCacheAppSettingsService,
    private readonly userRepo: SysUserRepositoryService,
    private readonly userIdentityRepo: SysUserIdentityRepositoryService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
    private readonly authPolicyService: AuthPolicyService,
    private readonly authPasswordService: AuthPasswordService,
    private readonly authRefreshRepo: AuthRefreshRepositoryService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
  ) {}

  async isAuthEnabled(): Promise<boolean> {
    const config = await this.appSettingsService.getAuthPasswordConfig()
    return +config.authEnable === 1
  }

  /** 标识规范化（与 OTP / admin 同一 adapter）：非法 → 40099 */
  normalizeIdentifier(type: IOtpType, identifier: string): string {
    return this.userIdentitySharedService.normalizeLoginValue(OtpIdentityTypeMap[type], identifier)
  }

  // ─── 失败限流（标识 + IP / 设备 / 标识全局）─────────────────────────────────

  private failureKeys(scope: IFailureScope) {
    const identifierDigest = digestAppPasswordFailureIdentifier(scope.identifier)
    const base = `${APP_PASSWORD_FAILURE_KEY_PREFIX}:${identifierDigest}`

    return {
      identifierIp: `${base}:ip:${scope.ip}`,
      identifier: base,
      // 空 deviceId 不是一台设备：共用 `DEVICE:` 键会让所有无设备请求互相累计并互相锁定。
      device:
        scope.deviceId === ''
          ? null
          : `${APP_PASSWORD_FAILURE_KEY_PREFIX}:DEVICE:${scope.deviceId}`,
    }
  }

  /** KDF 之前的前置闸：任一维度达到阈值即 42901（不跑 KDF） */
  private async assertNotLocked(scope: IFailureScope): Promise<void> {
    const keys = this.failureKeys(scope)
    const [identifierIpCount, identifierCount] = await Promise.all([
      this.cacheService.getNumber(keys.identifierIp),
      this.cacheService.getNumber(keys.identifier),
    ])
    const deviceCount = keys.device === null ? 0 : await this.cacheService.getNumber(keys.device)

    if (
      identifierIpCount >= APP_PASSWORD_FAILURE_LIMIT ||
      identifierCount >= APP_PASSWORD_FAILURE_LIMIT ||
      deviceCount >= APP_PASSWORD_FAILURE_LIMIT
    ) {
      this.logger.warn(
        `[AppPassword] login locked (ip=${identifierIpCount}, identifier=${identifierCount}, device=${deviceCount}) ` +
          `subject=${digestLogIdentifier(scope.identifier)}`,
      )
      throw new WalnutAdminExceptionTooManyRequestsRateLimited({
        meta: { retryAfterSec: APP_PASSWORD_FAILURE_WINDOW_SECONDS },
      })
    }
  }

  private async recordFailure(scope: IFailureScope): Promise<void> {
    const keys = this.failureKeys(scope)

    await Promise.all([
      this.cacheService.incr(keys.identifierIp, APP_PASSWORD_FAILURE_WINDOW_SECONDS),
      this.cacheService.incr(keys.identifier, APP_PASSWORD_FAILURE_WINDOW_SECONDS),
      ...(keys.device === null
        ? []
        : [this.cacheService.incr(keys.device, APP_PASSWORD_FAILURE_WINDOW_SECONDS)]),
    ])
  }

  private async clearFailures(scope: IFailureScope): Promise<void> {
    const keys = this.failureKeys(scope)

    await Promise.all([
      this.cacheService.del(keys.identifierIp),
      this.cacheService.del(keys.identifier),
      ...(keys.device === null ? [] : [this.cacheService.del(keys.device)]),
    ])
  }

  // ─── 登录 ──────────────────────────────────────────────────────────────────

  /**
   * 校验手机/邮箱 + 口令，返回 `{ userId }`（controller 在事务内重新读 user / 组装 payload）。
   * 任何「账号不存在 / 无 password 行 / 格式不是 app-password-v1 / 口令错」都统一 40103，
   * 且未知标识也跑一次同参数 KDF（假校验），不暴露账号是否存在。
   */
  async validateLogin(input: IAppPasswordLoginInput): Promise<{ userId: string }> {
    const scope: IFailureScope = {
      identifier: input.identifier,
      deviceId: input.deviceId,
      ip: input.ip,
    }

    await this.assertNotLocked(scope)

    const identityType = OtpIdentityTypeMap[input.type]
    const found = await this.userIdentitySharedService.findLoginIdentity(
      identityType,
      input.identifier,
    )

    let user: Awaited<ReturnType<SysUserRepositoryService['findUserByUserId']>> | null = null
    let storedHash: unknown = null

    if (found !== null && isLoginIdentityUsable(found.identity, { requireVerified: true })) {
      user = await this.userRepo.findUserByUserId(found.identity.userId)

      if (user !== null) {
        const passwordRow = await this.userIdentityRepo.findByUserIdTypeAndPurpose(
          user.id,
          PASSWORD,
          LOGIN,
        )

        if (
          passwordRow !== null &&
          isLoginIdentityUsable(passwordRow, { requireVerified: true }) &&
          passwordRow.metadata?.format === APP_PASSWORD_IDENTITY_FORMAT
        ) {
          const encrypted = await this.userIdentityRepo.getValueByUserIdTypeAndPurpose(
            user.id,
            PASSWORD,
            LOGIN,
          )

          if (encrypted !== null && encrypted !== undefined && encrypted !== '') {
            try {
              storedHash = JSON.parse(this.userIdentitySharedService.decryptValue(encrypted))
            } catch (error) {
              // 密文损坏 / 密钥轮换窗口：按凭据不可用处理，不把细节透给客户端
              this.logger.warn(
                `[AppPassword] password row unreadable for userId=${user.id}: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              )
              storedHash = null
            }
          }
        }
      }
    }

    // 未知标识 / 无 password 行：跑一次同参数 KDF 再失败（常数时间兜底）
    if (storedHash === null) {
      await fakeVerifyAppPassword(input.password)
      await this.recordFailure(scope)
      throw new WalnutAdminExceptionInvalidCredential()
    }

    const ok = await verifyAppPassword(storedHash, input.password)

    if (!ok) {
      await this.recordFailure(scope)
      throw new WalnutAdminExceptionInvalidCredential()
    }

    // 口令已验证：身份属于哪个 realm 这时才可以判定（40137 只在持有口令的人面前出现）。
    // K7a：APP_PASSWORD 通道只服务 app，且载体必须允许 app（admin 账号 / admin 载体 → 40137）；
    // 端策略 status / allowed_login_channels 拒绝 → 40122 fail-closed。
    await this.authPolicyService.assertLoginEntryAllowed({
      userRealm: user?.realm ?? DefaultRealm,
      clientType: input.clientType,
      channel: LoginChannel.APP_PASSWORD,
      userId: user?.id,
    })

    if (user === null) {
      // 理论上不可达（storedHash 非空要求 user 非空）；保持 fail-closed
      throw new WalnutAdminExceptionInvalidCredential()
    }

    await this.clearFailures(scope)

    return { userId: user.id }
  }

  // ─── 设置 / 修改（均为「写 password identity + 全端下线 + av INCR」）────────────

  /**
   * 首次设置密码：必须消费 `app-password-set` reauth ticket（OTP 或旧口令证明的产物）。
   * 覆盖保护：现有 password 行不是 app 格式（admin OPAQUE）→ 40103，不写。
   */
  async setPassword(input: {
    userId: string
    deviceId: string
    sessionId: string
    password: string
    reauthToken: string
    em?: EntityManager
  }): Promise<boolean> {
    // 口令策略与 change 同口径：登录标识取**当前 user.userName**（不是 userId），
    // 拒绝「新口令 = 账号名」。
    const user = await this.userRepo.findUserByUserId(input.userId, input.em)

    // user 行在 start/finish 之间被删除：与 changePassword 同口径 —— 先跑一次
    // 同参数 KDF（常数时间），再 40103。必须在消费 ticket **之前**：否则票被烧掉，
    // 且后续 upsert 会因 FK 失败变成 500 / 留下孤儿 identity。
    if (user === null) {
      await fakeVerifyAppPassword(input.password)
      throw new WalnutAdminExceptionInvalidCredential()
    }

    const normalized = assertAppPasswordPolicy(input.password, user.userName ?? input.userId)

    await this.authPasswordService.consumeReauthTicket(
      input.userId,
      input.deviceId,
      input.sessionId,
      AUTH_REAUTH_OPERATION.APP_PASSWORD_SET,
      input.reauthToken,
    )

    const existing = await this.userIdentityRepo.findByUserIdTypeAndPurpose(
      input.userId,
      PASSWORD,
      LOGIN,
      input.em,
    )

    if (existing !== null && existing.metadata?.format !== APP_PASSWORD_IDENTITY_FORMAT) {
      // 不泄露「这是 OPAQUE 行」：与凭据失败同码
      this.logger.warn(
        `[AppPassword] set blocked: existing password identity is not app format (userId=${input.userId})`,
      )
      throw new WalnutAdminExceptionInvalidCredential()
    }

    await this.writePasswordIdentity(input.userId, normalized, input.em)
    await this.revokeAllSessions(input.userId, input.em)

    this.logger.log(`[AppPassword] password set completed, userId=${input.userId}`)
    return true
  }

  /**
   * 修改密码：当前口令证明（与登录同一 KDF）+ 新口令。
   * 当前没有 app 格式 password 行（含 OPAQUE）→ 40103，不触碰 OPAQUE。
   */
  async changePassword(input: {
    userId: string
    deviceId: string
    sessionId: string
    currentPassword: string
    newPassword: string
    ip: string
    em?: EntityManager
  }): Promise<boolean> {
    const user = await this.userRepo.findUserByUserId(input.userId, input.em)

    if (user === null) {
      await fakeVerifyAppPassword(input.currentPassword)
      throw new WalnutAdminExceptionInvalidCredential()
    }

    const identifier = user.userName ?? input.userId
    const scope: IFailureScope = {
      identifier,
      deviceId: input.deviceId,
      ip: input.ip,
    }

    await this.assertNotLocked(scope)

    const existing = await this.userIdentityRepo.findByUserIdTypeAndPurpose(
      input.userId,
      PASSWORD,
      LOGIN,
      input.em,
    )

    let storedHash: unknown = null

    if (existing !== null && existing.metadata?.format === APP_PASSWORD_IDENTITY_FORMAT) {
      const encrypted = await this.userIdentityRepo.getValueByUserIdTypeAndPurpose(
        input.userId,
        PASSWORD,
        LOGIN,
        input.em,
      )

      if (encrypted !== null && encrypted !== undefined && encrypted !== '') {
        try {
          storedHash = JSON.parse(this.userIdentitySharedService.decryptValue(encrypted))
        } catch {
          storedHash = null
        }
      }
    }

    const ok =
      storedHash === null
        ? await fakeVerifyAppPassword(input.currentPassword)
        : await verifyAppPassword(storedHash, input.currentPassword)

    if (!ok) {
      await this.recordFailure(scope)
      throw new WalnutAdminExceptionInvalidCredential()
    }

    // 当前口令正确后才校验新口令：不合规不应把失败计数写脏，也不改写任何行
    const normalized = assertAppPasswordPolicy(input.newPassword, identifier)

    await this.writePasswordIdentity(input.userId, normalized, input.em)
    await this.revokeAllSessions(input.userId, input.em)
    await this.clearFailures(scope)

    this.logger.log(`[AppPassword] password change completed, userId=${input.userId}`)
    return true
  }

  private async writePasswordIdentity(
    userId: string,
    normalizedPassword: string,
    em?: EntityManager,
  ) {
    const payload = await hashAppPassword(normalizedPassword)

    await this.userIdentityRepo.upsertIdentity(
      {
        userId,
        type: PASSWORD,
        purpose: LOGIN,
        value: this.userIdentitySharedService.encryptValue(JSON.stringify(payload)),
        // 只用于满足 NOT NULL，不参与查找；快哈希口令会削弱 KDF
        valueHash: this.userIdentitySharedService.generateValueHash(`app-password:${userId}`),
        maskedValue: '********',
        verified: true,
        verifiedAt: new Date(),
        isPrimary: true,
        status: true,
        metadata: { format: APP_PASSWORD_IDENTITY_FORMAT, algo: 'argon2id' },
      },
      em,
    )
  }

  /**
   * 改密后撤销所有 refresh token 并 bump 授权版本。
   * 刻意**不删 Redis 会话键**（`security-policy` 分支会删）：保留会话键 + av 落后
   * 才能稳定命中 40120（删键会先命中 40101）。旧 RT 已撤销，等价于全端下线。
   */
  private async revokeAllSessions(userId: string, em?: EntityManager) {
    // 与 refresh 轮换共享用户级会话锁：改密全端下线不得漏掉并发轮换刚插入的新现役行
    await this.authRefreshRepo.lockUserSessionScope(userId, em)

    const rows = await this.authRefreshRepo.findAllRTForUser(userId, em)
    const deviceIds = [...new Set(rows.map((row) => row.deviceId))]

    for (const deviceId of deviceIds) {
      await this.authRefreshRepo.updateRevokedAndReason(
        userId,
        deviceId,
        true,
        em,
        WalnutAdminConstRevokeRTType.updatePass,
      )
    }

    await this.cacheAuthzService.bumpVersion(userId)
  }

  // ─── OTP reauth（设置密码的前置证明）────────────────────────────────────────

  /** 向本人已验证的登录邮箱/手机号发 reauth 码（purpose 固定 `reauth`） */
  async sendReauthOtp(userId: string, type: IOtpType, language: LocaleType) {
    return this.authPasswordService.sendReauthOtp(userId, type, language)
  }

  /** 验证 reauth 码并签发 `app-password-set` 一次性 ticket（TTL 300s） */
  async verifyReauthOtp(input: {
    userId: string
    type: IOtpType
    verifyCode: string
    deviceId: string
    sessionId: string
  }) {
    return this.authPasswordService.verifyReauthOtp(
      input.userId,
      input.type,
      input.verifyCode,
      input.deviceId,
      input.sessionId,
      AUTH_REAUTH_OPERATION.APP_PASSWORD_SET,
    )
  }
}
