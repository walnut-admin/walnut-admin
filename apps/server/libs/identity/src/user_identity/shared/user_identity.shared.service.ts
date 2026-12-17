import type { EntityManager } from 'typeorm'

import { Inject, Injectable, Logger } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { AppTechCryptoService } from '@walnut-server/crypto'
import { WalnutPGConnectionName, withQueryRunnerTransaction } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { DataSource } from 'typeorm'

import type { IIdentityOtpService } from '../../identity.ports'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { maskIdentityValue } from '@walnut-server/utils/mask'
import { OtpType } from '@walnut/contract/identity'
import isNil from 'lodash/isNil.js'
import { IOtpType, WALNUT_ADMIN_IDENTITY_OTP_SERVICE } from '../../identity.ports'

import { SysUserIdentityStatusResponseDTO } from '../dto/user_identity.dto'
import { SysUserIdentityEntity } from '../entity/user-identity.entity'
import {
  IWalnutAdminConstSysUserIdentityPurpose,
  IWalnutAdminConstSysUserIdentityType,
  WalnutAdminConstSysUserIdentityType,
} from '../identity.const'
import {
  loginChannelOfIdentityType,
  loginIdentityAliases,
  normalizeIdentityValue,
} from '../login-identifier'
import { resolveOpaquePasswordStatus } from '../opaque-format'
import { SysUserIdentityRepositoryService } from '../repo/user_identity.repo.service'

/**
 * 迁移：事务句柄 `dbSession?: ClientSession` → `em?: EntityManager`（纯透传给
 * repo，取自 `WalnutTxContext.em`），加密 / 掩码 / 哈希逻辑零改动。
 */
@Injectable()
export class SysUserIdentitySharedService {
  private readonly logger = new Logger(SysUserIdentitySharedService.name)

  private readonly IDENTITY_ENCRYPTION_KEY = 'crypto.userIdentityKey'
  private readonly IDENTITY_HASH_SALT = 'crypto.userIdentitySalt'
  private readonly ENC_ADD = 'sys_user_identity' // 用于加密时的附加认证数据，确保同一加密密钥在不同场景下的加密结果不同，防止跨场景重放攻击

  /**
   * 存量原文 hash 兼容索引（过渡期，计划 §3.9 / G12）：
   * `type` → `hash(normalize(decrypt(value))) → 行`。只在 canonical + alias 都没命中时
   * 构建（一次性解密该 type 的 login 行），进程内 memo 60s —— 没有它，admin 存量
   * 原文（大小写 / `+86` / 空格）与 app canonical 会各自查不到，自动注册出第二个账号。
   * 扫描不动数据；规范化迁移完成后可整段删除。
   */
  private readonly legacyLoginIndex = new Map<
    string,
    { expiresAt: number; index: Promise<Map<string, SysUserIdentityEntity>> }
  >()

  private static readonly LEGACY_LOGIN_INDEX_TTL_MS = 60_000

  constructor(
    private readonly userIdentityRepoService: SysUserIdentityRepositoryService,
    private readonly cryptoService: AppTechCryptoService,
    @Inject(WALNUT_ADMIN_IDENTITY_OTP_SERVICE)
    private readonly otpService: IIdentityOtpService,
    @InjectDataSource(WalnutPGConnectionName)
    private readonly pgDataSource: DataSource,
  ) {}

