import type { LocaleType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'

import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  AppTechCacheAuthzService,
  AppTechCachePermissionsService,
  AppTechCacheVerifyCodeService,
} from '@walnut-server/cache'
import { runAfterCommit } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminConstSysUserOAuthProvider } from '@walnut/contract'

import type { IIdentityOtpSendContext, IIdentityOtpService } from '../identity.ports'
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
import { resolveOpaquePasswordStatus } from './opaque-format'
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

/** check 端点的内部控制结果（对 wire 恒为 true，不暴露目标是否存在） */
export interface ISysUserIdentityCheckResult {
  codeSent: boolean
  suppressedReason?: 'identityAlreadyBound' | 'identityAlreadyUsed'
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
    // 计时侧信道缓解：抑制路径执行与新值 sendVerifyCode 同形的验证码缓存往返（见 check）
    private readonly cacheVerifyCodeService: AppTechCacheVerifyCodeService,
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
   * Pre-bind check：防枚举 + 同形闸门/缓存工作；已存在目标不发真码，但做同形 Redis 往返
   * （计时侧信道缓解）。残余差异：email 写码序列化 / fireAndForget 外发入队 / 配置 memo。
   */
  async check(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    dto: SysUserIdentityCheckRequestDTO,
    language: LocaleType,
    context: IIdentityOtpSendContext = {},
  ): Promise<ISysUserIdentityCheckResult> {
    const { identifier } = dto
    this.assertLinkableIdentityType(type)
    // 发码与验码必须使用同一个规范化值（否则验证码缓存键不一致，计划 §3.9）；
    // security 等非登录用途保持原文。
    const normalizedIdentifier =
      purpose === 'login'
        ? this.identitySharedService.normalizeLoginValue(type, identifier)
        : identifier

    const otpType = this.identitySharedService.getOtpType(type)
    const otpPurpose = `identity:${purpose}`

    // 通道关闭 / 冷却 / 标识-IP-设备配额 / 日预算：对已存在与新标识完全同形执行
    await this.otpService.assertIdentitySendAllowed(otpType, normalizedIdentifier, context)

    const [existingOwn, valueExists] = await Promise.all([
      this.userIdentityRepoService.findByUserIdTypeAndPurpose(userId, type, purpose),
      this.identitySharedService.checkValueExists(type, purpose, normalizedIdentifier),
    ])

    if (existingOwn !== null || valueExists) {
      const suppressedReason = existingOwn !== null ? 'identityAlreadyBound' : 'identityAlreadyUsed'
      await this.equalizeSuppressedCheckWork(otpType, userId, normalizedIdentifier, otpPurpose)
      // 审计只记枚举 / userId / 类型，不写邮箱 / 手机号原文
      this.logger.warn(
        `Identity check accepted without sending code: reason=${suppressedReason}, ` +
          `type=${type}, purpose=${purpose}, userId=${userId}`,
      )
      return { codeSent: false, suppressedReason }
    }

    await this.otpService.sendVerifyCode(
      otpType,
      normalizedIdentifier,
      language,
      userId,
      otpPurpose,
    )
    return { codeSent: true }
  }

  /**
   * 抑制路径同形缓存工作：email 删同 scope 码键（对齐写码往返）+ 清失败计数；
   * sms 仅清失败计数；按串行 await 对齐 sendVerifyCode 延迟形态，不真实发码/不留可用码。
   */
  private async equalizeSuppressedCheckWork(
    otpType: string,
    userId: string,
    identifier: string,
    otpPurpose: string,
  ): Promise<void> {
    if (otpType === 'email') {
      await this.cacheVerifyCodeService.delVerifyCodeForAuthUserCache(
        userId,
        identifier,
        otpPurpose,
      )
    }

    await this.cacheVerifyCodeService.clearVerifyCodeFailures(userId, identifier, otpPurpose)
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
    return this.identitySharedService.withUserIdentityMutationLock(userId, em, async (manager) => {
      const existing = await this.identitySharedService.getIdentityOrThrow(
        userId,
        type,
        purpose,
        manager,
      )

      // keep-one：仅当被移除的行本身是「真正可用」的登录凭据时才要求其余可用登录方式
      // （未验证 / 停用 / 非 OPAQUE 口令 / 停用 OAuth 不计入可用凭据）。
      if (
        purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN &&
        this.isUsableLoginIdentity(existing)
      ) {
        await this.assertOtherUsableLoginMethodExists(userId, { identityId: existing.id }, manager)
      }

      const deleted = await this.identityBasicRepo.deleteRealById(existing.id, manager)

      // 移除登录身份 = 凭据面变更：bump av（旧 AT 40120，刷新自愈）+ 清授权快照。
      if (purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
        await this.scheduleAuthzInvalidation(userId, true)
      }

      return deleted
    })
  }

  /** 单行是否为「真正可用」的登录凭据：verified+active 的身份 / 可用 OPAQUE 口令 */
  private isUsableLoginIdentity(
    identity:
      | Pick<SysUserIdentityEntity, 'type' | 'purpose' | 'status' | 'verified' | 'metadata'>
      | null
      | undefined,
  ): boolean {
    if (identity === null || identity === undefined) {
      return false
    }

    if (identity.purpose !== WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
      return false
    }

    if (identity.type === WalnutAdminConstSysUserIdentityType.PASSWORD) {
      return resolveOpaquePasswordStatus(identity).usable
    }

    return identity.status === true && identity.verified === true
  }

