import type { LocaleType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'

import { Inject, Injectable, Logger } from '@nestjs/common'
import { AppTechCacheAuthzService, AppTechCachePermissionsService } from '@walnut-server/cache'
import { runAfterCommit } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminConstSysUserOAuthProvider } from '@walnut/contract'

import type { IIdentityOtpService } from '../identity.ports'
import { WALNUT_ADMIN_IDENTITY_OTP_SERVICE } from '../identity.ports'
import { SysUserOAuthRepositoryService } from '../user_oauth/repo/user_oauth.repo.service'
import {
  SysUserIdentityBindRequestDTO,
  SysUserIdentityCheckRequestDTO,
  SysUserIdentityStatusRequestDTO,
  SysUserIdentityUpdateDTO,
  SysUserIdentityVerifyRequestDTO,
} from './dto/user_identity.dto'
import { SysUserIdentityEntity } from './entity/user-identity.entity'
import {
  IWalnutAdminConstSysUserIdentityPurpose,
  IWalnutAdminConstSysUserIdentityType,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from './identity.const'
import { SysUserIdentityRepositoryService } from './repo/user_identity.repo.service'
import { SysUserIdentitySharedService } from './shared/user_identity.shared.service'
import { SysUserIdentityBasicRepository } from './user_identity.basic.repository'

/** PG 唯一冲突（23505）：驱动 / TypeORM 包装层下 code 可能在 driverError 上 */
function isPgUniqueViolation(error: unknown): boolean {
  const candidate = error as
    | { code?: string; driverError?: { code?: string; constraint?: string } }
    | null
    | undefined

  return candidate?.code === '23505' || candidate?.driverError?.code === '23505'
}

function uniqueViolationConstraint(error: unknown): string | undefined {
  const candidate = error as
    | { constraint?: string; driverError?: { constraint?: string } }
    | null
    | undefined

  return candidate?.driverError?.constraint ?? candidate?.constraint
}

/** OAuth providerId 是外部账号稳定标识；列表只回脱敏形态（前 4 + *** + 后 4） */
function maskOAuthProviderId(value: string): string {
  if (value.length <= 4) return '***'
  if (value.length <= 8) return `${value.slice(0, 2)}***${value.slice(-2)}`
  return `${value.slice(0, 4)}***${value.slice(-4)}`
}

/**
 * 身份自助面（admin / app 双域）：userId 恒取 AT、不接受跨用户参数。
 * - 仅 phoneNumber / emailAddress 可绑定 / 改绑 / 验证（password 走 OPAQUE 专用端点）；
 * - bind / update 在事务内按 canonical 标识取 advisory lock 再查重，23505 翻译为 40000；
 * - 登录身份变更后清授权快照；移除 / 改绑 / 停用 / OAuth unbind 额外 bump authzVersion。
 */
@Injectable()
export class SysUserIdentityService {
  private readonly logger = new Logger(SysUserIdentityService.name)

  constructor(
    private readonly identityBasicRepo: SysUserIdentityBasicRepository,
    private readonly identitySharedService: SysUserIdentitySharedService,
    private readonly userIdentityRepoService: SysUserIdentityRepositoryService,
    private readonly sysUserOAuthRepoService: SysUserOAuthRepositoryService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    private readonly cachePermissionsService: AppTechCachePermissionsService,
    @Inject(WALNUT_ADMIN_IDENTITY_OTP_SERVICE)
    private readonly otpService: IIdentityOtpService,
  ) {}

  /** 自助身份管理只开放手机号 / 邮箱（password 走 OPAQUE，idCard 非登录身份） */
  private assertLinkableIdentityType(type: IWalnutAdminConstSysUserIdentityType): void {
    if (
      type !== WalnutAdminConstSysUserIdentityType.PHONE_NUMBER &&
      type !== WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS
    ) {
      throw new WalnutAdminExceptionRequestDataError(
        'only phoneNumber / emailAddress are linkable through self-service identity endpoints',
      )
    }
  }

  /** 写腿唯一冲突 → 受控业务错误（不回显标识原文） */
  private translateIdentityWriteError(error: unknown): never {
    if (isPgUniqueViolation(error)) {
      const constraint = uniqueViolationConstraint(error)
      throw new WalnutAdminExceptionBadRequest({
        errMsg:
          constraint === 'uq_identity'
            ? 'business.auth.identityAlreadyBound'
            : 'business.auth.identityAlreadyUsed',
      })
    }

    throw error
  }

  /**
   * 身份变更后的缓存失效（事务提交后执行）：
   * - 总是清该用户的授权快照（权限 / 菜单派生卫生回收）；
   * - bumpVersion=true（移除 / 改绑 / 停用登录身份 / 解绑 OAuth）额外 INCR authzVersion：
   *   旧 AT 立即 40120，客户端刷新可自愈，不强制把用户踢出登录。
   */
  private async scheduleAuthzInvalidation(userId: string, bumpVersion: boolean): Promise<void> {
    if (bumpVersion) {
      await this.cacheAuthzService.bumpVersionAfterCommit(userId)
    }

    await runAfterCommit(async () => {
      try {
        await this.cachePermissionsService.delPermissionsForUser(userId)
      } catch (error) {
        this.logger.warn(
          `Failed to clear authz snapshot after identity mutation for user ${userId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    })
  }

  // List identities for a user（不分页/不过滤：入参只有 userId，不接收 DTO 实例）
  async list(userId: string, em?: EntityManager) {
    const identities = await this.userIdentityRepoService.findByUserId(userId, em)

    return {
      data: identities,
      total: identities.length,
    }
  }

  // Get user identity status (like Figure 1)
  async getStatus(
    userId: string,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    return this.identitySharedService.getUserIdentityStatus(userId, purpose, em)
  }

  /**
   * Pre-bind check: validate uniqueness and send verification code
   * Step 1 of binding process
   */
  async check(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    dto: SysUserIdentityCheckRequestDTO,
    language: LocaleType,
  ) {
    const { identifier } = dto
    this.assertLinkableIdentityType(type)
    // 发码与验码必须使用同一个规范化值（否则验证码缓存键不一致，计划 §3.9）；
    // security 等非登录用途保持原文。
    const normalizedIdentifier =
      purpose === 'login'
        ? this.identitySharedService.normalizeLoginValue(type, identifier)
        : identifier

    // Check 1: Already bound by current user
    await this.identitySharedService.assertIdentityNotExists(userId, type, purpose)

    // Check 2: Value already used by another user
    await this.identitySharedService.assertValueNotExists(type, purpose, normalizedIdentifier)

    // All checks passed - send verification code（purpose 绑定）
    const otpType = this.identitySharedService.getOtpType(type)
    await this.otpService.sendVerifyCode(
      otpType,
      normalizedIdentifier,
      language,
      userId,
      `identity:${purpose}`,
    )
  }

  // Bind identity (step 2: verify code and create)
  async bind(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    dto: SysUserIdentityBindRequestDTO,
    em?: EntityManager,
  ) {
    const { identifier, verifyCode, setAsSecurity } = dto
    this.assertLinkableIdentityType(type)

    // 规范化一次供验码 / 查重 / 加密哈希三处同源（login 用途 canonical，security 保持原文）
    const normalizedIdentifier =
      purpose === 'login'
        ? this.identitySharedService.normalizeLoginValue(type, identifier)
        : identifier

    // Step 1: Verify the verification code（与发送同 purpose）
    await this.identitySharedService.verifyOtpCode(
      type,
      normalizedIdentifier,
      verifyCode,
      userId,
      purpose,
    )

    // 同一 canonical 标识的并发绑定串行化（check→create 不是原子操作；锁失败在
    // DB 唯一索引兜底）。与 OTP / 微信首登共用同一把 advisory lock key。
    if (purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
      await this.identitySharedService.lockLoginIdentityValue(type, normalizedIdentifier, em)
    }

    // Step 2: Check if already exists
    await this.identitySharedService.assertIdentityNotExists(userId, type, purpose, em)

    // Step 3: Check if value is already used by another user（canonical + alias + legacy 全局查重；
    // 同一手机号/邮箱不能跨 realm 或跨用户重复绑定）
    await this.identitySharedService.assertValueNotExists(type, purpose, normalizedIdentifier, em)

    // Step 4: Prepare identity value
    const identityValue = this.identitySharedService.prepareIdentityValue(
      type,
      normalizedIdentifier,
      purpose,
    )

    // Step 5: Create identity（唯一冲突统一翻译为受控 40000，避免并发 23505 → 50000）
    let result: SysUserIdentityEntity
    try {
      result = await this.userIdentityRepoService.createIdentity(
        {
          userId,
          type,
          purpose,
          ...identityValue,
          verified: true,
          verifiedAt: new Date(),
          metadata: {},
        },
        em,
      )

      // Step 6: Handle security identity if needed
      if (setAsSecurity && purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
        await this.handleSecurityIdentity(userId, type, identityValue, em)
      }
    } catch (error) {
      this.translateIdentityWriteError(error)
    }

    // 新增登录方式不强制踢掉现有会话，但清授权快照（避免派生缓存与身份状态脱节）。
    await this.scheduleAuthzInvalidation(userId, false)

    return result
  }

  // Helper: Create or update security identity
  private async handleSecurityIdentity(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    identityValue: { value: string; valueHash: string; maskedValue: string },
    em?: EntityManager,
  ) {
    const existingSecurity = await this.userIdentityRepoService.findByUserIdTypeAndPurpose(
      userId,
      type,
      WalnutAdminConstSysUserIdentityPurpose.SECURITY,
      em,
    )

    const securityPayload = {
      ...identityValue,
      verified: true,
      verifiedAt: new Date(),
    }

    if (existingSecurity) {
      await this.userIdentityRepoService.updateByUserIdTypeAndPurpose(
        userId,
        type,
        WalnutAdminConstSysUserIdentityPurpose.SECURITY,
        securityPayload,
        em,
      )
    } else {
      await this.userIdentityRepoService.createIdentity(
        {
          userId,
          type,
          purpose: WalnutAdminConstSysUserIdentityPurpose.SECURITY,
          ...securityPayload,
          metadata: {},
        },
        em,
      )
    }
  }

  // Unbind identity
  async unbind(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    const existing = await this.identitySharedService.getIdentityOrThrow(userId, type, purpose, em)

    // Cannot unbind if it's the only verified login method
    // password 不再豁免 keep-one 判据 —— 旧实现把 password 排除在外，
    // 只有口令一种登录方式的用户可以把口令解绑掉，账号再无任何可用登录方式。
    if (purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
      await this.assertCanUnbind(userId, type, em)
    }

    const deleted = await this.identityBasicRepo.deleteRealById(existing.id, em)

    // 移除登录身份 = 凭据面变更：bump av（旧 AT 40120，刷新自愈）+ 清授权快照。
    if (purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
      await this.scheduleAuthzInvalidation(userId, true)
    }

    return deleted
  }

  // Helper: Check if user has other verified login methods
  private async assertCanUnbind(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    em?: EntityManager,
  ) {
    const allIdentities = await this.userIdentityRepoService.findByUserId(userId, em)

    // Count other verified and active login methods (excluding current one)
    const otherVerifiedLoginMethods = allIdentities.filter(
      (i) =>
        i.type !== type &&
        i.purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN &&
        i.verified &&
        i.status,
    )

    // Also check if user has another password set（当前解绑的就是 password 时不算兜底）
    const hasOtherPassword =
      type !== WalnutAdminConstSysUserIdentityType.PASSWORD &&
      allIdentities.some((i) => i.type === WalnutAdminConstSysUserIdentityType.PASSWORD && i.status)

    // 第三方 OAuth 绑定也是可用登录方式（与 unbindOAuth 的 keep-one 同口径）：
    // 用户仅剩「邮箱 + GitHub」时解绑邮箱不应被拦，只剩 GitHub 时解绑 GitHub 才拦。
    const oauthBindings = await this.sysUserOAuthRepoService.findByUserId(userId, em)
    const hasOtherOAuth = oauthBindings.some((binding) => binding.status === true)

    // If no other verified login methods and no password/OAuth, deny unbind
    if (otherVerifiedLoginMethods.length === 0 && !hasOtherPassword && !hasOtherOAuth) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.unbindAtLeastOneLoginMethodRequired',
      })
    }
  }

  // Update identity (rebind)
  // Note: Old identity ownership is verified by SensitiveOperationGuard + short-term token
  async update(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    dto: SysUserIdentityUpdateDTO,
    em?: EntityManager,
  ) {
    const { value, verified, status } = dto

    const existing = await this.identitySharedService.getIdentityOrThrow(userId, type, purpose, em)

    const updatePayload: Partial<SysUserIdentityEntity> = {}

    // ③ 修复：判据从 `!== undefined` 改 `!= null` —— partial DTO 经
    // 全局 ValidationPipe 深度实例化后，未给键以**显式 null** 落实例；旧判据把 null 当
    // 「给了值」→ verified 分支恒命中 useVerifyEndpoint，任何 body 都到不了改值逻辑。
    if (value != null) {
      this.assertLinkableIdentityType(type)

      if (purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
        await this.identitySharedService.lockLoginIdentityValue(type, value, em)
      }

      // Check if new value is already used by another user
      await this.identitySharedService.assertValueNotExists(type, purpose, value, em)

      // Prepare new identity value
      const identityValue = this.identitySharedService.prepareIdentityValue(type, value, purpose)
      Object.assign(updatePayload, identityValue)

      // Reset verified to false when changing value - requires re-verification
      updatePayload.verified = false
      updatePayload.verifiedAt = null
    }

    if (verified != null) {
      // Can only set verified through verify endpoint with code verification
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.useVerifyEndpoint' })
    }

    if (status != null) {
      updatePayload.status = status
    }

    let updated: SysUserIdentityEntity
    try {
      updated = await this.identityBasicRepo.updateByField({ id: existing.id }, updatePayload, em)
    } catch (error) {
      this.translateIdentityWriteError(error)
    }

    // 改绑 / 停用登录身份改变登录凭据面：bump av + 清授权快照；security 身份也清快照。
    if (purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
      await this.scheduleAuthzInvalidation(userId, true)
    }

    return updated
  }

  // Update identity status (enable/disable)
  async updateStatus(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    dto: SysUserIdentityStatusRequestDTO,
    em?: EntityManager,
  ) {
    const { status } = dto
    const existing = await this.identitySharedService.getIdentityOrThrow(userId, type, purpose, em)

    const updated = await this.identityBasicRepo.updateByField({ id: existing.id }, { status }, em)

    if (purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
      await this.scheduleAuthzInvalidation(userId, true)
    }

    return updated
  }

  // Send verification code to existing unverified identity
  async sendCode(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    language: LocaleType,
  ) {
    this.assertLinkableIdentityType(type)
    // Get decrypted identifier from DB
    const identifier = await this.identitySharedService.getDecryptedIdentifier(
      userId,
      type,
      purpose,
    )

    // Send verification code（purpose 绑定）
    const otpType = this.identitySharedService.getOtpType(type)
    await this.otpService.sendVerifyCode(
      otpType,
      identifier,
      language,
      userId,
      `identity:${purpose}`,
    )
  }

  // Verify identity (verify code and mark as verified)
  async verify(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    dto: SysUserIdentityVerifyRequestDTO,
    em?: EntityManager,
  ) {
    const { verifyCode } = dto
    this.assertLinkableIdentityType(type)

    // Step 1: Get identity and decrypt identifier
    const existing = await this.identitySharedService.getIdentityOrThrow(userId, type, purpose, em)
    const identifier = await this.identitySharedService.getDecryptedIdentifier(
      userId,
      type,
      purpose,
      em,
    )

    // Step 2: Verify the verification code（与发送同 purpose）
    await this.identitySharedService.verifyOtpCode(type, identifier, verifyCode, userId, purpose)

    // Step 3: Mark as verified
    return this.identityBasicRepo.updateByField(
      { id: existing.id },
      { verified: true, verifiedAt: new Date() },
      em,
    )
  }

  // ─── 第三方 OAuth 身份（与 sys_user_identity 分表；app / admin 双域自助） ────

  /** 当前用户已绑定的 OAuth 身份（只回脱敏 providerId；不解密/不返回任何 token） */
  async listOAuthBindings(userId: string, em?: EntityManager) {
    const rows = await this.sysUserOAuthRepoService.findByUserId(userId, em)

    return {
      data: rows.map((row) => ({
        id: row.id,
        provider: row.provider,
        providerIdMasked: maskOAuthProviderId(row.providerId),
        status: row.status,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })),
      total: rows.length,
    }
  }

  /**
   * 解绑当前用户的一个 OAuth 身份：只按 `(userId, provider)` 定位；
   * keep-one 与 `unbind` 同口径（仍须保留验证过的登录身份 / 口令 / 另一启用的 OAuth）；
   * 解绑是凭据面变更：bump authzVersion（旧 AT 40120）+ 清授权快照。
   */
  async unbindOAuth(userId: string, provider: string, em?: EntityManager): Promise<boolean> {
    if (!Object.values(WalnutAdminConstSysUserOAuthProvider).includes(provider as never)) {
      throw new WalnutAdminExceptionRequestDataError(`unknown oauth provider: ${provider}`)
    }

    const existing = await this.sysUserOAuthRepoService.findByUserIdAndProvider(
      userId,
      provider,
      em,
    )

    if (existing === null) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    const [identities, oauthBindings] = await Promise.all([
      this.userIdentityRepoService.findByUserId(userId, em),
      this.sysUserOAuthRepoService.findByUserId(userId, em),
    ])

    const hasVerifiedLoginIdentity = identities.some(
      (identity) =>
        identity.purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN &&
        identity.status === true &&
        identity.verified === true &&
        identity.type !== WalnutAdminConstSysUserIdentityType.PASSWORD,
    )
    // 与 assertCanUnbind 的 hasOtherPassword 同口径（password 行不要求 verified）
    const hasPassword = identities.some(
      (identity) =>
        identity.type === WalnutAdminConstSysUserIdentityType.PASSWORD && identity.status === true,
    )
    const hasOtherOAuth = oauthBindings.some(
      (binding) => binding.provider !== provider && binding.status === true,
    )

    if (!hasVerifiedLoginIdentity && !hasPassword && !hasOtherOAuth) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.unbindAtLeastOneLoginMethodRequired',
      })
    }

    const deleted = await this.sysUserOAuthRepoService.deleteByUserIdAndProvider(
      userId,
      provider,
      em,
    )

    if (deleted.affected === 0) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    await this.scheduleAuthzInvalidation(userId, true)
    return true
  }
}