  /**
   * 登录身份变更的统一串行化入口（keep-one）：unbind / unbindOAuth / update / updateStatus
   * 同一把用户级 advisory xact lock 下重读凭据、判 keep-one 再写，防并发双解绑让账号零可用方式。
   * 无活跃事务句柄时自开事务；控制器路径复用 @WalnutTx() 的 em。
   */
  async withUserIdentityMutationLock<T>(
    userId: string,
    em: EntityManager | undefined,
    fn: (em: EntityManager) => Promise<T>,
  ): Promise<T> {
    const run = async (manager: EntityManager): Promise<T> => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `identity.user:${userId}`,
      ])
      return fn(manager)
    }

    if (em?.queryRunner?.isTransactionActive === true) {
      return run(em)
    }

    return withQueryRunnerTransaction(this.pgDataSource, run, {
      logger: { error: (message: unknown) => this.logger.error(message) },
      afterCommitHooks: true,
    })
  }

  // Encrypt identity value
  encryptValue(value: string) {
    if (!value) {
      this.logger.error('Encrypted value is empty')
    }
    return this.cryptoService.encrypt(value, this.IDENTITY_ENCRYPTION_KEY, this.ENC_ADD)
  }

  // Decrypt identity value
  decryptValue(encryptedValue: string) {
    if (!encryptedValue) {
      this.logger.error('Encrypted value is empty')
    }
    return this.cryptoService.decrypt(encryptedValue, this.IDENTITY_ENCRYPTION_KEY, this.ENC_ADD)
  }

  // Generate value hash for quick lookup
  generateValueHash(value: string) {
    return this.cryptoService.hash(value, this.IDENTITY_HASH_SALT, 'hex')
  }

  /**
   * 登录标识规范化（server 唯一 adapter）：手机号 / 邮箱走
   * `@walnut/utils` 的纯函数；其他身份类型原样返回。非法输入 → 40099。
   */
  normalizeLoginValue(type: IWalnutAdminConstSysUserIdentityType, value: string) {
    return normalizeIdentityValue(type, value)
  }

  /**
   * canonical + 过渡期 alias 的 hash 集合（canonical 首位、去重）。
   * 非手机号 / 邮箱只有原值一条。非法输入 → 40099（由 normalizeIdentityValue 抛）。
   */
  generateLoginValueHashes(type: IWalnutAdminConstSysUserIdentityType, value: string) {
    const normalized = normalizeIdentityValue(type, value)
    const hashes = loginIdentityAliases(type, value).map((alias) => this.generateValueHash(alias))

    const canonicalHash = this.generateValueHash(normalized)

    return {
      normalized,
      canonicalHash,
      hashes: [canonicalHash, ...hashes.filter((hash) => hash !== canonicalHash)],
    }
  }

  /**
   * 同一 canonical 登录标识的事务级串行化（与 OTP / 微信首登同一把 advisory lock）。
   * 必须在 bind / update 的 `@WalnutTx()` 事务内、唯一性检查之前调用 —— 否则两个并发
   * 请求可同时通过 check-then-create，最终撞 `uq_identity_login_hash` 23505。
   * 非事务调用（无 em）no-op：控制器均带 `@WalnutTx()`，直接调用方应由 DB 唯一约束兜底。
   */
  async lockLoginIdentityValue(
    type: IWalnutAdminConstSysUserIdentityType,
    value: string,
    em?: EntityManager,
  ): Promise<void> {
    if (em === undefined || loginChannelOfIdentityType(type) === null) {
      return
    }

    const { canonicalHash } = this.generateLoginValueHashes(type, value)
    await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [canonicalHash])
  }

  /**
   * 登录身份查找（canonical → alias → 存量原文兼容索引）。
   * 返回 `matched: 'canonical' | 'alias' | 'legacy'` 供调用方决定日志 / 告警；
   * 未命中返回 null。非法标识 → 40099（永远不落缓存 / 不建号）。
   */
  async findLoginIdentity(
    type: IWalnutAdminConstSysUserIdentityType,
    value: string,
    em?: EntityManager,
  ): Promise<{
    identity: SysUserIdentityEntity
    normalized: string
    canonicalHash: string
    matched: 'canonical' | 'alias' | 'legacy'
  } | null> {
    const { normalized, canonicalHash, hashes } = this.generateLoginValueHashes(type, value)
    const rows = await this.userIdentityRepoService.findByValueHashes(type, 'login', hashes, em)

    if (rows.length > 0) {
      const canonical = rows.find((row) => row.valueHash === canonicalHash)
      const matched = canonical ?? rows[0]!

      return {
        identity: matched,
        normalized,
        canonicalHash,
        matched: canonical !== undefined ? 'canonical' : 'alias',
      }
    }

    if (loginChannelOfIdentityType(type) === null) {
      return null
    }

    const legacy = await this.findLegacyLoginIdentity(type, canonicalHash, em)

    if (legacy === null) {
      return null
    }

    this.logger.warn(
      `[IdentityCanonical] legacy raw hash hit (type=${type}); run the canonical migration ` +
        `(plan auth-app-realm-otp-plan §3.9) to drop the decrypt-and-normalize fallback`,
    )

    return { identity: legacy, normalized, canonicalHash, matched: 'legacy' }
  }

  /** 构建 / 复用存量原文兼容索引（只读；60s 进程内 memo + 单飞） */
  private async findLegacyLoginIdentity(
    type: IWalnutAdminConstSysUserIdentityType,
    canonicalHash: string,
    em?: EntityManager,
  ): Promise<SysUserIdentityEntity | null> {
    const cached = this.legacyLoginIndex.get(type)

    if (cached !== undefined && cached.expiresAt > Date.now()) {
      return (await cached.index).get(canonicalHash) ?? null
    }

    const index = this.buildLegacyLoginIndex(type, em)
    this.legacyLoginIndex.set(type, {
      expiresAt: Date.now() + SysUserIdentitySharedService.LEGACY_LOGIN_INDEX_TTL_MS,
      index,
    })

    return (await index).get(canonicalHash) ?? null
  }

  private async buildLegacyLoginIndex(
    type: IWalnutAdminConstSysUserIdentityType,
    em?: EntityManager,
  ): Promise<Map<string, SysUserIdentityEntity>> {
    const index = new Map<string, SysUserIdentityEntity>()

    try {
      const rows = await this.userIdentityRepoService.findManyWithValueByTypeAndPurpose(
        type,
        'login',
        em,
      )

      for (const row of rows) {
        try {
          const normalized = normalizeIdentityValue(type, this.decryptValue(row.value))
          const hash = this.generateValueHash(normalized)

          if (!index.has(hash)) {
            index.set(hash, row)
          }
        } catch {
          // 单行解密 / 规范化失败不阻断其它行（密钥轮换窗口 / 脏数据）
        }
      }
    } catch (error) {
      this.logger.warn(
        `[IdentityCanonical] legacy login index build failed (type=${type}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }

    return index
  }

  // Get identity status for a user (like Figure 1)
  // purpose parameter determines whether to get 'login' or 'security' status
  async getUserIdentityStatus(
    userId: string,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    const identities = await this.userIdentityRepoService.findByUserId(userId, em)

    const result: SysUserIdentityStatusResponseDTO = {
      password: {
        set: false,
        usable: false,
        resetRequired: false,
        lastChanged: new Date(0),
      },
      phoneNumber: {
        bound: false,
        maskedValue: null,
        verified: false,
        status: false,
      },
      emailAddress: {
        bound: false,
        maskedValue: null,
        verified: false,
        status: false,
      },
    }

    for (const identity of identities) {
      const { type, purpose: identityPurpose, maskedValue, verified, createdAt, status } = identity

      // Password has no purpose distinction；状态由 opaque-v1 格式 + status/verified 决定
      if (type === WalnutAdminConstSysUserIdentityType.PASSWORD) {
        result.password = {
          ...resolveOpaquePasswordStatus(identity),
          lastChanged: createdAt,
        }
        continue
      }

      // Only include identities matching the requested purpose
      if (
        (type === WalnutAdminConstSysUserIdentityType.PHONE_NUMBER ||
          type === WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS) &&
        identityPurpose === purpose
      ) {
        result[type] = {
          bound: true,
          maskedValue,
          verified,
          status,
        }
      }
    }

    return result
  }

  // Check if value exists for specific purpose (for registration validation)
  async checkValueExists(
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    value: string,
    em?: EntityManager,
  ) {
    // login 手机号/邮箱：canonical + alias + 存量原文兼容（同一身份不能被判成新用户）；
    // security 等其它用途保持原文（不是登录凭据面，不做额外约束）
    if (purpose === 'login' && loginChannelOfIdentityType(type) !== null) {
      return (await this.findLoginIdentity(type, value, em)) !== null
    }

    const valueHash = this.generateValueHash(value)
    const existing = await this.userIdentityRepoService.findByValueHash(
      type,
      purpose,
      valueHash,
      em,
    )
    return !!existing
  }

  // Get encrypted credential for authentication
  async getEncryptedCredential(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    return this.userIdentityRepoService.findByUserIdTypeAndPurpose(userId, type, purpose, em)
  }

  // Create identity with auto encryption and hash generation
  async createIdentity(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    value: string,
    em?: EntityManager,
    options?: { metadata?: Record<string, unknown> },
  ) {
    // 写侧规范化只对 **login 手机号/邮箱** 生效（与 lookup 同一口径）；security
    // 等其它用途保持原文（不是登录凭据面，不扩大约束）。只改 app 侧会留下第二个 hash。
    const normalized = purpose === 'login' ? normalizeIdentityValue(type, value) : value
    const encryptedValue = this.encryptValue(normalized)
    const maskedValue = maskIdentityValue(type, normalized)
    const valueHash = this.generateValueHash(normalized)

    return this.userIdentityRepoService.createIdentity(
      {
        userId,
        type,
        purpose,
        value: encryptedValue,
        valueHash,
        maskedValue,
        verified: false,
        metadata: options?.metadata ?? {},
      },
      em,
    )
  }

  /**
   * 登录身份「不存在才插入」（app realm 自动注册；计划 §3.3）。
   * 规范化 + 加密 / 掩码 / hash 的唯一实现仍在本 service；repo 只负责
   * `ON CONFLICT DO NOTHING` 的原子插入。返回 false = 并发/外部写入抢先。
   */
  async createLoginIdentityIfAbsent(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    value: string,
    metadata: Record<string, unknown> | undefined,
    em?: EntityManager,
  ): Promise<boolean> {
    const normalized = normalizeIdentityValue(type, value)

    return this.userIdentityRepoService.createIdentityIfAbsent(
      {
        userId,
        type,
        purpose: 'login',
        value: this.encryptValue(normalized),
        valueHash: this.generateValueHash(normalized),
        maskedValue: maskIdentityValue(type, normalized),
        metadata,
      },
      em,
    )
  }

  // Mark identity as verified (called after OTP/GitHub/Gitee validation success)
  async verifyIdentity(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    return this.userIdentityRepoService.updateByUserIdTypeAndPurpose(
      userId,
      type,
      purpose,
      {
        verified: true,
        verifiedAt: new Date(),
      },
      em,
    )
  }

  // ============ Helper methods for simplifying service layer ============

  // Get identity by userId, type, purpose - returns null when absent（探测类读腿用，
  // 不抛 DataNotFound：「可用验证方式」探测对缺失身份跳过而非 40401）
  async findIdentity(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    return this.userIdentityRepoService.findByUserIdTypeAndPurpose(userId, type, purpose, em)
  }

  // Get identity by userId, type, purpose - throws if not found
  async getIdentityOrThrow(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    const existing = await this.userIdentityRepoService.findByUserIdTypeAndPurpose(
      userId,
      type,
      purpose,
      em,
    )

    if (!existing) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    return existing
  }

  // Get decrypted identifier (value) from identity - throws if not found
  async getDecryptedIdentifier(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
  ) {
    // Step 1: Check if identity exists
    await this.getIdentityOrThrow(userId, type, purpose, em)

    // Step 2: Get encrypted value (select: false field) via dedicated method
    const encryptedValue = await this.userIdentityRepoService.getValueByUserIdTypeAndPurpose(
      userId,
      type,
      purpose,
      em,
    )

    if (isNil(encryptedValue)) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    // Step 3: Decrypt the value to get identifier
    return this.decryptValue(encryptedValue)
  }

  // Assert that value does not exist for the given type and purpose
  // Throws if value already exists
  async assertValueNotExists(
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    value: string,
    em?: EntityManager,
    errMsg?: string,
  ) {
    const valueExists = await this.checkValueExists(type, purpose, value, em)
    if (valueExists) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: isNil(errMsg) ? 'business.auth.identityAlreadyUsed' : errMsg,
      })
    }
  }

  // Assert that identity does not exist for the given userId, type, purpose
  // Throws if identity already exists
  async assertIdentityNotExists(
    userId: string,
    type: IWalnutAdminConstSysUserIdentityType,
    purpose: IWalnutAdminConstSysUserIdentityPurpose,
    em?: EntityManager,
    errMsg?: string,
  ) {
    const existing = await this.userIdentityRepoService.findByUserIdTypeAndPurpose(
      userId,
      type,
      purpose,
      em,
    )
    if (existing) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: isNil(errMsg) ? 'business.auth.identityAlreadyBound' : errMsg,
      })
    }
  }

  // Prepare identity value for creation/update (encrypt, hash, mask)
  prepareIdentityValue(
    type: IWalnutAdminConstSysUserIdentityType,
    value: string,
    purpose: IWalnutAdminConstSysUserIdentityPurpose = 'login',
  ) {
    // 与 createIdentity 同口径：只有 login 手机号/邮箱落 canonical
    const normalized = purpose === 'login' ? normalizeIdentityValue(type, value) : value
    return {
      value: this.encryptValue(normalized),
      valueHash: this.generateValueHash(normalized),
      maskedValue: maskIdentityValue(type, normalized),
    }
  }

  // Get OTP type from identity type
  getOtpType(type: IWalnutAdminConstSysUserIdentityType): IOtpType {
    return type === WalnutAdminConstSysUserIdentityType.PHONE_NUMBER ? OtpType.SMS : OtpType.EMAIL
  }

  // Verify OTP code, throws if invalid
  //
  // 验证码按 purpose 隔离 —— 身份绑定/验证的码不能拿去登录或做敏感操作。
  async verifyOtpCode(
    type: IWalnutAdminConstSysUserIdentityType,
    identifier: string,
    verifyCode: string,
    userId: string,
    purpose: string = 'login',
  ) {
    const otpType = this.getOtpType(type)
    const codeValid = await this.otpService.verifyCode(
      otpType,
      purpose === 'login' ? normalizeIdentityValue(type, identifier) : identifier,
      verifyCode,
      userId,
      `identity:${purpose}`,
    )

    if (!codeValid) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' })
    }
  }
}