  /**
   * keep-one 唯一判据：变更/停用登录凭据后仍至少保留一种可用登录方式。
   * 计入：verified+active 的 login 身份（含可用 OPAQUE 口令）+ 启用中的 OAuth 绑定；
   * 不计入：未验证 / 停用身份、非 OPAQUE 或未验证口令、停用 OAuth 绑定。
   */
  private async assertOtherUsableLoginMethodExists(
    userId: string,
    exclude: { identityId?: string; oauthProvider?: string },
    em: EntityManager,
  ): Promise<void> {
    const [identities, oauthBindings] = await Promise.all([
      this.userIdentityRepoService.findByUserId(userId, em),
      this.sysUserOAuthRepoService.findByUserId(userId, em),
    ])

    const hasOtherIdentity = identities.some(
      (identity) => identity.id !== exclude.identityId && this.isUsableLoginIdentity(identity),
    )
    const hasOtherOAuth = oauthBindings.some(
      (binding) => binding.provider !== exclude.oauthProvider && binding.status === true,
    )

    if (!hasOtherIdentity && !hasOtherOAuth) {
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

    return this.identitySharedService.withUserIdentityMutationLock(userId, em, async (manager) => {
      const existing = await this.identitySharedService.getIdentityOrThrow(
        userId,
        type,
        purpose,
        manager,
      )

      const updatePayload: Partial<SysUserIdentityEntity> = {}

      // ③ 修复：判据从 `!== undefined` 改 `!= null` —— partial DTO 经
      // 全局 ValidationPipe 深度实例化后，未给键以**显式 null** 落实例；旧判据把 null 当
      // 「给了值」→ verified 分支恒命中 useVerifyEndpoint，任何 body 都到不了改值逻辑。
      if (value != null) {
        this.assertLinkableIdentityType(type)

        if (purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
          await this.identitySharedService.lockLoginIdentityValue(type, value, manager)
        }

        // Check if new value is already used by another user
        await this.identitySharedService.assertValueNotExists(type, purpose, value, manager)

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

      // keep-one：改值（回 verified=false）或停用都可能让最后一种可用登录方式失效
      if (
        purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN &&
        this.isUsableLoginIdentity(existing)
      ) {
        const nextUsable = this.isUsableLoginIdentity({
          type: existing.type,
          purpose: existing.purpose,
          status: updatePayload.status !== undefined ? updatePayload.status : existing.status,
          verified:
            updatePayload.verified !== undefined ? updatePayload.verified : existing.verified,
          metadata: existing.metadata,
        })

        if (!nextUsable) {
          await this.assertOtherUsableLoginMethodExists(
            userId,
            { identityId: existing.id },
            manager,
          )
        }
      }

      let updated: SysUserIdentityEntity
      try {
        updated = await this.identityBasicRepo.updateByField(
          { id: existing.id },
          updatePayload,
          manager,
        )
      } catch (error) {
        this.translateIdentityWriteError(error)
      }

      // 改绑 / 停用登录身份改变登录凭据面：bump av + 清授权快照；security 身份也清快照。
      if (purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
        await this.scheduleAuthzInvalidation(userId, true)
      }

      return updated
    })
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

    return this.identitySharedService.withUserIdentityMutationLock(userId, em, async (manager) => {
      const existing = await this.identitySharedService.getIdentityOrThrow(
        userId,
        type,
        purpose,
        manager,
      )

      // 停用最后一种可用登录方式 → 与解绑同口径保持 keep-one
      if (
        purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN &&
        status === false &&
        this.isUsableLoginIdentity(existing)
      ) {
        await this.assertOtherUsableLoginMethodExists(userId, { identityId: existing.id }, manager)
      }

      const updated = await this.identityBasicRepo.updateByField(
        { id: existing.id },
        { status },
        manager,
      )

      if (purpose === WalnutAdminConstSysUserIdentityPurpose.LOGIN) {
        await this.scheduleAuthzInvalidation(userId, true)
      }

      return updated
    })
  }

  // Send verification code to existing unverified identity
  async sendCode(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    language: LocaleType,
    context: IIdentityOtpSendContext = {},
  ) {
    this.assertLinkableIdentityType(type)
    // Get decrypted identifier from DB
    const identifier = await this.identitySharedService.getDecryptedIdentifier(
      userId,
      type,
      purpose,
    )

    // 与 check 同一套闸门：通道 sendEnable + 防滥用 + 日预算（send-code 无 body identifier）
    const otpType = this.identitySharedService.getOtpType(type)
    await this.otpService.assertIdentitySendAllowed(otpType, identifier, context)

    // Send verification code（purpose 绑定）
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

    return this.identitySharedService.withUserIdentityMutationLock(userId, em, async (manager) => {
      const existing = await this.sysUserOAuthRepoService.findByUserIdAndProvider(
        userId,
        provider,
        manager,
      )

      if (existing === null) {
        throw new WalnutAdminExceptionDataNotFound()
      }

      // 只有启用中的 OAuth 绑定才算可用登录凭据；移除停用行不触发 keep-one
      if (existing.status === true) {
        await this.assertOtherUsableLoginMethodExists(userId, { oauthProvider: provider }, manager)
      }

      const deleted = await this.sysUserOAuthRepoService.deleteByUserIdAndProvider(
        userId,
        provider,
        manager,
      )

      if (deleted.affected === 0) {
        throw new WalnutAdminExceptionDataNotFound()
      }

      await this.scheduleAuthzInvalidation(userId, true)
      return true
    })
  }
}
